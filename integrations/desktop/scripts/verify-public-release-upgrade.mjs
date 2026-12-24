/** Exercise exact release assets on fresh, disposable hosted runners. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, createReadStream } from 'node:fs'
import { access, appendFile, cp, mkdir, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { pluginUpdateMetadata } from '../../tooling/plugin-update-metadata.mjs'
import { verifyInstalledDesktopSessions } from './smoke-installed-macos-session.mjs'
import { readFileSync } from 'node:fs'

const [target, from, suppliedRoot, suppliedEvidence] = process.argv.slice(2)
const version = '1.0.25'
const recovery = from === 'recovery'
const baselineVersion = recovery ? version : from
const feedVersion = recovery ? '1.0.26' : version
const commit = process.env.IPOLLO_QA_CANDIDATE_COMMIT
const repository = 'Devin-AXIS/iPolloWork'
const root = resolve(suppliedRoot)
const evidence = resolve(suppliedEvidence)
const windows = process.platform === 'win32'
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/TOKEN|KEY|SECRET|PASSWORD|^NODE_OPTIONS$|^ELECTRON_RUN_AS_NODE$/i.test(name)))
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.GITHUB_REPOSITORY, repository)
assert.equal(process.env.IPOLLO_QA_CANDIDATE_TAG, 'v' + version)
assert.equal(commit, 'c179a7784313714ae1d2fc1175f11ec3c973943a')
assert.equal(target, windows ? 'win-x64' : 'mac-' + process.arch)
assert.ok(windows || process.platform === 'darwin')
assert.ok(['1.0.10', '1.0.23', 'account', 'mcp', 'recovery', 'read-only'].includes(from))
assert.ok(root.startsWith(resolve(process.env.RUNNER_TEMP ?? tmpdir()) + (windows ? '\\' : '/')))
await mkdir(root, { recursive: true })
await mkdir(evidence, { recursive: true })
function record(stage, details = {}) {
  const line = JSON.stringify({ stage, target, from, ...details })
  appendFileSync(join(evidence, 'stages.jsonl'), line + '\n')
  console.log(line)
}
function run(file, args, options = {}) {
  return execFileSync(file, args, { encoding: 'utf8', timeout: 12 * 60_000, ...options })?.trim() ?? ''
}
async function digest(file, algorithm, encoding) {
  const hash = createHash(algorithm)
  for await (const data of createReadStream(file)) hash.update(data)
  return hash.digest(encoding)
}
async function download(releaseVersion, name) {
  const tag = 'v' + releaseVersion
  const meta = JSON.parse(run('gh', ['release', 'view', tag, '--repo', repository, '--json', 'targetCommitish,assets']))
  if (releaseVersion === version) assert.equal(meta.targetCommitish, commit)
  const asset = meta.assets.find(item => item.name === name)
  assert.match(asset?.digest ?? '', /^sha256:[0-9a-f]{64}$/)
  const folder = join(root, releaseVersion)
  await mkdir(folder, { recursive: true })
  run('gh', ['release', 'download', tag, '--repo', repository, '--pattern', name, '--dir', folder], { stdio: ['ignore', 'pipe', 'inherit'] })
  const file = join(folder, name)
  const sha256 = await digest(file, 'sha256', 'hex')
  assert.equal('sha256:' + sha256, asset.digest)
  assert.equal((await stat(file)).size, asset.size)
  record('verified-release-asset', { releaseVersion, filename: name, sha256, size: asset.size })
  return { file, name, sha256, size: asset.size }
}
const installer = v => windows ? `ipollowork-win-x64-${v}-unsigned.exe` : `ipollowork-${target}-${v}.dmg`
const executable = windows
  ? join(process.env.LOCALAPPDATA, 'Programs', 'iPollo', 'iPollo.exe')
  : join(homedir(), 'Applications', 'iPollo.app', 'Contents', 'MacOS', 'iPollo')
const bundle = windows ? undefined : resolve(dirname(executable), '..', '..')
env.IPOLLO_QUALIFICATION_EXECUTABLE = executable

async function install(asset) {
  if (windows) {
    run(asset.file, ['/S'], { windowsHide: true })
    return
  }
  const mount = join(root, 'mount')
  await mkdir(mount, { recursive: true })
  await mkdir(dirname(bundle), { recursive: true })
  run('/usr/bin/hdiutil', ['attach', asset.file, '-readonly', '-nobrowse', '-mountpoint', mount, '-quiet'])
  try { run('/usr/bin/ditto', [join(mount, 'iPollo.app'), bundle]) }
  finally { run('/usr/bin/hdiutil', ['detach', mount, '-quiet']) }
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
}
if (from === 'mcp') {
  await install(await download(version, installer(version)))
  const resources = windows ? join(dirname(executable), 'resources') : join(bundle, 'Contents', 'Resources')
  const result = run(executable, ['--expose-internals', fileURLToPath(new URL('./verify-packaged-mcp.mjs', import.meta.url)),
    join(resources, 'app.asar', 'dsh', 'package.json')], {
    windowsHide: true, env: { ...env, DSH_HOME: root, ELECTRON_RUN_AS_NODE: '1' }, timeout: 75_000,
  })
  const outcome = JSON.parse(result.split('\n').at(-1))
  assert.equal(outcome.tool, 'mcp__context7qa__resolve-library-id')
  assert.equal(outcome.passed, true)
  record('external-mcp-tool-passed', outcome)
  process.exit(0)
}
if (from === 'account') {
  await install(await download(version, installer(version)))
  if (windows) {
    for (const pid of installedPids()) { try { process.kill(pid) } catch {} }
    await waitFor(() => installedPids().length === 0, 'Initial installer process did not exit')
    const home = join(root, 'account-profile')
    const processToInitialize = spawn(executable, [], { env: { ...env, DSH_HOME: home }, windowsHide: true, stdio: 'ignore' })
    try {
      await waitFor(() => stat(join(home, 'profiles', 'desktop', 'package.json')),
        'The installed application did not initialize a private Windows account profile', 120_000)
    } finally {
      processToInitialize.kill()
      for (const pid of installedPids()) { try { process.kill(pid) } catch {} }
    }
    await waitFor(() => installedPids().length === 0, 'The profile bootstrap did not exit')
    await verifyInstalledDesktopSessions(executable, evidence, home)
  } else run(process.execPath, [fileURLToPath(new URL('./smoke-installed-macos.mjs', import.meta.url)), bundle, evidence],
    { env, stdio: 'inherit' })
  record('real-account-smoke-passed')
  process.exit(0)
}

async function waitFor(action, name, timeout = 60_000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try { const value = await action(); if (value) return value }
    catch (error) { last = error }
    await delay(450)
  }
  throw new Error(name, { cause: last })
}
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
async function freePort() {
  const server = createServer()
  const port = await listen(server)
  await new Promise(resolve => server.close(resolve))
  return port
}
async function targetFor(port, filter) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })
  return (await response.json()).find(filter)
}
async function evaluate(port, filter, expression) {
  const target = await targetFor(port, filter)
  if (!target) return undefined
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    const message = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Inspector evaluation timed out')), 6500)
      socket.addEventListener('message', event => {
        const value = JSON.parse(event.data)
        if (value.id !== 1) return
        clearTimeout(timer)
        if (value.error || value.result?.exceptionDetails) {
          reject(new Error(value.error?.message ?? value.result.result?.description ?? 'Evaluation failed'))
          return
        }
        resolve(value.result.result?.value)
      })
    })
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    return await message
  } finally { socket.close() }
}
const journal = join(evidence, 'update-journal')
env.DSH_DESKTOP_UPDATE_JOURNAL_DIR = journal
function installedPids(entry = executable) {
  if (windows) {
    const command = '(Get-Process iPollo -ErrorAction SilentlyContinue | Where-Object Path -EQ $env:IPOLLO_QUALIFICATION_EXECUTABLE).Id'
    return run('pwsh', ['-NoProfile', '-Command', command], { env, timeout: 10_000 }).split(/\s+/).filter(Boolean).map(Number)
  }
  const pattern = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const application = new RegExp(`^\\s*(\\d+)\\s+${pattern}(?:\\s|$)`)
  // macOS can run the Host with the same executable in Node mode. Leave it running
  // for the application's quit inspection and let the application shut it down.
  return run('/bin/ps', ['-axo', 'pid=,command='], { timeout: 10_000 }).split('\n')
    .filter(line => !/\s--expose-internals(?:\s|$)/.test(line))
    .map(line => application.exec(line))
    .filter(Boolean)
    .map(match => Number(match[1]))
}
function versionOnDisk() {
  if (!windows) return run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(bundle, 'Contents', 'Info.plist')])
  return run('pwsh', ['-NoProfile', '-Command', '(Get-Item -LiteralPath $env:IPOLLO_QUALIFICATION_EXECUTABLE).VersionInfo.ProductVersion'], { env, timeout: 10_000 })
}
const appPage = page => page.url === 'dsh-app://app/'
const welcomePage = page => /\/renderer\/welcome\.html/.test(page.url)
const updatePage = page => /\/update-dialog\.html/.test(page.url)
function clickMatchingAction(pattern, index = 0) {
  return `(async () => {
    const view = await window.dshUpdateDialog?.status()
    const label = view?.buttons?.[${index}]
    const button = [...document.querySelectorAll('#actions button:not([disabled])')].find(item => item.innerText === label)
    if (!label || !${pattern}.test(label) || view.busyButton !== undefined
      || !button || button.getClientRects().length === 0 || button.innerText !== label) return undefined
    await window.dshUpdateDialog.respond(view.revision, ${index})
    return label
  })()`
}
async function journalIncludes(pid, event) {
  const filenames = await readdir(journal)
  for (const name of filenames) {
    const content = await readFile(join(journal, name), 'utf8')
    if (content.split('\n').some(line => line.includes(`"pid":${pid},`) && line.includes(`"event":"${event}"`))) return true
  }
  return false
}
let old
async function launch(stage, entry = executable) {
  const main = await freePort()
  const renderer = await freePort()
  old = spawn(entry, [`--inspect=127.0.0.1:${main}`, `--remote-debugging-port=${renderer}`, '--lang=en-US'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] })
  old.on('error', error => record('spawn-error', { code: error.code }))
  old.on('exit', (code, signal) => record('process-exit', { stageName: stage, code, signal }))
  for (const stream of [old.stdout, old.stderr]) stream.on('data', data => {
    appendFileSync(join(evidence, stage + '.log'), String(data).replace(/([?&]token=)[^\s"'&]+/g, '$1[redacted]'))
  })
  const shell = code => evaluate(main, () => true, code)
  const page = (filter, code) => evaluate(renderer, filter, code)
  await waitFor(() => shell('process.pid'), 'The packaged application did not expose its isolated main inspector')
  let opened = false
  await waitFor(async () => {
    const skip = await page(welcomePage, '!!window.dshWelcome?.skip')
    if (skip && !opened) {
      opened = true
      await page(welcomePage, 'void window.dshWelcome.skip()')
    }
    return await page(appPage, '!!window.dshDesktop?.updates && document.readyState === "complete"') && !await targetFor(renderer, welcomePage)
  }, 'The installed application did not open the workspace', 150_000)
  return { shell, page }
}
async function workspaceRpc(page, method, request) {
  const input = { type: 'client-request', rpcId: randomUUID(), method, payload: { args: { request } } }
  const result = await page(appPage, `(async () => {
    const response = await fetch(${JSON.stringify('/api/' + method)}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: ${JSON.stringify(JSON.stringify(input))},
    })
    if (!response.ok) return { status: response.status }
    const body = await response.json()
    if (body.result && !body.result.ok) return { code: body.result.error?.code }
    return { value: body.result ? body.result.value : body }
  })()`)
  assert.ok(result && 'value' in result, `Installed ${method} failed (${result?.status ?? result?.code ?? 'unavailable'})`)
  return result.value
}
if (from === 'read-only') {
  assert.equal(process.platform, 'darwin')
  const destination = '/Applications/iPollo.app'
  const relaunched = join(destination, 'Contents', 'MacOS', 'iPollo')
  await assert.rejects(access(destination), { code: 'ENOENT' })
  const diskImage = await download(version, installer(version))
  const mount = join(root, 'read-only-volume')
  const mountedBundle = join(mount, 'iPollo.app')
  const mountedExecutable = join(mountedBundle, 'Contents', 'MacOS', 'iPollo')
  async function attach() {
    await mkdir(mount, { recursive: true })
    run('/usr/bin/hdiutil', ['attach', diskImage.file, '-readonly', '-nobrowse', '-mountpoint', mount, '-quiet'])
  }
  try {
    await attach()
    const executableHash = await digest(mountedExecutable, 'sha256', 'hex')
    const first = await launch('read-only-dmg', mountedExecutable)
    await waitFor(() => journalIncludes(old.pid, 'workspace-ready'), 'The read-only application did not finish startup')
    await first.page(appPage, 'void window.dshDesktop.updates.open()')
    const moved = await waitFor(() => first.page(updatePage, `(async () => {
      const view = await window.dshUpdateDialog?.status()
      const button = document.querySelector('#actions button:not([disabled])')
      if (!/Move and Reopen|移动并重新打开/i.test(view?.buttons?.[0] ?? '') || !button?.getClientRects().length) return false
      void window.dshUpdateDialog.respond(view.revision, 0)
      return true
    })()`), 'The mounted candidate did not offer to move and reopen', 60_000)
    assert.equal(moved, true)
    await waitFor(() => installedPids(mountedExecutable).length === 0 && installedPids(relaunched).length > 0,
      'The macOS move did not relaunch the candidate from Applications', 180_000)
    assert.equal(await digest(relaunched, 'sha256', 'hex'), executableHash)
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', destination])
    record('read-only-candidate-moved-and-reopened', { version, commit, dmgSha256: diskImage.sha256 })
    for (const pid of installedPids(relaunched)) process.kill(pid)
    await waitFor(() => installedPids(relaunched).length === 0, 'The relocated candidate did not stop')

    if (!await access(mountedExecutable).then(() => true, () => false)) await attach()
    const second = await launch('read-only-existing-installation', mountedExecutable)
    await waitFor(() => journalIncludes(old.pid, 'workspace-ready'), 'The mounted candidate did not reopen')
    await second.page(appPage, 'void window.dshDesktop.updates.open()')
    await waitFor(() => second.page(updatePage, `(async () => {
      const view = await window.dshUpdateDialog?.status()
      return /Open Applications|打开「应用程序」/i.test(view?.buttons?.[0] ?? '')
    })()`), 'The existing installation did not route recovery to Finder', 60_000)
    assert.equal(await digest(relaunched, 'sha256', 'hex'), executableHash)
    record('read-only-candidate-preserved-existing-installation')
  } finally {
    for (const entry of [mountedExecutable, relaunched]) {
      for (const pid of installedPids(entry)) { try { process.kill(pid) } catch {} }
    }
    await waitFor(() => installedPids(mountedExecutable).length === 0, 'The mounted candidate did not stop')
    if (await access(mountedExecutable).then(() => true, () => false)) {
      run('/usr/bin/hdiutil', ['detach', mount, '-quiet'])
    }
  }
  process.exit(0)
}
const replacement = await download(version, windows ? installer(version) : `iPollo-${version}-${target}.zip`)
const predecessor = recovery && windows ? replacement : await download(baselineVersion, installer(baselineVersion))
const source = fileURLToPath(new URL('../../..', import.meta.url))
const compatibility = pluginUpdateMetadata(path => JSON.parse(readFileSync(join(source, path), 'utf8')))
const sha512 = await digest(replacement.file, 'sha512', 'base64')
const release = { version: feedVersion, files: [{ url: replacement.name, sha512, size: replacement.size }],
  path: replacement.name, sha512, ipolloPluginCompatibility: compatibility }
const feedName = windows ? 'stable.yml' : 'stable-mac.yml'
let downloads = 0
let disconnectedDownloads = 0
let disconnect = recovery
const feed = createServer((request, reply) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname
  if (path === '/' + feedName) {
    reply.setHeader('Content-Type', 'text/yaml')
    reply.end(JSON.stringify(release))
  } else if (path === '/' + replacement.name) {
    reply.setHeader('Content-Type', 'application/octet-stream')
    reply.setHeader('Content-Length', replacement.size)
    if (request.method === 'HEAD') { reply.end(); return }
    downloads++
    if (disconnect) {
      disconnectedDownloads++
      reply.write(Buffer.alloc(16384), () => reply.destroy())
      return
    }
    createReadStream(replacement.file).pipe(reply)
  } else reply.writeHead(404).end()
})
const origin = `http://127.0.0.1:${await listen(feed)}/`
try {
  await install(predecessor)
  // The NSIS bootstrap may open the first window by itself. On this disposable runner close those
  // exact processes before taking control of the baseline launch.
  for (const pid of installedPids()) { try { process.kill(pid) } catch {} }
  await waitFor(() => installedPids().length === 0, 'Initial installer process did not exit')
  assert.ok(versionOnDisk().startsWith(baselineVersion))
  const first = await launch('baseline-profile')
  const home = await first.shell('process.env.DSH_HOME')
  assert.ok(typeof home === 'string' && home.length > 0)
  await waitFor(() => journalIncludes(old.pid, 'workspace-ready'), 'Initial installed profile did not finish starting')
  const previousProject = join(root, 'previous-project')
  const projectFile = join(previousProject, 'before-update.txt')
  await mkdir(previousProject)
  await writeFile(projectFile, 'Saved before the 1.0.25 upgrade\n')
  const { workspace } = await workspaceRpc(first.page, 'workspace/create', { path: previousProject })
  const { sessionId } = await workspaceRpc(first.page, 'session/create', { workspaceId: workspace.workspaceId })
  assert.ok(sessionId)
  const sessionAddress = { address: { kind: 'session', sessionId } }
  assert.ok(Array.isArray((await workspaceRpc(first.page, recovery ? 'session/events' : 'session/page', sessionAddress)).records))
  record('existing-project-and-session-created', { workspaceId: workspace.workspaceId, sessionId })
  await first.shell(`setTimeout(() => process.getBuiltinModule('module').createRequire(process.execPath)('electron').app.exit(0), 150); undefined`)
  await waitFor(() => old.exitCode !== null || old.signalCode !== null, 'Could not close the initial application')

  const profile = join(home, 'profiles', 'desktop')
  const packageFile = join(profile, 'package.json')
  const settingsPath = join(profile, 'cordis.patch.yml')
  const plugin = '@ipollowork-qa/workbench'
  const project = join(root, 'workbench')
  const marker = join(evidence, 'workbench-loads.jsonl')
  await mkdir(project, { recursive: true })
  await writeFile(join(project, 'project.json'), '{"title":"Existing QA workbench project"}')
  await writeFile(join(project, 'package.json'), JSON.stringify({
    name: plugin, version: '1.0.0', type: 'module', exports: { '.': './host.mjs', './package.json': './package.json' },
    engines: { dsh: '>=0.2.2-rc.3 <0.3.0 || 0.4.0-alpha.1' }, dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  await writeFile(join(project, 'cordis.patch.yml'), '- insert:\n    - id: ipollo-qa-workbench\n      name: "@ipollowork-qa/workbench"\n')
  await writeFile(join(project, 'host.mjs'), `import { readFileSync, appendFileSync } from 'node:fs'
export const inject = ['connection', 'tools']
export function apply(ctx) {
  const data = JSON.parse(readFileSync(new URL('./project.json', import.meta.url), 'utf8'))
  appendFileSync(${JSON.stringify(marker)}, JSON.stringify({ pid: process.pid, appVersion: process.env.IPOLLOWORK_DESKTOP_VERSION, title: data.title }) + '\\n')
  if (process.env.IPOLLOWORK_DESKTOP_VERSION !== ${JSON.stringify(version)}) return
  const name = 'ipollo_release_qa_read_workbench'
  ctx.effect(() => ctx.tools.register({
    name,
    description: 'Read the synthetic release qualification workbench project.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => data.title,
  }))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/ipollo-release-qa-workbench', methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      if (new URL(request.url).searchParams.get('action') === 'tool') {
        const definition = ctx.tools.get(name)
        if (!definition) return new Response('', { status: 503 })
        return Response.json(await definition.execute({}, { signal: request.signal }))
      }
      return new Response('<main><h1>Release workbench</h1><p>Existing QA workbench project</p></main>',
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    },
  }))
}
`)
  await mkdir(join(profile, 'node_modules', '@ipollowork-qa'), { recursive: true })
  await symlink(project, join(profile, 'node_modules', plugin), windows ? 'junction' : 'dir')
  const manifest = JSON.parse(await readFile(packageFile, 'utf8'))
  const link = 'link:' + project.replaceAll('\\', '/')
  manifest.dependencies[plugin] = link
  manifest.dsh.profile.bundles.push(plugin)
  const disabled = '@ipollowork-qa/disabled-workbench'
  const disabledProject = join(root, 'disabled-workbench')
  const disabledMarker = join(evidence, 'disabled-workbench-loaded')
  await mkdir(disabledProject)
  await writeFile(join(disabledProject, 'package.json'), JSON.stringify({
    name: disabled, version: '1.0.0', type: 'module', exports: { '.': './host.mjs', './package.json': './package.json' },
    engines: { dsh: '>=0.2.2-rc.3 <0.3.0 || 0.4.0-alpha.1' }, dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  await writeFile(join(disabledProject, 'cordis.patch.yml'), '- insert:\n    - id: ipollo-qa-disabled-workbench\n      name: "@ipollowork-qa/disabled-workbench"\n')
  await writeFile(join(disabledProject, 'host.mjs'), `import { writeFileSync } from 'node:fs'
export function apply() { writeFileSync(${JSON.stringify(disabledMarker)}, 'true') }
`)
  await symlink(disabledProject, join(profile, 'node_modules', disabled), windows ? 'junction' : 'dir')
  const disabledLink = 'link:' + disabledProject.replaceAll('\\', '/')
  manifest.dependencies[disabled] = disabledLink
  const retired = from === '1.0.10' ? '@ipollo/dsh-plugin-workshop' : undefined
  if (retired) {
    const fixture = join(root, 'retired-fixture')
    const packageRoot = join(fixture, 'package')
    const cache = join(home, 'cache', 'ipollowork-market')
    const cached = join(cache, 'old-workshop.tgz')
    await mkdir(packageRoot, { recursive: true })
    await mkdir(cache, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
      name: retired, version: '0.1.0', type: 'module', exports: { '.': './host.mjs', './package.json': './package.json' },
      engines: { dsh: '0.2.2-rc.3' }, dsh: { bundle: { patch: 'cordis.patch.yml' } },
    }))
    await writeFile(join(packageRoot, 'cordis.patch.yml'), '- insert:\n    - id: ipollo-qa-retired\n      name: "@ipollo/dsh-plugin-workshop"\n')
    await writeFile(join(packageRoot, 'host.mjs'), 'export function apply() {}\n')
    run('tar', ['-czf', cached, '-C', fixture, 'package'])
    const fingerprint = await digest(cached, 'sha256', 'hex')
    await rename(cached, join(cache, fingerprint + '.tgz'))
    await cp(packageRoot, join(profile, 'node_modules', retired), { recursive: true })
    manifest.dependencies[retired] = `file:../../cache/ipollowork-market/${fingerprint}.tgz`
    manifest.dsh.profile.bundles.push(retired)
  }
  await writeFile(packageFile, JSON.stringify(manifest, null, 2))
  await appendFile(settingsPath, '\n# iPolloWork upgrade evidence marker\n')
  const settings = await readFile(settingsPath, 'utf8')
  const loads = async () => (await readFile(marker, 'utf8')).trim().split('\n').map(line => JSON.parse(line))

  if (windows) {
    // The installed Windows tray owns its update menu. Point only the disposable installation's
    // provider configuration at the local fixture before startup, then use the workspace action.
    const config = join(dirname(executable), 'resources', 'app-update.yml')
    const original = await readFile(config, 'utf8')
    const changed = original.replace(/^url:.*$/m, 'url: ' + origin)
    assert.notEqual(changed, original, 'The installed updater has no configurable provider URL')
    await writeFile(config, changed)
  }
  const previous = await launch('baseline-update')
  const oldLoads = await waitFor(loads, 'The linked workbench did not load before the update')
  const previousPid = old.pid
  await waitFor(() => journalIncludes(previousPid, 'workspace-ready'), 'The baseline host did not finish starting')
  const showWindowsWorkspace = `(() => {
    const e = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json')('electron')
    const window = e.BrowserWindow.getAllWindows().find(item => item.webContents.getURL() === 'dsh-app://app/')
    if (!window) return undefined
    const wasVisible = window.isVisible()
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    return { wasVisible, visible: window.isVisible(), focused: window.isFocused() }
  })()`
  const configured = await previous.shell(`(() => {
    const load = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json')
    const electron = load('electron')
    if (electron.app.getVersion() !== ${JSON.stringify(baselineVersion)}) return false
    const window = electron.BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'dsh-app://app/')
    if (!window) return false
    for (const name of ['before-quit', 'will-quit', 'quit', 'window-all-closed']) {
      electron.app.on(name, () => console.info('[acceptance] application', name))
    }
    for (const name of ['close', 'closed']) window.on(name, () => console.info('[acceptance] workspace', name))
    window.webContents.on('will-prevent-unload', () => console.info('[acceptance] renderer vetoed window unload'))
    window.show()
    window.focus()
    if (${windows}) return true
    electron.autoUpdater.on('before-quit-for-update', () => console.info('[acceptance] native updater requested quit'))
    const items = menu => (menu?.items ?? []).flatMap(item => [item, ...items(item.submenu)])
    const check = items(electron.Menu.getApplicationMenu()).find(item => /Check for Updates|检查更新/.test(item.label))
    if (!check) return false
    const updater = load('electron-updater').autoUpdater
    updater.setFeedURL({ provider: 'generic', url: ${JSON.stringify(origin)}, channel: 'stable' })
    updater.disableDifferentialDownload = true
    check.click({}, window, {})
    return true
    })()`)
  assert.equal(configured, true, 'Could not show the application workspace and run its update check')
  if (windows) {
    record('windows-workspace-before-download', await previous.shell(showWindowsWorkspace))
    await waitFor(async () => {
      const status = await previous.page(appPage, 'window.dshDesktop.updates.status()')
      return status?.phase === 'available' && status.version === feedVersion
    }, 'The Windows application did not detect the candidate through its stable provider configuration')
    await previous.page(appPage, 'void window.dshDesktop.updates.open()')
  }
  await waitFor(async () => {
    if (await previous.page(updatePage, clickMatchingAction(/^(?:Download|下载)/i))) return true
    const status = await previous.page(appPage, 'window.dshDesktop.updates.status()')
    return downloads > 0 && status?.version === feedVersion && ['downloading', 'verifying', 'ready', 'installing', ...(recovery ? ['error'] : [])].includes(status.phase)
  }, 'The installed application did not start downloading the candidate', 90_000)
  if (recovery) {
    await waitFor(async () => {
      const status = await previous.page(appPage, 'window.dshDesktop.updates.status()')
      return disconnectedDownloads > 0 && status?.phase === 'error'
    }, 'The installed candidate did not show the interrupted download', 120_000)
    assert.ok(installedPids().includes(previousPid))
    assert.ok(versionOnDisk().startsWith(baselineVersion))
    assert.equal((await loads()).at(-1).title, 'Existing QA workbench project')
    assert.equal(await readFile(settingsPath, 'utf8'), settings)
    const acknowledgeError = async () => {
      await waitFor(() => previous.page(updatePage, clickMatchingAction(/^(?:OK|Close|确定|关闭)$/i)),
        'The installed candidate did not show a dismissible update error', 45_000)
      await delay(400)
    }
    const reopenUpdate = async () => previous.page(appPage, 'void window.dshDesktop.updates.open()')
    await acknowledgeError()
    disconnect = false
    await previous.shell(`(() => {
      const fs = process.getBuiltinModule('node:fs')
      const path = process.getBuiltinModule('node:path')
      const create = fs.createWriteStream
      globalThis.ipolloQaRestoreStream = () => { fs.createWriteStream = create }
      globalThis.ipolloQaWrittenBytes = 0
      fs.createWriteStream = (file, options) => {
        if (typeof file !== 'string' || !path.basename(file).endsWith(${JSON.stringify(replacement.name)})) return create(file, options)
        return create(file, { ...options, fs: { open: fs.open, close: fs.close,
          write(fd, buffer, offset, length, position, callback) {
            fs.write(fd, buffer, offset, Math.min(length, 1024), position, (error, bytes) => {
              globalThis.ipolloQaWrittenBytes += bytes || 0
              callback(error || Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }), bytes)
            })
          },
        } })
      }
    })()`)
    await reopenUpdate()
    await waitFor(async () => {
      const status = await previous.page(appPage, 'window.dshDesktop.updates.status()')
      return status?.failure === 'download-space' && await previous.shell('globalThis.ipolloQaWrittenBytes > 0')
    }, 'The installed candidate did not report insufficient space after a partial write', 150_000)
    assert.ok(installedPids().includes(previousPid))
    await previous.shell('globalThis.ipolloQaRestoreStream()')
    await acknowledgeError()
    await reopenUpdate()
    await waitFor(() => previous.page(updatePage, clickMatchingAction(/^(?:Update later|稍后更新)$/i, 1)),
      'The retry did not verify the payload and offer to defer installation', 160_000)
    await delay(400)
    assert.ok(downloads > disconnectedDownloads)
    assert.ok(installedPids().includes(previousPid))
    assert.ok(versionOnDisk().startsWith(baselineVersion))
    const count = downloads
    await previous.shell(`(() => {
      const load = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json')
      load('electron-updater').autoUpdater.quitAndInstall = () => { throw new Error('QA installer process could not start') }
    })()`)
    await reopenUpdate()
    await waitFor(() => previous.page(updatePage, clickMatchingAction(/Install and Restart|安装并重启/i)),
      'The verified payload could not be reopened without downloading again', 45_000)
    assert.equal(downloads, count)
    await waitFor(async () => (await previous.page(appPage, 'window.dshDesktop.updates.status()'))?.failure === 'install',
      'The installed candidate did not report the installer launch failure', 120_000)
    await acknowledgeError()
    await waitFor(async () => (await loads()).length > oldLoads.length &&
      await previous.page(appPage, 'document.body.hasAttribute("data-ipw-suite")'),
    'The previous application workspace did not restart after the failed handoff', 120_000)
    assert.ok(installedPids().includes(previousPid))
    assert.ok(versionOnDisk().startsWith(baselineVersion))
    assert.equal(await readFile(settingsPath, 'utf8'), settings)
    record('installed-download-recovered-with-previous-workspace-and-reused-cache', { installerSha256: replacement.sha256,
      interruptedRequests: disconnectedDownloads, writtenBytesBeforeDiskError: await previous.shell('globalThis.ipolloQaWrittenBytes'),
      installerStartupFailure: 'recovered', installedVersion: baselineVersion })
    process.exitCode = 0
  } else {
    let installationPromptRequested = false
    const confirmation = await waitFor(async () => {
      const label = await previous.page(updatePage, clickMatchingAction(/Install and Restart|安装并重启/))
      if (label) return label
      const status = await previous.page(appPage, 'window.dshDesktop.updates.status()')
      if (status?.phase === 'ready' && status.version === version && !installationPromptRequested) {
        installationPromptRequested = true
        if (windows) record('windows-workspace-after-download', await previous.shell(showWindowsWorkspace))
        await previous.page(appPage, `(() => {
          window.dshDesktop.updates.open().catch(error => { window.acceptanceUpdateError = error.message })
        })()`)
      }
    }, 'The installed application did not display the installation confirmation', 105_000)
    assert.ok(downloads > 0)
    record('candidate-offered-and-verified', { previousPid, targetSha256: replacement.sha256, confirmation })
    await waitFor(() => journalIncludes(previousPid, 'install-confirmed'),
      'The application did not accept the installation confirmation or finish preparing for restart', 70_000)
    record('application-handoff-confirmed', { previousPid })
    await waitFor(async () => {
      const pids = installedPids()
      return !pids.includes(previousPid) && pids.length > 0 && versionOnDisk().startsWith(version)
    }, 'The real installer did not replace and restart the application', 200_000)
    const after = await waitFor(async () => {
      const current = await loads()
      return current.slice(oldLoads.length).find(record => record.appVersion === version)
    }, 'Updater-driven restart did not load the existing workbench', 140_000)
    assert.notEqual(after.pid, oldLoads.at(-1).pid)
    assert.equal(after.title, 'Existing QA workbench project')
    record('exact-update-restarted-and-retained-workbench', { version, commit, previousPid,
      newPids: installedPids(), installerSha256: replacement.sha256 })
    const retained = JSON.parse(await readFile(packageFile, 'utf8'))
    assert.equal(retained.dependencies[plugin], link)
    assert.ok(retained.dsh.profile.bundles.includes(plugin))
    assert.equal(retained.dependencies[disabled], disabledLink)
    assert.equal(retained.dsh.profile.bundles.includes(disabled), false)
    await assert.rejects(access(disabledMarker), { code: 'ENOENT' })
    record('disabled-workbench-retained')
    assert.equal(await readFile(settingsPath, 'utf8'), settings)
    if (retired) {
      const expected = compatibility.plugins.find(item => item.name === retired)
      assert.ok(expected, 'The candidate feed has no migration archive for the retired plugin')
      assert.ok(retained.dsh.profile.bundles.includes(retired), 'The existing plugin activation was changed')
      const installedFile = join(profile, 'node_modules', retired, 'package.json')
      const planFile = join(profile, 'ipollowork-plugin-update.json')
      let installed = JSON.parse(await readFile(installedFile, 'utf8'))
      let migrated = retained
      if (!windows && installed.version !== expected.version) {
        const pending = await readFile(planFile, 'utf8').then(JSON.parse, () => undefined)
        record('managed-plugin-migration-pending-after-automatic-restart', { plugin: retired,
          installed: installed.version, expected: expected.version, planIncludesArchive: pending?.plugins?.some(entry => entry.name === retired) ?? false,
          sourceIsManaged: retained.dependencies[retired]?.startsWith('file:') ?? false })
        for (const pid of installedPids()) process.kill(pid)
        await waitFor(() => installedPids().length === 0, 'The automatically restarted candidate did not exit')
        await launch('candidate-managed-plugin-retry')
        await waitFor(() => journalIncludes(old.pid, 'workspace-ready'), 'The installed candidate did not restart its workspace for plugin retry')
        installed = JSON.parse(await readFile(installedFile, 'utf8'))
        migrated = JSON.parse(await readFile(packageFile, 'utf8'))
        assert.equal((await loads()).at(-1).title, 'Existing QA workbench project')
      }
      assert.equal(installed.version, expected.version, 'The installed legacy plugin was not migrated')
      assert.ok(migrated.dsh.profile.bundles.includes(retired))
      assert.ok(migrated.dependencies[retired]?.endsWith(`${expected.sha256}.tgz`))
      record('retired-market-plugin-migrated', { plugin: retired, version: installed.version })

      const plan = { version, runtime: compatibility.runtime, plugins: [{
        ...expected, fromVersion: installed.version, fromSource: migrated.dependencies[retired],
      }] }
      async function restart(stage) {
        for (const pid of installedPids()) process.kill(pid)
        await waitFor(() => installedPids().length === 0, 'The previous candidate process did not exit')
        const app = await launch(stage)
        await waitFor(() => journalIncludes(old.pid, 'workspace-ready'), 'The candidate did not open the workspace during archive recovery')
        return app
      }
      await writeFile(planFile, JSON.stringify({ ...plan, plugins: [{ ...plan.plugins[0], sha256: '0'.repeat(64) }] }))
      await restart('candidate-invalid-archive')
      assert.equal(JSON.parse(await readFile(planFile, 'utf8')).plugins[0].sha256, '0'.repeat(64))
      assert.equal((await loads()).at(-1).title, 'Existing QA workbench project')
      await writeFile(planFile, JSON.stringify(plan))
      const app = await restart('candidate-archive-repaired')
      await assert.rejects(access(planFile), { code: 'ENOENT' })
      await assert.rejects(access(disabledMarker), { code: 'ENOENT' })
      record('workspace-opened-after-invalid-archive-and-retried')
      const workbench = await app.page(appPage, `(async () => {
        const path = '/api/ipollo-release-qa-workbench'
        const response = await fetch(path, { signal: AbortSignal.timeout(8000) })
        if (!response.ok) return false
        const source = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector('main')
        if (!source?.querySelector('h1')) return false
        const surface = document.createElement('dialog')
        surface.append(document.importNode(source, true))
        document.body.append(surface)
        surface.showModal()
        try {
          const visible = surface.open && surface.getClientRects().length > 0
          const tool = await fetch(path + '?action=tool', { signal: AbortSignal.timeout(8000) })
          return visible && surface.querySelector('h1').textContent === 'Release workbench'
            && tool.ok && await tool.json() === 'Existing QA workbench project'
        } finally { surface.remove() }
      })()`)
      assert.equal(workbench, true, 'The installed candidate could not open the retained workbench and call its tool')
      record('retained-workbench-ui-and-tool-verified')
    }
    for (const pid of installedPids()) process.kill(pid)
    await waitFor(() => installedPids().length === 0, 'The updated application did not stop before data verification')
    const reopened = await launch('candidate-previous-session')
    await waitFor(() => journalIncludes(old.pid, 'workspace-ready'), 'The updated Host did not finish starting before opening the saved session', 120_000)
    assert.ok(Array.isArray((await workspaceRpc(reopened.page, 'session/events', sessionAddress)).records))
    assert.equal(await readFile(projectFile, 'utf8'), 'Saved before the 1.0.25 upgrade\n')
    record('previous-project-and-session-reopened', { sessionId })
    if (!windows) run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
  }
} catch (error) {
  try {
    record('failure-state', { pids: installedPids(), diskVersion: versionOnDisk(), downloads })
    if (!windows) {
      const bundleId = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(bundle, 'Contents', 'Info.plist')])
      const shipIt = join(homedir(), 'Library', 'Caches', bundleId + '.ShipIt')
      for (const name of ['ShipIt_stdout.log', 'ShipIt_stderr.log']) {
        const log = await readFile(join(shipIt, name), 'utf8').catch(() => undefined)
        if (log !== undefined) await writeFile(join(evidence, name), log.replace(/([?&]token=)[^\s"'&]+/g, '$1[redacted]'))
      }
    }
  } catch (diagnosticError) { console.warn('Upgrade failure diagnostics were incomplete:', diagnosticError.message) }
  throw error
} finally {
  feed.closeAllConnections()
  feed.close()
  for (const pid of installedPids()) { try { process.kill(pid) } catch {} }
}
