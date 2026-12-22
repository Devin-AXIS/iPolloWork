import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "../src/app.js";
import { testConfig as loadConfig } from "./database.js";

const password = "Valid-testing-password-2026";

async function fixture(env: NodeJS.ProcessEnv) {
  const dir = await mkdtemp(join(tmpdir(), "ipw-registration-test-"));
  const config = await loadConfig({ DATA_DIR: dir, SERVICE_ORIGIN: "http://localhost:4785", ...env });
  const service = await createService(config);
  let requestNumber = 0;
  const http = async <T = Record<string, unknown>>(path: string, token?: string, body?: unknown) => {
    const response = await service.app.request(config.origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "x-ipollo-peer-ip": "198.51.100." + (++requestNumber % 200),
        ...(token ? { Authorization: "Bearer " + token } : {}),
        "Content-Type": "application/json",
        Origin: config.origin,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: (await response.json()) as T };
  };
  const signIn = async (email: string) => {
    const signed = await http<{ token: string }>("/api/auth/sign-in/email", undefined, { email, password });
    assert.equal(signed.status, 200, JSON.stringify(signed.data));
    return signed.data.token;
  };
  return {
    service, http, signIn,
    close: async () => { await service.close(); await rm(dir, { recursive: true, force: true }); },
  };
}

test("closed sign-up: administrators open accounts and only they create organizations", async () => {
  const { service, http, signIn, close } = await fixture({ SIGN_UP_ENABLED: "false", ORGANIZATION_CREATION: "admin" });
  try {
    const discovery = await http<{ registration: unknown }>("/.well-known/ipollowork");
    assert.deepEqual(discovery.data.registration, { signUp: false, organizationCreation: "admin" });

    const signUp = await http<{ code: string }>("/api/auth/sign-up/email", undefined, {
      email: "visitor@example.com", name: "visitor", password,
    });
    assert.equal(signUp.status, 400);
    assert.equal(signUp.data.code, "EMAIL_PASSWORD_SIGN_UP_DISABLED");

    await service.auth.api.createUser({ body: { email: "admin@example.com", name: "admin", password, role: "admin" } });
    const admin = await signIn("admin@example.com");

    const created = await http<{ user: { id: string; email: string; role: string } }>("/api/v1/admin/users", admin, {
      email: "member@example.com", name: "Member", password,
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.user.email, "member@example.com");
    assert.equal(created.data.user.role, "user");
    const audited = await service.store.one("SELECT action FROM audit WHERE action='user.create' AND target=?", created.data.user.id);
    assert.equal(audited?.action, "user.create");

    // Better Auth's own create-user route is disabled; the audited route above is the only HTTP path.
    const raw = await service.app.request("http://localhost:4785/api/auth/admin/create-user", {
      method: "POST", headers: { Authorization: "Bearer " + admin, "Content-Type": "application/json", Origin: "http://localhost:4785" },
      body: JSON.stringify({ email: "raw@example.com", name: "Raw", password, role: "admin" }),
    });
    assert.equal(raw.status, 404);
    assert.equal(await service.store.one('SELECT id FROM "user" WHERE email=?', "raw@example.com"), undefined);

    const duplicate = await http<{ code: string }>("/api/v1/admin/users", admin, { email: "member@example.com", name: "Again", password });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.data.code, "EMAIL_IN_USE");
    const weak = await http("/api/v1/admin/users", admin, { email: "weak@example.com", name: "Weak", password: "short" });
    assert.equal(weak.status, 400);

    const member = await signIn("member@example.com");
    const memberCreatesUser = await http("/api/v1/admin/users", member, { email: "other@example.com", name: "Other", password });
    assert.equal(memberCreatesUser.status, 403);
    const memberCreatesOrganization = await http<{ code: string }>("/api/v1/enterprises", member, { name: "Side project" });
    assert.equal(memberCreatesOrganization.status, 403);
    assert.equal(memberCreatesOrganization.data.code, "ORGANIZATION_CREATION_RESTRICTED");

    const adminCreatesOrganization = await http<{ id: string }>("/api/v1/enterprises", admin, { name: "Company" });
    assert.equal(adminCreatesOrganization.status, 201, JSON.stringify(adminCreatesOrganization.data));

    // Members replace the issued password themselves; other sessions end.
    const changed = await http("/api/auth/change-password", member, { currentPassword: password, newPassword: "Member-chosen-password-2026", revokeOtherSessions: true });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    const oldLogin = await http("/api/auth/sign-in/email", undefined, { email: "member@example.com", password });
    assert.notEqual(oldLogin.status, 200);
    const memberAgain = await http<{ token: string }>("/api/auth/sign-in/email", undefined, { email: "member@example.com", password: "Member-chosen-password-2026" });
    assert.equal(memberAgain.status, 200);

    // Without email delivery an administrator resets a forgotten password and ends the member's sessions.
    const memberResets = await http("/api/v1/admin/users/" + created.data.user.id + "/password", memberAgain.data.token, { password: "Member-reset-password-2026" });
    assert.equal(memberResets.status, 403);
    const reset = await http("/api/v1/admin/users/" + created.data.user.id + "/password", admin, { password: "Member-reset-password-2026" });
    assert.equal(reset.status, 200, JSON.stringify(reset.data));
    assert.equal((await http("/api/auth/get-session", memberAgain.data.token)).data, null);
    assert.equal((await http("/api/auth/sign-in/email", undefined, { email: "member@example.com", password: "Member-reset-password-2026" })).status, 200);
    const resetAudit = await service.store.one("SELECT action FROM audit WHERE action='user.password.reset' AND target=?", created.data.user.id);
    assert.equal(resetAudit?.action, "user.password.reset");
    assert.equal((await http("/api/v1/admin/users/" + "00000000-0000-4000-8000-000000000000" + "/password", admin, { password: "Member-reset-password-2026" })).status, 404);
    assert.equal((await http("/api/v1/admin/users/" + created.data.user.id + "/password", admin, { password: "short" })).status, 400);
    // An administrator changes their own password with the current one and cannot take over another admin.
    const adminId = String((await service.store.one('SELECT id FROM "user" WHERE email=?', "admin@example.com"))?.id);
    const self = await http<{ code: string }>("/api/v1/admin/users/" + adminId + "/password", admin, { password: "Admin-self-reset-2026" });
    assert.equal(self.status, 409);
    assert.equal(self.data.code, "SELF_PASSWORD_RESET");
    await service.auth.api.createUser({ body: { email: "second-admin@example.com", name: "second", password, role: "admin" } });
    const secondId = String((await service.store.one('SELECT id FROM "user" WHERE email=?', "second-admin@example.com"))?.id);
    const other = await http<{ code: string }>("/api/v1/admin/users/" + secondId + "/password", admin, { password: "Admin-other-reset-2026" });
    assert.equal(other.status, 409);
    assert.equal(other.data.code, "ADMIN_PASSWORD_RESET");
    assert.equal((await http("/api/auth/sign-in/email", undefined, { email: "second-admin@example.com", password })).status, 200);
    const rawReset = await service.app.request("http://localhost:4785/api/auth/admin/set-user-password", {
      method: "POST", headers: { Authorization: "Bearer " + admin, "Content-Type": "application/json", Origin: "http://localhost:4785" },
      body: JSON.stringify({ userId: created.data.user.id, newPassword: "Raw-reset-password-2026" }),
    });
    assert.equal(rawReset.status, 404);
  } finally {
    await close();
  }
});

test("defaults keep self sign-up and organization creation open", async () => {
  const { http, close } = await fixture({});
  try {
    const discovery = await http<{ registration: unknown }>("/.well-known/ipollowork");
    assert.deepEqual(discovery.data.registration, { signUp: true, organizationCreation: "everyone" });
    const signUp = await http<{ token: string }>("/api/auth/sign-up/email", undefined, {
      email: "self@example.com", name: "self", password,
    });
    assert.equal(signUp.status, 200, JSON.stringify(signUp.data));
    const organization = await http("/api/v1/enterprises", signUp.data.token, { name: "Own team" });
    assert.equal(organization.status, 201, JSON.stringify(organization.data));
  } finally {
    await close();
  }
});
