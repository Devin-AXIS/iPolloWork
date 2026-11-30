import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createService } from "../src/app.js";
import { Settings } from "../src/settings.js";
import { testConfig } from "./database.js";

const component = "wx0123456789abcdef";
const authorizer = "wxfedcba9876543210";
const key = Buffer.alloc(32, 7), token = "SyntheticWechatMessageToken";
const base = "/api/v1/me/wechat-channels";
const publicPath = "/api/integrations/wechat-channels";

function notification(event: Record<string, string>, occurredAt = Math.floor(Date.now() / 1000)) {
  const xml = Buffer.from("<xml><AppId>" + component + "</AppId><CreateTime>" + occurredAt + "</CreateTime>"
    + Object.entries(event).map(([name, value]) => "<" + name + "><![CDATA[" + value + "]]></" + name + ">").join("") + "</xml>");
  const header = Buffer.alloc(20);
  header.writeUInt32BE(xml.length, 16);
  const data = Buffer.concat([header, xml, Buffer.from(component)]);
  const pad = 32 - data.length % 32;
  const cipher = createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([data, Buffer.alloc(pad, pad)])), cipher.final()]).toString("base64");
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = "fixture";
  const signature = createHash("sha1").update([token, timestamp, nonce, encrypted].sort().join("")).digest("hex");
  return { body: "<xml><Encrypt><![CDATA[" + encrypted + "]]></Encrypt></xml>", timestamp, nonce, signature };
}

test("official WeChat Channels authorization is persisted, scoped to its Work owner, and revoked by signed WeChat events", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-channels-oauth-"));
  const config = await testConfig({
    DATA_DIR: dir, SERVICE_ORIGIN: "https://work.example.com", REQUIRE_OSS: "false",
    WECHAT_CHANNELS_COMPONENT_APP_ID: component, WECHAT_CHANNELS_COMPONENT_APP_SECRET: "a".repeat(32),
    WECHAT_CHANNELS_MESSAGE_TOKEN: token, WECHAT_CHANNELS_ENCODING_AES_KEY: key.toString("base64").slice(0, -1),
  });
  let exchanges = 0, preauth = 0;
  const options = { wechatChannelsTransport: (async (address, init) => {
    const target = new URL(String(address));
    assert.equal(target.origin, "https://api.weixin.qq.com");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.component_appid, component);
    switch (target.pathname) {
      case "/cgi-bin/component/api_component_token":
        assert.equal(body.component_verify_ticket, "synthetic-ticket");
        return Response.json({ component_access_token: "synthetic-component-token", expires_in: 7200 });
      case "/cgi-bin/component/api_create_preauthcode":
        assert.equal(target.searchParams.get("access_token"), "synthetic-component-token");
        return Response.json({ pre_auth_code: "synthetic-preauth-" + ++preauth, expires_in: 1800 });
      case "/cgi-bin/component/api_query_auth":
        exchanges++;
        assert.equal(body.authorization_code, "synthetic-auth-code");
        return Response.json({ authorization_info: { authorizer_appid: authorizer, authorizer_access_token: "private-access",
          authorizer_refresh_token: "private-refresh", expires_in: 7200,
          func_info: [{ funcscope_category: { id: 176 } }, { funcscope_category: { id: 17 } }] } });
      case "/cgi-bin/component/api_get_authorizer_info":
        assert.equal(body.authorizer_appid, authorizer);
        return Response.json({ authorizer_info: { nick_name: "样例视频号", channels_info: { id: 0 } },
          authorization_info: { authorizer_appid: authorizer } });
      default: throw new Error("Unexpected WeChat endpoint");
    }
  }) as typeof fetch };
  let service = await createService(config, options);
  let ip = 0;
  const send = (path: string, init: RequestInit = {}, bearer?: string) => service.app.request(config.origin + path, {
    ...init, headers: { "x-ipollo-peer-ip": "192.0.2." + ++ip,
      ...(bearer ? { authorization: "Bearer " + bearer } : {}), ...(init.headers ?? {}) },
  });
  const signup = async (name: string): Promise<string> => {
    const response = await send("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, email: name + "@example.com", password: "Synthetic-Test-Password-1" }) });
    assert.equal(response.status, 200);
    return (await response.json()).token;
  };
  const push = (event: ReturnType<typeof notification>, signature = event.signature) =>
    send(publicPath + "/events?" + new URLSearchParams({ timestamp: event.timestamp, nonce: event.nonce, msg_signature: signature }),
      { method: "POST", headers: { "content-type": "text/xml" }, body: event.body });
  try {
    const owner = await signup("owner"), other = await signup("other");
    assert.equal((await send(base)).status, 401);
    assert.deepEqual(await (await send(base, {}, owner)).json(), { availability: "waiting-ticket", accounts: [] });
    const ticket = notification({ InfoType: "component_verify_ticket", ComponentVerifyTicket: "synthetic-ticket" });
    assert.equal((await push(ticket, "0".repeat(40))).status, 400);
    assert.equal((await push(ticket)).status, 200);
    const ready = await (await send(base, {}, owner)).json();
    assert.equal(ready.availability, "ready");

    const start = () => send(base + "/authorizations", { method: "POST" }, owner);
    const started = await start();
    assert.equal(started.status, 201);
    const attempt = await started.json();
    assert.deepEqual(await (await start()).json(), attempt);
    assert.equal(preauth, 1);
    const progress = base + "/authorizations/" + attempt.attemptId;
    assert.equal((await send(progress, {}, other)).status, 404);
    const path = new URL(attempt.url).pathname;
    const launcher = await send(path);
    assert.equal(launcher.status, 200);
    assert.equal(launcher.headers.get("referrer-policy"), "origin");
    const page = await launcher.text();
    const link = page.match(/href="([^"]+)"/)?.[1];
    assert.ok(link);
    const consent = new URL(link.replaceAll("&amp;", "&"));
    assert.equal(consent.origin, "https://mp.weixin.qq.com");
    assert.equal(consent.searchParams.get("auth_type"), "5");
    assert.match(page, /referrerpolicy="origin"/);
    assert.doesNotMatch(page, /synthetic-component-token|private-refresh/);
    assert.equal((await send(publicPath + "/launch.js")).status, 200);

    const callback = new URL(consent.searchParams.get("redirect_uri")!);
    const completed = callback.pathname + "?auth_code=synthetic-auth-code";
    const invalid = completed.replace(/\/callback\/[^?]+/, "/callback/" + "A".repeat(43));
    assert.equal((await send(invalid)).status, 410);
    const signed = notification({ InfoType: "authorized", AuthorizerAppid: authorizer,
      AuthorizationCode: "synthetic-auth-code", PreAuthCode: "synthetic-preauth-1" });
    const [first, second] = await Promise.all([send(completed), push(signed)]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(exchanges, 1);
    assert.equal((await push(signed)).status, 200);
    assert.equal(exchanges, 1);
    const linked = await (await send(progress, {}, owner)).json();
    assert.deepEqual(linked, { status: "connected", accountId: authorizer });
    const result = await (await send(base, {}, owner)).text();
    assert.doesNotMatch(result, /private-access|private-refresh|synthetic/);
    const [{ name, scopes }] = JSON.parse(result).accounts;
    assert.equal(name, "样例视频号");
    assert.deepEqual(scopes, [176]);
    assert.deepEqual((await (await send(base, {}, other)).json()).accounts, []);
    const stored = await service.store.one<{ credentials: string }>("SELECT credentials FROM wechat_channels_connections WHERE app_id=?", authorizer);
    assert.ok(stored);
    assert.doesNotMatch(stored.credentials, /private-/);
    assert.equal(new Settings(service.store, config.secret).decrypt(stored.credentials).refreshToken, "private-refresh");

    await service.close();
    service = await createService(config, options);
    assert.deepEqual(await (await send(progress, {}, owner)).json(), linked);
    const revoke = notification({ InfoType: "unauthorized", AuthorizerAppid: authorizer }, Math.floor(Date.now() / 1000) + 1);
    assert.equal((await push(revoke)).status, 200);
    assert.deepEqual((await (await send(base, {}, owner)).json()).accounts, []);
    assert.deepEqual(await (await send(progress, {}, owner)).json(), { status: "failed", accountId: null });
    assert.equal(await service.store.one("SELECT credentials FROM wechat_channels_connections WHERE app_id=?", authorizer), undefined);
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});
