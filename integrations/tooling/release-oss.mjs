/** Dual-region website mirrors. Mutable pointers are published only after both copies verify. */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createManifest, digest, releasePath } from './release-mirror.mjs'
import { numericReleaseVersion } from './release-update-feed.mjs'

export const sites = Object.freeze([
  { bucket: 'ipollo-official-site-sg', region: 'oss-ap-southeast-1', origin: 'https://ipollo.ai' },
  { bucket: 'ipollo-official-site-cn', region: 'oss-cn-beijing', origin: 'https://work.ipollo.net' },
])
export const pointerKey = 'data/desktop-downloads.json'

export function websiteManifest(manifest) {
  const version = numericReleaseVersion(manifest.tag)
  if (manifest.tag !== `v${version}`) throw new Error('Website releases require a v-prefixed numeric tag')
  const sorted = [...manifest.assets].sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const revision = createHash('sha256').update(JSON.stringify(sorted.map(({ name, size, sha256 }) => ({ name, size, sha256 })))).digest('hex').slice(0, 16)
  const prefix = `downloads/${manifest.tag}/${revision}`
  const platforms = {}
  for (const [platform, suffix] of Object.entries({ windowsX64: `win-x64-${version}.exe`, macArm64: `mac-arm64-${version}.dmg`, macX64: `mac-x64-${version}.dmg`, linuxX64: `linux-x86_64-${version}.AppImage` })) {
    const asset = sorted.find(item => item.name === `ipollowork-${suffix}`)
    if (!asset || asset.size <= 0 || !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error(`Missing verified website installer: ${platform}`)
    platforms[platform] = { key: `${prefix}/${asset.name}`, size: asset.size, sha256: asset.sha256 }
  }
  return { schemaVersion: 1, state: 'ready', version, tag: manifest.tag, revision, platforms }
}

async function publicResponse(site, key, method = 'GET') {
  const origin = key.startsWith('downloads/') ? `https://${site.bucket}.${site.region}.aliyuncs.com` : site.origin
  return fetch(`${origin}/${key}?verify=${Date.now()}`, { method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15 * 60 * 1000) })
}

export async function stageMirrors(manifest, directory, stores, fetchPublic = publicResponse) {
  const pointer = websiteManifest(manifest)
  const prefix = `downloads/${pointer.tag}/${pointer.revision}`
  const stages = await Promise.allSettled(stores.map(async store => {
    for (const asset of manifest.assets) {
      releasePath(manifest.tag, asset.name)
      const key = `${prefix}/${asset.name}`
      if (await hasVerifiedCopy(store.site, key, asset, fetchPublic)) {
        console.log(`Reused verified OSS asset ${store.site.bucket}/${key}`)
        continue
      }
      await store.upload(key, join(directory, asset.name), {
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Disposition': `attachment; filename="${asset.name}"`,
        'Content-Type': 'application/octet-stream',
      })
      const response = await fetchPublic(store.site, key)
      if (!response.ok || !response.body) throw new Error(`OSS asset unavailable: ${store.site.bucket}/${asset.name}`)
      const actual = await digest(response.body)
      if (actual.sha256 !== asset.sha256 || actual.size !== asset.size) throw new Error(`OSS digest/size mismatch: ${store.site.bucket}/${asset.name}`)
      console.log(`Verified ${store.site.bucket}/${key}`)
    }
  }))
  const failures = stages.filter(stage => stage.status === 'rejected').map(stage => stage.reason)
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, `OSS staging failed: ${failures.map(String).join('; ')}`)
  return pointer
}

async function hasVerifiedCopy(site, key, asset, fetchPublic) {
  try {
    const head = await fetchPublic(site, key, 'HEAD')
    if (!head.ok || Number(head.headers.get('content-length')) !== asset.size) return false
    const response = await fetchPublic(site, key)
    if (!response.ok || !response.body) return false
    const actual = await digest(response.body)
    return actual.sha256 === asset.sha256 && actual.size === asset.size
  } catch {
    return false
  }
}

export async function activateMirrors(pointer, stores, isLatest, fetchPublic = publicResponse) {
  // An edited historical release must never roll back the website's Latest pointer.
  if (!await isLatest()) return false
  const changed = []
  try {
    for (const store of stores) {
      if (!await isLatest()) throw new Error('GitHub Latest changed during OSS activation')
      const previous = await store.readPointer()
      const receipt = await store.writePointer(Buffer.from(JSON.stringify(pointer) + '\n'), previous?.etag)
      changed.push({ store, previous, etag: receipt.etag })
      const response = await fetchPublic(store.site, pointerKey)
      if (!response.ok || JSON.stringify(await response.json()) !== JSON.stringify(pointer)) throw new Error(`Public OSS pointer verification failed: ${store.site.bucket}`)
    }
    if (!await isLatest()) throw new Error('GitHub Latest changed during OSS activation')
    return true
  } catch (error) {
    const failures = []
    for (const { store, previous, etag } of changed.reverse()) {
      try { await store.restorePointer(previous, etag) } catch (rollback) { failures.push(rollback) }
    }
    if (failures.length) throw new AggregateError([error, ...failures], 'OSS activation failed and pointer restoration needs attention')
    throw error
  }
}

function ossStores() {
  const accessKeyId = process.env.IPOLLO_OSS_ACCESS_KEY_ID || process.env.ALIBABA_CLOUD_ACCESS_KEY_ID
  const accessKeySecret = process.env.IPOLLO_OSS_ACCESS_KEY_SECRET || process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET
  if (!accessKeyId || !accessKeySecret) throw new Error('Obtain temporary OSS credentials using the configured GitHub OIDC role')
  const OSS = createRequire(new URL('./oss/package.json', import.meta.url))('ali-oss')
  return sites.map(site => {
    const client = new OSS({ ...site, accessKeyId, accessKeySecret, stsToken: process.env.IPOLLO_OSS_SECURITY_TOKEN || process.env.ALIBABA_CLOUD_SECURITY_TOKEN || undefined, secure: true, authorizationV4: true, timeout: 120000, retryMax: 3 })
    return {
      site,
      async upload(key, file, headers) {
        // Multipart transfers bound memory use and retry failed parts through the SDK.
        await client.multipartUpload(key, file, { headers, parallel: 4, partSize: 4 * 1024 * 1024, timeout: 120000 })
      },
      async readPointer() {
        try {
          const result = await client.get(pointerKey)
          return { body: result.content, etag: result.res.headers.etag }
        } catch (error) { if (error.code === 'NoSuchKey') return null; throw error }
      },
      async writePointer(body, etag) {
        // OSS PutObject has no If-Match support. All CI writers share one lock;
        // also detect intervening manual changes before replacing the pointer.
        const current = await this.readPointer()
        if (current?.etag !== etag) throw new Error(`OSS pointer changed: ${site.bucket}`)
        const result = await client.put(pointerKey, body, { headers: {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, max-age=0',
        } })
        return { etag: result.res.headers.etag }
      },
      async restorePointer(previous, etag) {
        if (previous) await this.writePointer(previous.body, etag)
        else {
          const current = await this.readPointer()
          if (current?.etag !== etag) throw new Error(`OSS pointer changed before restoration: ${site.bucket}`)
          await client.delete(pointerKey)
        }
      },
    }
  })
}

async function latestMatches(release) {
  const repository = process.env.GITHUB_REPOSITORY
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || '')) throw new Error('GITHUB_REPOSITORY is required')
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}) },
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error(`Cannot confirm GitHub Latest (${response.status})`)
  const latest = await response.json()
  if (latest.id !== release.id || latest.tag_name !== release.tag_name || latest.draft || latest.prerelease) return false
  const signature = assets => JSON.stringify(assets.map(({ name, size, digest }) => ({ name, size, digest })).sort((a, b) => a.name.localeCompare(b.name, 'en')))
  if (signature(latest.assets) !== signature(release.assets)) throw new Error('GitHub release assets changed after OSS staging')
  return true
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, releaseFile, directory] = process.argv.slice(2)
  if (!['pending', 'stage', 'activate'].includes(mode) || !releaseFile || !directory) throw new Error('Usage: release-oss.mjs pending|stage|activate release.json asset-directory')
  const release = JSON.parse(await readFile(releaseFile, 'utf8'))
  const stores = ossStores()
  if (mode === 'pending') {
    const version = numericReleaseVersion(release.tag_name)
    await activateMirrors({ schemaVersion: 1, state: 'syncing', tag: release.tag_name, version }, stores, () => latestMatches(release))
    process.exit(0)
  }
  const manifest = await createManifest(release, directory)
  if (mode === 'stage') {
    const pointer = await stageMirrors(manifest, directory, stores)
    await writeFile(join(directory, 'website-oss-ready.json'), JSON.stringify(pointer) + '\n')
  } else {
    const pointer = websiteManifest(manifest)
    const staged = JSON.parse(await readFile(join(directory, 'website-oss-ready.json'), 'utf8'))
    if (JSON.stringify(staged) !== JSON.stringify(pointer)) throw new Error('Release has not passed dual OSS verification')
    const active = await activateMirrors(pointer, stores, () => latestMatches(release))
    console.log(active ? `Both website mirrors now serve ${release.tag_name}` : 'Historical release archived in both OSS buckets; Latest pointers retained')
  }
}
