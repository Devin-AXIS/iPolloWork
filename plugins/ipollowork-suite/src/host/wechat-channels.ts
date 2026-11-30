import { z } from "zod";
import type { AccountService } from "./account.ts";
import { desktopEnterprise, hasWechatChannelsDesktop } from "./desktop-enterprise.ts";
import { SuiteError } from "./errors.ts";

const base = "/api/v1/me/wechat-channels";
const startResult = z.object({ attemptId: z.uuid(), expiresAt: z.number().int().positive(), url: z.url().max(2048) });
const connection = z.object({ id: z.string().regex(/^wx[a-f\d]{16}$/i), name: z.string().max(160),
  scopes: z.array(z.number().int()).max(4), authorizedAt: z.number().int() });
const accountState = z.object({ availability: z.enum(["unavailable", "waiting-ticket", "ready"]), accounts: z.array(connection) });
const attemptState = z.object({ status: z.enum(["pending", "processing", "connected", "failed", "expired"]), accountId: connection.shape.id.nullable() });

/** Forward only the owner workbench's supported operations. The device never receives WeChat tokens. */
export async function wechatChannelsRequest(account: AccountService, origin: string, path: string, method: string | undefined, signal: AbortSignal) {
  if (path === "/wechat-channels" && method === "GET") {
    try { return accountState.parse(await account.request(base, undefined, "GET", signal)); }
    catch (error) {
      if (error instanceof SuiteError && error.status === 404) return { availability: "unavailable", accounts: [] };
      throw error;
    }
  }
  if (path === "/wechat-channels/authorizations" && method === "POST") {
    const result = startResult.parse(await account.request(base + "/authorizations", {}, "POST", signal, { timeoutMs: 25_000 }));
    const url = new URL(result.url);
    if (url.origin !== origin || url.protocol !== "https:" || url.username || url.password || url.search || url.hash
      || !/^\/api\/integrations\/wechat-channels\/launch\/[A-Za-z\d_-]{43}$/.test(url.pathname))
      throw new SuiteError("IPW_WECHAT_CHANNELS_INVALID_LAUNCH", 502);
    let embedded = false;
    if (!signal.aborted && hasWechatChannelsDesktop()) {
      embedded = await desktopEnterprise("wechat-channels-open", {
        attemptId: result.attemptId, url: url.href, accountOrigin: origin,
      }).then(() => true, () => false);
    }
    return { ...result, embedded };
  }
  const match = /^\/wechat-channels\/authorizations\/([^/]+)$/.exec(path);
  const id = match && z.uuid().safeParse(match[1]);
  if (!id || !id.success || method !== "GET") throw new SuiteError("IPW_WECHAT_CHANNELS_NOT_FOUND", 404);
  const result = attemptState.parse(await account.request(base + "/authorizations/" + id.data, undefined, "GET", signal));
  if (hasWechatChannelsDesktop() && result.status !== "pending" && result.status !== "processing") {
    await desktopEnterprise("wechat-channels-close", { attemptId: id.data }).catch(() => undefined);
  }
  return result;
}
