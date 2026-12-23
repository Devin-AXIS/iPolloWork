import { betterAuth } from "better-auth";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { admin, bearer } from "better-auth/plugins";
import { apiKey } from "@better-auth/api-key";
import { getMigrations } from "better-auth/db/migration";
import type { Config } from "./config.js";
import type { Store } from "./database.js";
import { ServiceError } from "./errors.js";
import { AuthAttempts } from './auth-attempts.js';

/** Authentication is owned by Better Auth, with no dependency on Cloud. */
export async function createAuth(config: Config, store: Store) {
  const resetDelivery = new AsyncLocalStorage<{ failed: boolean }>();
  const attempts = new AuthAttempts();
  const deliver = async (to: string, template: string, url: string) => {
    if (!config.mailUrl || !config.mailToken)
      throw new ServiceError("MAIL_NOT_CONFIGURED", 503, "邮件服务尚未配置");
    const result = await fetch(config.mailUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + config.mailToken,
      },
      body: JSON.stringify({ to, template, url }),
      signal: AbortSignal.timeout(15000),
    });
    if (!result.ok)
      throw new ServiceError("MAIL_DELIVERY_FAILED", 503, "邮件发送失败");
  };
  const auth = betterAuth({
    appName: "iPolloWork",
    baseURL: config.origin,
    secret: config.secret,
    database: store.db,
    trustedOrigins: [config.origin],
    // The service-facing endpoint performs database and identity cleanup in one transaction.
    // Accounts are opened and passwords reset through the audited /api/v1/admin/users routes.
    disabledPaths: ["/admin/remove-user", "/admin/create-user", "/admin/set-user-password"],
    emailAndPassword: {
      enabled: true,
      // Administrators still create accounts through the admin plugin when self sign-up is closed.
      disableSignUp: !config.signUpEnabled,
      minPasswordLength: 10,
      sendResetPassword: async ({ user, url }) => {
        try {
          await deliver(user.email, "reset-password", url);
        } catch {
          const delivery = resetDelivery.getStore();
          if (delivery) delivery.failed = true;
          console.warn("password reset email delivery failed");
        }
      },
    },
    emailVerification: {
      sendVerificationEmail: async ({ user, url }) =>
        await deliver(user.email, "verify-email", url),
    },
    plugins: [bearer(), admin({ defaultRole: "user", adminRoles: ["admin"] }), apiKey({
      defaultPrefix: "ipw_", requireName: true, enableSessionForAPIKeys: false,
      rateLimit: { enabled: false }, permissions: { defaultPermissions: { capabilities: ["read", "invoke"] } },
    })],
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100,
      customRules: { '/sign-in/email': { window: 60, max: 150 }, '/sign-up/email': { window: 60, max: 150 } },
    },
    advanced: {
      database: { generateId: () => randomUUID() },
      useSecureCookies: config.origin.startsWith("https:"),
      ipAddress: { ipAddressHeaders: ["x-ipollo-peer-ip"] },
    },
    session: { expiresIn: 60 * 60 * 24 * 30 },
  });
  const migrations = await getMigrations(auth.options);
  await migrations.runMigrations();
  return {
    ...auth,
    async handler(request: Request) {
      if (request.method === 'POST' && ['/api/auth/sign-in/email', '/api/auth/sign-up/email'].includes(new URL(request.url).pathname)) {
        const input: unknown = await request.clone().json().catch(() => null);
        const email = input && typeof input === 'object' ? Reflect.get(input, 'email') : undefined;
        if (typeof email === 'string' && email.length <= 254) {
          const retryAfter = attempts.consume(email);
          if (retryAfter) return Response.json({ code: 'TOO_MANY_REQUESTS', message: '该账号尝试次数过多，请稍后重试' }, { status: 429, headers: { 'Retry-After': String(retryAfter) } });
        }
      }
      if (request.method !== "POST" || new URL(request.url).pathname !== "/api/auth/request-password-reset")
        return auth.handler(request);
      if (!config.mailUrl || !config.mailToken)
        return Response.json({ code: "MAIL_NOT_CONFIGURED", message: "Password reset email is unavailable" }, { status: 503 });
      const delivery = { failed: false };
      const response = await resetDelivery.run(delivery, () => auth.handler(request));
      if (!delivery.failed) return response;
      await response.body?.cancel();
      return Response.json({ code: "MAIL_DELIVERY_FAILED", message: "Password reset email is temporarily unavailable" }, { status: 503 });
    },
  };
}
export type Auth = Awaited<ReturnType<typeof createAuth>>;
export interface Actor {
  id: string;
  name: string;
  email: string;
  role: string;
  emailVerified?: boolean;
}
