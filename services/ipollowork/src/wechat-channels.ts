import { createHash, randomBytes, randomUUID } from "node:crypto";
import { bodyLimit } from "hono/body-limit";
import type { App } from "./http.js";
import type { Config, WechatChannelsConfig } from "./config.js";
import type { Store } from "./database.js";
import type { Settings } from "./settings.js";
import { ServiceError } from "./errors.js";
import { decodeWechatNotification, wechatSignatureValid, WechatChannelsApi, wechatAppId, wechatChannelsAccountPath as accountPath,
  wechatChannelsPublicPath as publicPath } from "./wechat-channels-api.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const validState = /^[A-Za-z\d_-]{43}$/;
const validAttempt = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const validCode = /^[\x21-\x7e]{1,4096}$/;
const ticketLife = 12 * 60 * 60_000;
const attemptLife = 10 * 60_000;

type Attempt = {
  id: string; user_id: string; launch_secret: string | null;
  status: "pending" | "processing" | "connected" | "failed";
  expires_at: string | number; account_id: string | null;
};
type Connection = { app_id: string; nickname: string; scopes_json: string; authorized_at: string | number };

class WechatChannelsAuthorization {
  private api: WechatChannelsApi;
  private platformKey: string;
  constructor(private store: Store, private settings: Settings, private config: WechatChannelsConfig,
    private origin: string, transport?: typeof fetch) {
    this.api = new WechatChannelsApi(config.appId, config.appSecret, transport);
    this.platformKey = "wechat-channels/" + config.appId;
  }

  private available(saved: Record<string, string>): boolean {
    return Number(saved.tokenExpiresAt) > Date.now() + 60_000 ||
      Boolean(saved.ticket && Number(saved.ticketAt) > Date.now() - ticketLife);
  }

  private componentToken(): Promise<string> {
    return this.store.transaction(async () => {
      await this.store.one("SELECT pg_advisory_xact_lock(hashtext(?))", this.platformKey);
      const saved = await this.settings.get(this.platformKey);
      if (saved.componentToken && Number(saved.tokenExpiresAt) > Date.now() + 60_000) return saved.componentToken;
      if (!saved.ticket || Number(saved.ticketAt) <= Date.now() - ticketLife)
        throw new ServiceError("WECHAT_CHANNELS_WAITING_TICKET", 503, "微信开放平台尚未发送可用的验证票据");
      const value = await this.api.componentToken(saved.ticket);
      await this.settings.set(this.platformKey, {
        componentToken: value.component_access_token, tokenExpiresAt: String(Date.now() + value.expires_in * 1000),
      });
      return value.component_access_token;
    });
  }

  async list(user: string) {
    const saved = await this.settings.get(this.platformKey);
    const rows = await this.store.all<Connection>(
      "SELECT app_id,nickname,array_to_json(scopes)::text AS scopes_json,authorized_at FROM wechat_channels_connections WHERE user_id=? ORDER BY authorized_at DESC", user);
    return {
      availability: this.available(saved) ? "ready" : "waiting-ticket",
      accounts: rows.map(row => ({ id: row.app_id, name: row.nickname, scopes: JSON.parse(row.scopes_json) as number[], authorizedAt: Number(row.authorized_at) })),
    };
  }

  private launchResult(attempt: Pick<Attempt, "id" | "expires_at">, state: string) {
    return { attemptId: attempt.id, expiresAt: Number(attempt.expires_at), url: this.origin + publicPath + "/launch/" + state };
  }

  async start(user: string) {
    const token = await this.componentToken();
    return this.store.transaction(async () => {
      await this.store.one("SELECT pg_advisory_xact_lock(hashtext(?))", this.platformKey + "/owner/" + user);
      const recent = await this.store.one<Attempt>(
        "SELECT * FROM wechat_channels_pending WHERE user_id=? AND status='pending' AND expires_at>? ORDER BY expires_at DESC LIMIT 1",
        user, Date.now() + 30_000);
      if (recent?.launch_secret) return this.launchResult(recent, this.settings.decrypt(recent.launch_secret).state!);
      const preauth = await this.api.preauthorize(token);
      const id = randomUUID(), state = randomBytes(32).toString("base64url");
      const expiresAt = Date.now() + Math.min(attemptLife, preauth.expires_in * 1000);
      await this.store.run("DELETE FROM wechat_channels_pending WHERE expires_at<?", Date.now() - 86_400_000);
      await this.store.run("INSERT INTO wechat_channels_pending(id,user_id,state_hash,preauth_hash,launch_secret,status,expires_at)"
        + " VALUES(?,?,?,?,?,'pending',?)", id, user, digest(state), digest(preauth.pre_auth_code),
        this.settings.encrypt({ state, preauth: preauth.pre_auth_code }), expiresAt);
      return this.launchResult({ id, expires_at: expiresAt }, state);
    });
  }

  async progress(user: string, id: string) {
    const attempt = validAttempt.test(id) && await this.store.one<Attempt>(
      "SELECT id,status,expires_at,account_id FROM wechat_channels_pending WHERE id=? AND user_id=?", id, user);
    if (!attempt) throw new ServiceError("WECHAT_CHANNELS_ATTEMPT_NOT_FOUND", 404, "授权请求不存在");
    if (attempt.status === "connected") {
      const linked = await this.store.one("SELECT app_id FROM wechat_channels_connections WHERE app_id=? AND user_id=?", attempt.account_id, user);
      return { status: linked ? "connected" : "failed", accountId: linked ? attempt.account_id : null };
    }
    return { status: Number(attempt.expires_at) <= Date.now() ? "expired" : attempt.status, accountId: null };
  }

  async launch(state: string): Promise<URL | null> {
    if (!validState.test(state)) return null;
    const attempt = await this.store.one<Attempt>(
      "SELECT launch_secret FROM wechat_channels_pending WHERE state_hash=? AND status='pending' AND expires_at>?",
      digest(state), Date.now());
    if (!attempt?.launch_secret) return null;
    const saved = this.settings.decrypt(attempt.launch_secret);
    if (!saved.preauth) return null;
    const url = new URL("https://mp.weixin.qq.com/cgi-bin/componentloginpage");
    url.search = new URLSearchParams({
      component_appid: this.config.appId, pre_auth_code: saved.preauth, auth_type: "5",
      redirect_uri: this.origin + publicPath + "/callback/" + state,
    }).toString();
    return url;
  }

  private async settle(attempt: Attempt, code: string, occurredAt: number, expectedAppId?: string) {
    const claimed = await this.store.one<{ id: string }>(
      "UPDATE wechat_channels_pending SET status='processing',launch_secret=NULL WHERE id=? AND status='pending' AND expires_at>? RETURNING id",
      attempt.id, Date.now());
    if (!claimed) return;
    try {
      const grant = await this.api.exchange(await this.componentToken(), code);
      if (expectedAppId && expectedAppId !== grant.appId) throw new Error("Account mismatch");
      if (!grant.scopes.length) throw new Error("No WeChat Channels scopes");
      await this.store.transaction(async () => {
        const key = this.platformKey + "/revoked/" + grant.appId;
        await this.store.one("SELECT pg_advisory_xact_lock(hashtext(?))", key);
        const revocation = await this.settings.get(key);
        if (Number(revocation.revokedAt) >= occurredAt) throw new Error("The grant has been revoked");
        const owner = await this.store.one('SELECT id FROM "user" WHERE id=? AND NOT COALESCE(banned,false)', attempt.user_id);
        if (!owner) throw new Error("Owner unavailable");
        const connection = await this.store.one("INSERT INTO wechat_channels_connections(app_id,user_id,nickname,scopes,credentials,authorized_at)"
          + " VALUES(?,?,?,?::integer[],?,?) ON CONFLICT(app_id) DO UPDATE SET nickname=excluded.nickname,scopes=excluded.scopes,"
          + " credentials=excluded.credentials,authorized_at=excluded.authorized_at"
          + " WHERE wechat_channels_connections.user_id=excluded.user_id"
          + " AND wechat_channels_connections.authorized_at<=excluded.authorized_at RETURNING app_id",
        grant.appId, attempt.user_id, grant.nickname, grant.scopes.map(String),
        this.settings.encrypt({ accessToken: grant.accessToken, refreshToken: grant.refreshToken,
          expiresAt: String(Date.now() + grant.expiresIn * 1000) }), occurredAt);
        if (!connection) throw new Error("The account is linked elsewhere or a newer authorization exists");
        await this.store.run("UPDATE wechat_channels_pending SET status='connected',account_id=? WHERE id=?", grant.appId, attempt.id);
      });
    } catch {
      // The code may already have been exchanged. Start a new authorization instead of reusing it.
      await this.store.run("UPDATE wechat_channels_pending SET status='failed' WHERE id=? AND status='processing'", attempt.id);
    }
  }

  async callback(state: string, code: string) {
    if (!validState.test(state)) return false;
    const attempt = await this.store.one<Attempt>(
      "SELECT * FROM wechat_channels_pending WHERE state_hash=? AND expires_at>?", digest(state), Date.now());
    if (!attempt) return false;
    if (validCode.test(code)) await this.settle(attempt, code, Math.floor(Date.now() / 1000) * 1000);
    return true;
  }

  async event(input: { body: string; timestamp: string; nonce: string; signature: string }) {
    const event = decodeWechatNotification({ ...input, token: this.config.messageToken, key: this.config.encodingAesKey, appId: this.config.appId });
    if (event.type === "component_verify_ticket" && validCode.test(event.ticket)) {
      await this.store.transaction(async () => {
        await this.store.one("SELECT pg_advisory_xact_lock(hashtext(?))", this.platformKey);
        const saved = await this.settings.get(this.platformKey);
        if (event.occurredAt >= (Number(saved.ticketAt) || 0))
          await this.settings.set(this.platformKey, { ticket: event.ticket, ticketAt: String(event.occurredAt) });
      });
      return;
    }
    if (!wechatAppId.safeParse(event.authorizer).success) return;
    if (event.type === "unauthorized") {
      await this.store.transaction(async () => {
        const key = this.platformKey + "/revoked/" + event.authorizer;
        await this.store.one("SELECT pg_advisory_xact_lock(hashtext(?))", key);
        const saved = await this.settings.get(key);
        if (event.occurredAt > (Number(saved.revokedAt) || 0)) await this.settings.set(key, { revokedAt: String(event.occurredAt) });
        await this.store.run("DELETE FROM wechat_channels_connections WHERE app_id=? AND authorized_at<=?", event.authorizer, event.occurredAt);
      });
      return;
    }
    if ((event.type === "authorized" || event.type === "updateauthorized") && validCode.test(event.preauth) && validCode.test(event.code)) {
      const attempt = await this.store.one<Attempt>(
        "SELECT * FROM wechat_channels_pending WHERE preauth_hash=? AND expires_at>?", digest(event.preauth), Date.now());
      if (attempt) await this.settle(attempt, event.code, event.occurredAt, event.authorizer);
    }
  }
}

function escapeAttribute(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

export function mountWechatChannels(app: App, store: Store, settings: Settings, config: Config, transport?: typeof fetch) {
  const provider = config.wechatChannels;
  const authorization = provider && new WechatChannelsAuthorization(store, settings, provider, config.origin, transport);
  const configured = () => {
    if (!authorization) throw new ServiceError("WECHAT_CHANNELS_UNAVAILABLE", 404, "尚未开通微信视频号第三方授权");
    return authorization;
  };
  app.get(accountPath, async c => c.json(authorization
    ? await authorization.list(c.get("actor").id) : { availability: "unavailable", accounts: [] }));
  app.post(accountPath + "/authorizations", async c => c.json(await configured().start(c.get("actor").id), 201));
  app.get(accountPath + "/authorizations/:id", async c => c.json(await configured().progress(c.get("actor").id, c.req.param("id") ?? "")));

  app.get(publicPath + "/launch/:state", async c => {
    c.header("Cache-Control", "no-store");
    const url = await configured().launch(c.req.param("state") ?? "");
    if (!url) return c.text("授权请求已结束，请返回 iPolloWork。", 410);
    return c.html('<!doctype html><meta charset="utf-8"><title>微信视频号授权</title><p>'
      + '<a id="continue" referrerpolicy="origin" href="' + escapeAttribute(url.href) + '">继续到微信扫码授权</a></p>'
      + '<script src="' + publicPath + '/launch.js"></script>');
  });
  app.get(publicPath + "/launch.js", c => c.body('document.getElementById("continue").click()', 200,
    { "Content-Type": "text/javascript; charset=utf-8" }));
  app.get(publicPath + "/callback/:state", async c => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const ok = await configured().callback(c.req.param("state") ?? "", c.req.query("auth_code") ?? "");
    return c.html('<!doctype html><meta charset="utf-8"><title>微信视频号授权</title><p>'
      + (ok ? "请返回 iPolloWork 查看视频号授权结果。" : "授权请求已过期，请返回 iPolloWork 重新发起。") + '</p>', ok ? 200 : 410);
  });
  app.get(publicPath + "/events", c => {
    const { timestamp = "", nonce = "", signature = "", echostr = "" } = c.req.query();
    if (!provider || !/^[A-Za-z\d_-]{1,256}$/.test(echostr)
      || !wechatSignatureValid(provider.messageToken, timestamp, nonce, signature)) return c.text("invalid", 400);
    return c.text(echostr);
  });
  app.post(publicPath + "/events", bodyLimit({ maxSize: 65_536 }), async c => {
    const { timestamp = "", nonce = "", msg_signature = "" } = c.req.query();
    await configured().event({ body: await c.req.text(), timestamp, nonce, signature: msg_signature });
    return c.text("success");
  });
}
