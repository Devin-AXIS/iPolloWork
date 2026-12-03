import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { attachReleaseAssets, retryReleaseAttachments } from '../release-attach.mjs'

const repository = 'owner/repo', tag = 'v1.2.3', commit = 'a'.repeat(40)
const bytes = Buffer.from('candidate package')
const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const asset = (name, overrides) => ({ name, size: bytes.length, digest, state: 'uploaded', ...overrides })
const draft = assets => ({ tag_name: tag, target_commitish: commit, draft: true, prerelease: false, assets })

test('an interrupted upload retries missing assets and retains verified bytes for recovery', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'release-attach-'))
  const names = ['already.exe', 'first.zip', 'second.zip']
  const paths = names.map(name => join(temp.path, name))
  for (const path of paths) writeFileSync(path, bytes)
  const assets = [asset(names[0])]
  const attempts = []
  const transport = {
    readRelease: async () => draft(assets),
    upload: async files => {
      attempts.push(files.map(file => basename(file)))
      assets.push(asset(basename(files[0])))
      if (files.length > 1) throw new Error('partial upload')
    },
    wait: async () => {},
  }
  await attachReleaseAssets({ repository, tag, commit, paths, retain: true }, transport)
  assert.deepEqual(attempts, [['first.zip', 'second.zip'], ['second.zip']])
  await retryReleaseAttachments({ repository, tag, commit, directory: temp.path }, transport)
  assert.equal(attempts.length, 2)
  writeFileSync(paths[0], 'another package!')
  await assert.rejects(retryReleaseAttachments({ repository, tag, commit, directory: temp.path }, transport), /SHA-256 receipt/)
})

test('same size alone does not skip a changed release asset', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'release-attach-'))
  const name = 'candidate.exe', path = join(temp.path, name)
  writeFileSync(path, bytes)
  let remote = asset(name, { digest: `sha256:${'b'.repeat(64)}` }), uploads = 0
  await attachReleaseAssets({ repository, tag, commit, paths: [path] }, {
    readRelease: async () => draft([remote]),
    upload: async files => {
      assert.deepEqual(files, [path])
      remote = asset(name)
      uploads++
    },
  })
  assert.equal(uploads, 1)
  await assert.rejects(attachReleaseAssets({ repository, tag, commit, paths: [path] }, {
    readRelease: async () => ({ ...draft([]), target_commitish: 'b'.repeat(40) }),
    upload: async () => assert.fail('wrong-source upload'),
  }), /selected draft/)
})
