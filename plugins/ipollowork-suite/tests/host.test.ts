import test from "node:test";
import assert from "node:assert/strict";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import packageInfo from "../package.json" with { type: "json" };
import runtimePin from "../../../integrations/runtime/upstream.json" with { type: "json" };
import { apply, type HostContext } from "../src/host/index.ts";
import type { Decision, ToolCall } from "../src/host/management.ts";

for (const dedicatedDesktop of [false, true]) test(`native authorization and delivery policy (${dedicatedDesktop})`, async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-host-"));
  const anchor = join(dir, "package.json");
  const runtimeVersion = runtimePin.npmVersion;
  if (dedicatedDesktop) {
    const cli = join(dir, "node_modules", "@deepseek-ai", "dsh");
    await mkdir(cli, { recursive: true });
    await writeFile(join(cli, "package.json"), JSON.stringify({
      name: "@deepseek-ai/dsh", version: runtimeVersion, exports: { "./package.json": "./package.json" },
    }));
  }
  await writeFile(anchor, JSON.stringify({
    name: dedicatedDesktop ? "@ipollo/desktop-runtime" : "@deepseek-ai/dsh",
    version: dedicatedDesktop ? "0.0.0" : runtimeVersion,
  }));
  let handler:
    | ((request: IncomingMessage, response: ServerResponse) => Promise<void>)
    | undefined;
  let guard:
    | ((call: ToolCall, next: () => Promise<Decision>) => Promise<Decision>)
    | undefined;
  let indexTap: ((html: string) => string) | undefined;
  const disposers: (() => void | Promise<void>)[] = [];
  const subscriptions: string[] = [];
  let inventoryReads = 0;
  const ctx: HostContext = {
    fs: {
      resolve: async () => {
        throw new Error("No file requested");
      },
      contains: () => false,
      stat: async () => undefined,
      readByteRange: async () => new Uint8Array(),
      processPath: () => "",
    },
    logger: { warn: () => {} },
    effect: (setup) => {
      const dispose = setup();
      if (dispose) disposers.push(dispose);
    },
    on: (_name, listener) => {
      subscriptions.push(_name);
      if (_name === "tools/pre-execute")
        guard = listener as NonNullable<typeof guard>;
      const off = () => {
        guard = undefined;
      };
      disposers.push(off);
      return off;
    },
    fiber: { entry: { id: "entry:suite" } },
    webServer: {
      register: (route) => {
        if (route.auth === "anonymous") return () => {};
        handler = route.handler;
        return () => {
          handler = undefined;
        };
      },
      tapIndex: (transform) => {
        indexTap = transform;
        return () => {
          indexTap = undefined;
        };
      },
    },
    connection: {
      admit: (request) =>
        request.headers.cookie === "owner=test" ? { peer: {} } : { rejection: 401 },
    },
    credentials: {
      readRecord: async () => undefined,
      modifyRecord: async () => undefined,
      deleteRecord: async () => {},
    },
    pluginManager: { listBundles: async () => { inventoryReads++; return []; } },
    profileContext: { installAnchor: anchor, home: dir },
    workspaceRegistry: { environments: { mainDirectory: () => { throw Error("No workspace") } }, list: () => [] },
    sessionQuery: { readSurface: async () => ({ events: [] }) },
  };
  apply(ctx, { catalogPath: resolve("catalog/index.json"), dedicatedDesktop });
  assert(!subscriptions.includes("session/event"));
  assert(!subscriptions.includes("agent/created"));
  const server = createServer((request, response) => {
    if (handler) void handler(request, response);
    else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/ipollowork-suite`;
  try {
    assert.match(indexTap?.("<head><title>DeepSeek Harness</title></head>") ?? "", /<title>iPolloWork<\/title>/);
    assert.equal((await fetch(base + "/info")).status, 401);
    assert.equal(
      (
        await fetch(base + "/account/sign-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
      401,
    );
    const info = await fetch(base + "/info", {
      headers: { Cookie: "owner=test" },
    });
    const details = await info.json();
    assert.equal(details.version, packageInfo.version);
    assert(!('accountOrigin' in details));
    const account = await fetch(base + "/account", {
      headers: { Cookie: "owner=test" },
    });
    assert.deepEqual(await account.json(), { status: "anonymous" });
    const preview = await fetch(base + "/catalog?view=local&language=zh", { headers: { Cookie: "owner=test" } });
    assert.equal(preview.status, 200);
    const previewState = await preview.json();
    assert.equal(previewState.inventoryPending, true);
    assert.deepEqual(previewState.items.slice(0, 2).map(({ title }: { title: string }) => title), ["设计工作台", "视频工作台"]);
    assert.equal(inventoryReads, 0);
    const catalog = await fetch(base + "/catalog", { headers: { Cookie: "owner=test" } });
    assert.equal(catalog.status, 200);
    const market = await catalog.json();
    assert.equal(market.runtimeVersion, runtimeVersion);
    assert.deepEqual(market.items.slice(0, 2).map(({ title, compatible }: { title: string; compatible: boolean }) =>
      [title, compatible]), [["Design Studio", true], ["Video Studio", true]]);
    const availability=await fetch(base+'/cloud/availability',{headers:{Cookie:'owner=test'}});
    assert.deepEqual(await availability.json(),{enabled:false});
    assert.equal((await fetch(base+'/cloud/projects',{method:'POST',headers:{Cookie:'owner=test','Content-Type':'application/json'},body:'{}'})).status,409);
    assert.equal((await fetch(base + "/membership")).status, 401);
    assert.equal((await fetch(base + "/membership", { headers: { Cookie: "owner=test" } })).status, 401);
    assert(guard);
    assert.equal(
      (
        await guard(
          {
            name: "plugin_manager",
            arguments: { action: "remove_bundle", target: "@ipollo/dsh-suite" },
          },
          async () => ({ kind: "allow" }),
        )
      ).kind,
      dedicatedDesktop ? "deny" : "allow",
    );
    for (const dispose of disposers.reverse()) await dispose();
    assert.equal(
      (await fetch(base + "/info", { headers: { Cookie: "owner=test" } }))
        .status,
      404,
    );
    assert.equal(guard, undefined);
    assert.equal(indexTap, undefined);
    assert.equal((await fetch(base + "/membership", { headers: { Cookie: "owner=test" } })).status, 404);
  } finally {
    await new Promise<void>((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
    await rm(dir, { recursive: true, force: true });
  }
});
