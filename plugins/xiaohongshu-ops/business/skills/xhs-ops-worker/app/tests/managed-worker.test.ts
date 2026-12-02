import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface Workbench {
  actions: {
    'open-workbench': () => Promise<{ url: string }>
    'list-accounts': () => Promise<{ accounts: { handle: string }[] }>
  }
  dispose(): void
}

async function close(server: Server) {
  if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
}

async function waitForShutdown(origin: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (!await fetch(origin + '/healthz', { signal: AbortSignal.timeout(500) }).then(response => response.ok, () => false)) return
    await delay(50)
  }
  assert.fail('The private worker did not shut down')
}

test('two real workbench workers ignore an existing healthy daemon and isolate host storage', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-xhs-isolated-workers-'))
  const workers: Workbench[] = []
  let incumbentRequests = 0
  const incumbent = createServer((_request, response) => {
    incumbentRequests++
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ ok: true, service: 'xiaohongshu-ops', embedded: true }))
  })
  const previous = ['XHS_OPS_ORIGIN', 'XHS_OPS_DATA_DIR', 'XHS_OPS_API_TOKEN', 'IPOLLOWORK_NODE_BIN'].map(name => [name, process.env[name]] as const)
  try {
    await new Promise<void>(resolve => incumbent.listen(0, '127.0.0.1', resolve))
    const address = incumbent.address()
    assert.ok(address && typeof address !== 'string')
    const incumbentOrigin = `http://127.0.0.1:${address.port}`
    process.env.XHS_OPS_ORIGIN = incumbentOrigin
    process.env.XHS_OPS_DATA_DIR = join(directory, 'ambient-data')
    process.env.XHS_OPS_API_TOKEN = 'ambient-standalone-test-token'
    process.env.IPOLLOWORK_NODE_BIN = process.execPath

    const runtime = join(directory, 'business/runtime')
    const wrapper = join(directory, 'business/service/workbench.mjs')
    const binary = `sharp-${process.platform}-${process.arch}`
    const vendor = join(runtime, 'vendor/@img', binary, 'lib')
    await Promise.all([mkdir(join(runtime, 'dist'), { recursive: true }), mkdir(join(runtime, 'public'), { recursive: true }),
      mkdir(join(directory, 'business/service'), { recursive: true }), mkdir(vendor, { recursive: true })])
    const require = createRequire(import.meta.url)
    const tsx = pathToFileURL(require.resolve('tsx/esm/api')).href
    const entry = new URL('../src/server.ts', import.meta.url).href
    await Promise.all([
      cp(new URL('../../../../service/workbench.mjs', import.meta.url), wrapper),
      writeFile(join(runtime, 'dist/server.mjs'), `import { register } from ${JSON.stringify(tsx)}; register(); (await import(${JSON.stringify(entry)})).runWorker();`),
      writeFile(join(runtime, 'public/app.js'), ''), writeFile(join(runtime, 'public/app.css'), ''),
      writeFile(join(runtime, 'package.json'), '{"type":"module"}'), writeFile(join(vendor, binary + '.node'), 'runtime fingerprint fixture'),
    ])
    const { default: factory } = await import(pathToFileURL(wrapper).href) as {
      default: (runtime: { storage: { dataDir: string }; plugin: { version: string } }) => Workbench
    }
    const open = (name: string) => {
      const workbench = factory({ storage: { dataDir: join(directory, name) }, plugin: { version: 'fixture' } })
      workers.push(workbench)
      return workbench
    }
    const first = open('profile-one'), shared = open('profile-one')
    const [firstLaunch, sharedLaunch] = await Promise.all([first.actions['open-workbench'](), shared.actions['open-workbench']()])
    assert.equal(firstLaunch.url, sharedLaunch.url)
    const firstOrigin = new URL(firstLaunch.url).origin
    assert.notEqual(firstOrigin, incumbentOrigin)
    const registerAccount = (origin: string, name: string) => fetch(origin + '/api/accounts', { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({
        handle: name, displayName: name, expectedProfileId: name, profileUrl: 'https://creator.xiaohongshu.com/new/home', position: '创作', audience: '读者',
        noteTone: '自然', commentTone: '自然', contentColumns: [], bannedTopics: [], dailyLimit: 2,
      }),
    })
    assert.equal((await registerAccount(firstOrigin, 'first')).status, 201)

    const second = open('profile-two')
    const secondOrigin = new URL((await second.actions['open-workbench']()).url).origin
    assert.notEqual(secondOrigin, incumbentOrigin)
    assert.notEqual(secondOrigin, firstOrigin)
    assert.deepEqual((await second.actions['list-accounts']()).accounts, [])
    assert.equal((await registerAccount(secondOrigin, 'second')).status, 201)
    assert.deepEqual((await first.actions['list-accounts']()).accounts.map(account => account.handle), ['first'])
    assert.deepEqual((await second.actions['list-accounts']()).accounts.map(account => account.handle), ['second'])
    assert.equal(incumbentRequests, 0)

    first.dispose()
    assert.equal(new URL((await shared.actions['open-workbench']()).url).origin, firstOrigin)
    shared.dispose()
    await waitForShutdown(firstOrigin)
    assert.deepEqual((await second.actions['list-accounts']()).accounts.map(account => account.handle), ['second'])
    second.dispose()
    await waitForShutdown(secondOrigin)
    assert.equal(incumbentRequests, 0)
  } finally {
    for (const worker of workers) worker.dispose()
    await close(incumbent)
    for (const [name, value] of previous) if (value === undefined) delete process.env[name]; else process.env[name] = value
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
  }
})
