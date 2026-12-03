import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { officialBuildCache } from '../../desktop/scripts/official-build-cache.ts'

const artifact = '.upstream/dsh/packages/test/package/lib/index.js'
const tracked = '.upstream/dsh/packages/test/package/lib/tracked.js'
const record = '.upstream/dsh/.dsh-build/client-build-environment.json'
const pin = { sourceRevision: '1'.repeat(40), sourceArchiveSha256: '2'.repeat(64), npmVersion: '3.0.0' }

function write(root, path, content) {
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}

function source(root) {
  write(root, 'integrations/runtime/upstream.json', JSON.stringify(pin))
  write(root, '.upstream/source-files.json', JSON.stringify({
    revision: pin.sourceRevision, archive: pin.sourceArchiveSha256,
    files: { 'packages/test/package/lib/tracked.js': 'source digest' },
  }))
  write(root, tracked, 'source')
}

test('a verified official cache restores generated files for the same toolchain', () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'official-build-cache-'))
  const original = join(temp.path, 'first'), restored = join(temp.path, 'second'), cache = join(temp.path, 'cache')
  source(original)
  source(restored)
  const first = officialBuildCache(original, cache, 'sdk-1')
  assert.equal(first.restore(), false)
  write(original, artifact, 'compiled output')
  write(original, record, JSON.stringify({ environment: {
    DSH_CLIENT_BUILD_PROFILE: 'official', DSH_CLIENT_VERSION: pin.npmVersion, DSH_CLIENT_COMMIT_HASH: pin.sourceRevision.slice(0, 7),
  } }))
  first.retain()
  assert.equal(officialBuildCache(restored, cache, 'sdk-2').restore(), false)
  assert.equal(existsSync(join(restored, artifact)), false)
  assert.equal(officialBuildCache(restored, cache, 'sdk-1').restore(), true)
  assert.equal(readFileSync(join(restored, artifact), 'utf8'), 'compiled output')
  assert.equal(readFileSync(join(restored, tracked), 'utf8'), 'source')

  const corrupt = join(temp.path, 'third')
  source(corrupt)
  write(cache, 'files/packages/test/package/lib/index.js', 'changed bytes')
  assert.equal(officialBuildCache(corrupt, cache, 'sdk-1').restore(), false)
  assert.equal(existsSync(join(corrupt, record)), false)
})
