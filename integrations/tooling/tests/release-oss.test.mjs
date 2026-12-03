import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { activateMirrors, pointerKey, sites, stageMirrors, websiteManifest } from '../release-oss.mjs'

const payload = Buffer.from('verified release payload')
const asset = name => ({ name, size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') })
const manifest = {
  tag: 'v1.2.3', sourceCommit: 'a'.repeat(40),
  assets: ['ipollowork-win-x64-1.2.3.exe', 'ipollowork-mac-arm64-1.2.3.dmg', 'ipollowork-mac-x64-1.2.3.dmg', 'ipollowork-linux-x86_64-1.2.3.AppImage', 'stable.yml', 'desktop-upgrade-qualification.json'].map(asset),
}

function stores() {
  return sites.map(site => ({
    site, uploads: [], previous: { body: Buffer.from('{"version":"1.2.2"}'), etag: 'before' }, restored: false,
    async upload(...args) { this.uploads.push(args) },
    async readPointer() { return this.previous },
    async writePointer(body, etag) {
      assert.equal(etag, 'before')
      this.body = body
      return { etag: 'after' }
    },
    async restorePointer(previous, etag) {
      assert.equal(previous, this.previous)
      assert.equal(etag, 'after')
      this.restored = true
    },
  }))
}

test('both regions receive every asset and content changes select fresh immutable paths', async () => {
  const targets = stores()
  const pointer = await stageMirrors(manifest, '/assets', targets, async (site, key) => {
    assert.ok(sites.includes(site))
    assert.match(key, /^downloads\/v1\.2\.3\/[a-f0-9]{16}\//)
    return new Response(payload)
  })
  assert.equal(pointer.schemaVersion, 1)
  assert.deepEqual(Object.keys(pointer.platforms), ['windowsX64', 'macArm64', 'macX64', 'linuxX64'])
  for (const target of targets) {
    assert.equal(target.uploads.length, manifest.assets.length)
    assert.match(target.uploads[0][2]['Content-Disposition'], /ipollowork-win-x64-1\.2\.3\.exe/)
    assert.match(target.uploads[0][2]['Cache-Control'], /immutable/)
  }
  assert.equal(websiteManifest({ ...manifest, assets: [...manifest.assets].reverse() }).revision, pointer.revision)
  const rebuilt = { ...manifest, assets: manifest.assets.map((item, i) => i ? item : { ...item, sha256: 'f'.repeat(64) }) }
  assert.notEqual(websiteManifest(rebuilt).revision, pointer.revision)
  assert.throws(() => websiteManifest({ ...manifest, assets: manifest.assets.slice(1) }), /Missing/)
  assert.throws(() => websiteManifest({ ...manifest, tag: 'v1.2.3-beta.1' }), /numeric/)
})

test('missing or corrupted OSS bytes prevent completion of staging', async () => {
  for (const response of [new Response('bad bytes'), new Response(null, { status: 404 })]) {
    await assert.rejects(stageMirrors(manifest, '/assets', stores(), async () => response), /unavailable|mismatch/)
  }
  const targets = stores()
  targets[1].upload = async () => { throw new Error('second region failed') }
  await assert.rejects(stageMirrors(manifest, '/assets', targets, async () => new Response(payload)), /second region/)
})

test('a mirror retry transfers only missing or byte-mismatched objects', async () => {
  const targets = stores()
  const corrupt = manifest.assets[1].name
  const missing = manifest.assets[2].name
  const validKeys = new Set()
  const get = async (site, key, method) => {
    const available = site === sites[0] || !key.endsWith(missing) || validKeys.has(key)
    if (!available) return new Response(null, { status: 404 })
    if (method === 'HEAD') return new Response(null, { headers: { 'content-length': String(payload.length) } })
    return new Response(site === sites[1] && key.endsWith(corrupt) && !validKeys.has(key)
      ? Buffer.alloc(payload.length) : payload)
  }
  const upload = targets[1].upload.bind(targets[1])
  targets[1].upload = async (...args) => { validKeys.add(args[0]); await upload(...args) }
  await stageMirrors(manifest, '/assets', targets, get)
  assert.equal(targets[0].uploads.length, 0)
  assert.deepEqual(targets[1].uploads.map(([key]) => key.split('/').at(-1)), [corrupt, missing])
})

test('only the current GitHub Latest can activate website pointers', async () => {
  const targets = stores()
  const pointer = websiteManifest(manifest)
  assert.equal(await activateMirrors(pointer, targets, async () => false), false)
  assert.ok(targets.every(target => !target.body))
  assert.equal(await activateMirrors(pointer, targets, async () => true, async (site, key) => {
    assert.equal(key, pointerKey)
    return new Response(targets.find(target => target.site === site).body)
  }), true)
})

test('partial activation and Latest races restore pointers already changed', async () => {
  const pointer = websiteManifest(manifest)
  for (const failure of ['write', 'public', 'latest']) {
    const targets = stores()
    if (failure === 'write') targets[1].writePointer = async () => { throw new Error('write failed') }
    let reads = 0
    await assert.rejects(activateMirrors(pointer, targets, async () => failure !== 'latest' || ++reads < 4, async (site) => {
      if (failure === 'public' && site === sites[1]) return new Response('{}')
      return new Response(targets.find(target => target.site === site).body)
    }), /failed|changed/)
    assert.equal(targets[0].restored, true)
    if (failure !== 'write') assert.equal(targets[1].restored, true)
  }
})

test('failed restoration remains visible to release automation', async () => {
  const targets = stores()
  targets[0].restorePointer = async () => { throw new Error('rollback failed') }
  await assert.rejects(activateMirrors(websiteManifest(manifest), targets, async () => true, async () => new Response('{}')), AggregateError)
})
