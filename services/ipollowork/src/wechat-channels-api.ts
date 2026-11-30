import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ServiceError } from "./errors.js";

export const wechatChannelsScopes = [143, 160, 176, 177] as const;
export const wechatChannelsPublicPath = "/api/integrations/wechat-channels";
export const wechatChannelsAccountPath = "/api/v1/me/wechat-channels";
export const wechatAppId = z.string().regex(/^wx[a-f\d]{16}$/i);
const opaque = z.string().regex(/^[\x21-\x7e]{1,4096}$/);
const ttl = z.number().int().positive().max(86_400);
const scope = z.object({ funcscope_category: z.object({ id: z.number().int() }) });
const authorization = z.object({
  authorizer_appid: wechatAppId, authorizer_access_token: opaque, authorizer_refresh_token: opaque,
  expires_in: ttl, func_info: z.array(scope).max(256),
});
const authorizerDetail = z.object({
  authorizer_info: z.object({ nick_name: z.string().trim().min(1).max(160), channels_info: z.object({ id: z.number().int() }) }),
  authorization_info: z.object({ authorizer_appid: wechatAppId }),
});
const validTimestamp = /^\d{10}$/;
const base64 = /^[A-Za-z0-9+/]+={0,2}$/;

function rejected() { return new ServiceError("WECHAT_CHANNELS_WEBHOOK_INVALID", 400, "无法验证微信通知"); }
function safeEqual(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function wechatSignatureValid(token: string, timestamp: string, nonce: string, signature: string, encrypted?: string): boolean {
  if (!validTimestamp.test(timestamp) || !/^[A-Za-z\d_-]{1,128}$/.test(nonce) || !/^[a-f\d]{40}$/i.test(signature)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 600) return false;
  const values = [token, timestamp, nonce];
  if (encrypted !== undefined) values.push(encrypted);
  return safeEqual(createHash("sha1").update(values.sort().join("")).digest("hex"), signature.toLowerCase());
}

function field(xml: string, name: string): string {
  // Only fixed, scalar fields are read. No XML entities or external resources are resolved.
  const pattern = new RegExp("<" + name + ">\\s*(?:<!\\[CDATA\\[([^\\]]*)\\]\\]>|([^<]*))\\s*</" + name + ">", "g");
  const first = pattern.exec(xml);
  if (!first || pattern.exec(xml)) return "";
  return (first[1] ?? first[2] ?? "").trim();
}

export function decodeWechatNotification(input: {
  body: string; timestamp: string; nonce: string; signature: string;
  token: string; key: string; appId: string;
}) {
  const encrypted = field(input.body, "Encrypt");
  if (!base64.test(encrypted) || !wechatSignatureValid(input.token, input.timestamp, input.nonce, input.signature, encrypted)) throw rejected();
  let xml: string;
  try {
    const key = Buffer.from(input.key + "=", "base64");
    if (key.length !== 32) throw rejected();
    const cipher = createDecipheriv("aes-256-cbc", key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    const plaintext = Buffer.concat([cipher.update(Buffer.from(encrypted, "base64")), cipher.final()]);
    const padding = plaintext.at(-1) ?? 0;
    if (padding < 1 || padding > 32 || plaintext.length < 20 + padding) throw rejected();
    if (!plaintext.subarray(-padding).every(byte => byte === padding)) throw rejected();
    const end = 20 + plaintext.readUInt32BE(16);
    if (end > plaintext.length - padding || !safeEqual(plaintext.subarray(end, -padding).toString("utf8"), input.appId)) throw rejected();
    xml = plaintext.subarray(20, end).toString("utf8");
  } catch { throw rejected(); }
  const timestamp = field(xml, "CreateTime");
  if (field(xml, "AppId") !== input.appId || !validTimestamp.test(timestamp) || Number(timestamp) > Number(input.timestamp) + 300) throw rejected();
  return {
    type: field(xml, "InfoType"), occurredAt: Number(timestamp) * 1000,
    ticket: field(xml, "ComponentVerifyTicket"), authorizer: field(xml, "AuthorizerAppid"),
    preauth: field(xml, "PreAuthCode"), code: field(xml, "AuthorizationCode"),
  };
}

export class WechatChannelsApi {
  constructor(private appId: string, private appSecret: string, private transport: typeof fetch = fetch) {}

  private async post<T>(name: string, input: Record<string, string>, schema: z.ZodType<T>, token?: string): Promise<T> {
    const url = new URL("/cgi-bin/component/" + name, "https://api.weixin.qq.com");
    if (token) url.searchParams.set("access_token", token);
    try {
      const response = await this.transport(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ component_appid: this.appId, ...input }), redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error("WeChat response unavailable");
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          size += item.value.length;
          if (size > 128 * 1024) throw new Error("WeChat response too large");
          chunks.push(item.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      return schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch {
      throw new ServiceError("WECHAT_CHANNELS_PROVIDER_FAILED", 503, "微信开放平台授权暂不可用，请稍后重试");
    }
  }

  componentToken(ticket: string) {
    return this.post("api_component_token", { component_appsecret: this.appSecret, component_verify_ticket: ticket },
      z.object({ component_access_token: opaque, expires_in: ttl }));
  }
  preauthorize(token: string) {
    return this.post("api_create_preauthcode", {}, z.object({ pre_auth_code: opaque, expires_in: ttl }), token);
  }
  async exchange(token: string, code: string) {
    const { authorization_info: grant } = await this.post("api_query_auth", { authorization_code: code },
      z.object({ authorization_info: authorization }), token);
    const detail = await this.post("api_get_authorizer_info", { authorizer_appid: grant.authorizer_appid }, authorizerDetail, token);
    if (detail.authorization_info.authorizer_appid !== grant.authorizer_appid)
      throw new ServiceError("WECHAT_CHANNELS_PROVIDER_FAILED", 503, "微信开放平台返回了不同的账号");
    return {
      appId: grant.authorizer_appid,
      nickname: detail.authorizer_info.nick_name,
      scopes: wechatChannelsScopes.filter(id => grant.func_info.some(item => item.funcscope_category.id === id)),
      accessToken: grant.authorizer_access_token, refreshToken: grant.authorizer_refresh_token, expiresIn: grant.expires_in,
    };
  }
}
