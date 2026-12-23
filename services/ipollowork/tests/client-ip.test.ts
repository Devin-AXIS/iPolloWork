import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createClientIpResolver, parseTrustedProxies } from "../src/client-ip.js";
import { loadConfig } from "../src/config.js";
import { startHttpService } from "../src/http-server.js";

const headers = (values: Record<string, string>) => new Headers(values);

test("x-real-ip mode keeps exact-address behaviour and adds CIDR networks", () => {
  const exact = createClientIpResolver(["192.0.2.10"], "x-real-ip");
  assert.equal(exact("192.0.2.10", headers({ "x-real-ip": "203.0.113.7" })), "203.0.113.7");
  assert.equal(exact("::ffff:192.0.2.10", headers({ "x-real-ip": "203.0.113.7" })), "203.0.113.7");
  assert.equal(exact("192.0.2.11", headers({ "x-real-ip": "203.0.113.7" })), "192.0.2.11");
  assert.equal(exact("192.0.2.10", headers({ "x-real-ip": "not-an-ip" })), "192.0.2.10");
  assert.equal(exact("192.0.2.10", headers({ "x-forwarded-for": "203.0.113.7" })), "192.0.2.10");

  const network = createClientIpResolver(["10.0.0.0/8"], "x-real-ip");
  assert.equal(network("10.42.3.9", headers({ "x-real-ip": "203.0.113.7" })), "203.0.113.7");
  assert.equal(network("11.0.0.1", headers({ "x-real-ip": "203.0.113.7" })), "11.0.0.1");
  assert.equal(network("10.42.3.9", headers({ "x-real-ip": "" })), "10.42.3.9");

  const none = createClientIpResolver([], "x-real-ip");
  assert.equal(none("::ffff:198.51.100.4", headers({ "x-real-ip": "203.0.113.7" })), "198.51.100.4");
});

test("x-forwarded-for mode returns the nearest untrusted hop", () => {
  // Client -> load balancer (100.64.0.0/10) -> ingress (10.0.0.0/8) -> service.
  const resolve = createClientIpResolver(["10.0.0.0/8", "100.64.0.0/10"], "x-forwarded-for");
  assert.equal(resolve("10.1.2.3", headers({ "x-forwarded-for": "203.0.113.7, 100.64.0.5" })), "203.0.113.7");
  // A client-supplied address on the left is ignored.
  assert.equal(resolve("10.1.2.3", headers({ "x-forwarded-for": "198.51.100.1, 203.0.113.7, 100.64.0.5" })), "203.0.113.7");
  // Repeated headers are combined in order.
  const repeated = new Headers();
  repeated.append("x-forwarded-for", "198.51.100.1");
  repeated.append("x-forwarded-for", "203.0.113.7, 100.64.0.5");
  assert.equal(resolve("10.1.2.3", repeated), "203.0.113.7");
  // Headers from an untrusted peer are ignored.
  assert.equal(resolve("198.51.100.9", headers({ "x-forwarded-for": "203.0.113.7" })), "198.51.100.9");
  // Without the header, or with only trusted hops, the result stays on known addresses.
  assert.equal(resolve("10.1.2.3", headers({})), "10.1.2.3");
  assert.equal(resolve("10.1.2.3", headers({ "x-forwarded-for": "10.9.9.9, 100.64.0.5" })), "10.9.9.9");
  // A malformed hop stops the walk at the last verified address.
  assert.equal(resolve("10.1.2.3", headers({ "x-forwarded-for": "203.0.113.7, junk, 100.64.0.5" })), "100.64.0.5");
  // Hops written as ip:port are read as addresses.
  assert.equal(resolve("10.1.2.3", headers({ "x-forwarded-for": "203.0.113.7:4431, 100.64.0.5:80" })), "203.0.113.7");
  assert.equal(resolve("10.1.2.3", headers({ "x-forwarded-for": "[2001:db8::7]:4431" })), "2001:db8::7");
  // x-real-ip is not read in this mode.
  assert.equal(resolve("10.1.2.3", headers({ "x-real-ip": "198.51.100.1" })), "10.1.2.3");
});

test("x-forwarded-for mode supports IPv6 networks and mapped IPv4 peers", () => {
  const resolve = createClientIpResolver(["fd00::/8", "10.0.0.0/8"], "x-forwarded-for");
  assert.equal(resolve("fd00::2", headers({ "x-forwarded-for": "2001:db8::7" })), "2001:db8::7");
  assert.equal(resolve("::ffff:10.0.0.2", headers({ "x-forwarded-for": "::ffff:203.0.113.7" })), "203.0.113.7");
  // IPv6 networks never trust IPv4 peers, including mapped ones.
  const ipv6Only = createClientIpResolver(["::/1"], "x-real-ip");
  assert.equal(ipv6Only("10.0.0.1", headers({ "x-real-ip": "203.0.113.7" })), "10.0.0.1");
  assert.equal(ipv6Only("::ffff:10.0.0.1", headers({ "x-real-ip": "203.0.113.7" })), "10.0.0.1");
  assert.equal(ipv6Only("::2", headers({ "x-real-ip": "203.0.113.7" })), "203.0.113.7");
});

test("trusted proxy settings accept addresses and CIDR networks only", () => {
  assert.deepEqual(parseTrustedProxies(" 10.0.0.0/8, 192.0.2.10 ,fd00::/8,, "), ["10.0.0.0/8", "192.0.2.10", "fd00::/8"]);
  assert.deepEqual(parseTrustedProxies(""), []);
  for (const value of ["proxy.internal", "0.0.0.0/0", "::/0", "10.0.0.0/33", "10.0.0.0/8/1", "10.0.0.0/", "10.0.0.0/-1", "fd00::/129", "10.0.0.0/8a"])
    assert.throws(() => parseTrustedProxies(value), /TRUSTED_PROXY_IPS accepts IP addresses and CIDR networks only/, value);
});

test("configuration reads the trusted proxy header and rejects unknown ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-client-ip-config-"));
  const base = {
    DATA_DIR: dir,
    DATABASE_URL: "postgresql://localhost/accounts",
    APP_DATA_DATABASE_URL: "postgresql://localhost/apps",
  };
  try {
    const defaults = loadConfig(base);
    assert.deepEqual(defaults.trustedProxyIps, []);
    assert.equal(defaults.trustedProxyHeader, "x-real-ip");
    const forwarded = loadConfig({ ...base, TRUSTED_PROXY_IPS: "10.0.0.0/8", TRUSTED_PROXY_HEADER: "x-forwarded-for" });
    assert.deepEqual(forwarded.trustedProxyIps, ["10.0.0.0/8"]);
    assert.equal(forwarded.trustedProxyHeader, "x-forwarded-for");
    assert.equal(loadConfig({ ...base, TRUSTED_PROXY_HEADER: "X-Forwarded-For" }).trustedProxyHeader, "x-forwarded-for");
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_HEADER: "forwarded" }));
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "proxy.internal" }), /CIDR/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the HTTP listener passes the resolved client address to the application", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-client-ip-http-"));
  const config = {
    ...loadConfig({
      DATA_DIR: dir,
      DATABASE_URL: "postgresql://localhost/accounts",
      APP_DATA_DATABASE_URL: "postgresql://localhost/apps",
      PORT: "4785",
      TRUSTED_PROXY_IPS: "127.0.0.0/8,::1",
      TRUSTED_PROXY_HEADER: "x-forwarded-for",
    }),
    port: 0,
  };
  const seen: string[] = [];
  const service = {
    app: { fetch: (request: Request) => { seen.push(request.headers.get("x-ipollo-peer-ip") ?? ""); return new Response("ok"); } },
    relay: { attach: () => () => {}, close: async () => {} },
    beginDrain: () => {},
    close: async () => {},
  } as unknown as Parameters<typeof startHttpService>[1];
  const { server, stop } = startHttpService(config, service);
  try {
    await new Promise<void>((resolve) => server.listening ? resolve() : server.once("listening", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/`;
    await fetch(url, { headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.7", "x-ipollo-peer-ip": "192.0.2.99" } });
    await fetch(url);
    assert.deepEqual(seen, ["203.0.113.7", "127.0.0.1"]);
  } finally {
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
});
