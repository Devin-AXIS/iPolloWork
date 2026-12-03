/** Attach verified release bytes and resume after a partial GitHub upload. */
import { execFileSync } from 'node:child_process'
import { createReadStream, globSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout } from 'node:timers/promises'
import { digest, releasePath } from './release-mirror.mjs'

export const receiptName = 'release-attachment-receipt.json'

export async function attachReleaseAssets({ repository, tag, commit, paths, allowPreview = false, retain = false, priorReceipt }, {
  readRelease, upload, wait = setTimeout,
} = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^v\d+\.\d+\.\d+$/.test(tag) || !/^[a-f0-9]{40}$/.test(commit)) {
    throw new Error('Release upload requires a repository, numeric tag and exact source commit')
  }
  const expected = new Map()
  for (const path of paths) {
    const name = basename(path)
    releasePath(tag, name)
    if (expected.has(name)) throw new Error(`Duplicate release attachment: ${name}`)
    const { sha256, size } = await digest(createReadStream(path))
    if (size === 0) throw new Error(`Empty release attachment: ${name}`)
    expected.set(name, { path, size, digest: `sha256:${sha256}` })
  }
  if (expected.size === 0) throw new Error('No release attachments were supplied')
  const receipt = {
    schemaVersion: 1, repository, tag, commit,
    assets: [...expected].map(([name, { size, digest }]) => ({ name, size, digest })).sort((a, b) => a.name.localeCompare(b.name, 'en')),
  }
  if (priorReceipt && JSON.stringify(priorReceipt) !== JSON.stringify(receipt)) {
    throw new Error('Retained attachments do not match their original source or SHA-256 receipt')
  }
  if (retain) await writeFile(join(dirname(paths[0]), receiptName), JSON.stringify(receipt) + '\n')

  const gh = args => execFileSync('gh', args, { timeout: 60000, encoding: 'utf8' })
  const getRelease = readRelease ?? (() => {
    const apiUrl = gh(['release', 'view', tag, '--repo', repository, '--json', 'apiUrl', '--jq', '.apiUrl']).trim()
    return JSON.parse(gh(['api', apiUrl]))
  })
  const putAssets = upload ?? (files => {
    execFileSync('gh', ['release', 'upload', tag, ...files, '--repo', repository, '--clobber'], {
      stdio: 'inherit', timeout: 10 * 60 * 1000,
    })
  })

  let failure
  for (let attempt = 0; attempt < 4; attempt++) {
    const release = await getRelease()
    if (release.tag_name !== tag || release.target_commitish !== commit
      || !(release.draft === true && release.prerelease === false
        || allowPreview && release.draft === false && release.prerelease === true)) {
      throw new Error(`Release ${tag} is no longer the selected draft or preview at ${commit}`)
    }
    const current = new Map(release.assets.map(asset => [asset.name, asset]))
    const pending = [...expected].filter(([name, file]) => {
      const asset = current.get(name)
      return asset?.state !== 'uploaded' || asset.size !== file.size || asset.digest !== file.digest
    })
    if (pending.length === 0) {
      console.log(`Verified ${expected.size} GitHub release attachments by SHA-256`)
      return
    }
    if (attempt === 3) throw new Error(`Unverified attachments: ${pending.map(([name]) => name).join(', ')}`, { cause: failure })
    try {
      await putAssets(pending.map(([, file]) => file.path))
    } catch (error) {
      failure = error
      console.warn('GitHub upload did not complete. Rechecking the draft before retrying.')
    }
    if (attempt > 0 || failure) await wait((attempt + 1) * 2000)
  }
}

export async function retryReleaseAttachments({ repository, tag, commit, directory }, transport) {
  const entries = globSync('**/*', { cwd: directory })
  const receipts = entries.filter(path => basename(path) === receiptName)
  if (receipts.length !== 1) throw new Error('Expected one release attachment receipt')
  const priorReceipt = JSON.parse(await readFile(join(directory, receipts[0]), 'utf8'))
  const paths = priorReceipt.assets.map(({ name }) => {
    releasePath(tag, name)
    const matches = entries.filter(path => basename(path) === name && statSync(join(directory, path)).isFile())
    if (matches.length !== 1) throw new Error(`Expected one retained attachment named ${name}`)
    return join(directory, matches[0])
  })
  return attachReleaseAssets({ repository, tag, commit, paths, priorReceipt }, transport)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repository, tag, commit, ...paths] = process.argv.slice(2)
  if (paths[0] === '--retry') await retryReleaseAttachments({ repository, tag, commit, directory: paths[1] })
  else {
    const allowPreview = paths[0] === '--preview'
    const retain = paths[0] === '--retain'
    if (allowPreview || retain) paths.shift()
    await attachReleaseAssets({ repository, tag, commit, paths, allowPreview, retain })
  }
}
