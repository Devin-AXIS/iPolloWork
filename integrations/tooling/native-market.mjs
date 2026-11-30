import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = fileURLToPath(new URL('../..', import.meta.url))
const suite = join(root, 'plugins/ipollowork-suite/catalog')
const publicRegistry = 'https://registry.npmjs.org/'
const packagePath = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const indexFile = 'index.json'
const catalogOptions = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' }
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))

function marketBase(value) {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw new Error('Use an HTTPS market base URL or an HTTP 127.0.0.1 preview URL')
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

// Keep the desktop catalog authoritative. This snapshot supplies the npm source that DSH Discover can install.
export async function stageNativeMarket(output, base, catalog = suite) {
  const origin = marketBase(base)
  const registry = new URL('registry/', origin).href
  const [index, releases, retired, requirements] = await Promise.all(
    ['index.json', 'bundled-releases.json', 'retired-plugins.json', 'plugin-requirements.json'].map(file => readJson(join(catalog, file))),
  )
  const archives = releases.plugins.filter(entry => !entry.upgradeOnly)
  const excluded = new Set([...retired, '@deepseek-ai/dsh-experimental-session-titles-bundle'])
  if (index.format !== 1 || releases.format !== 1) throw new Error('Expected format-1 market inputs')
  const parser = await import(new URL('../../.upstream/dsh/packages/util/plugin-market-index/lib/index.js', import.meta.url))
  parser.parseMarketIndex(index, new URL(indexFile, origin).href)
  const plugins = index.plugins.filter(plugin => !excluded.has(plugin.name))
  if (plugins.length === 0) throw new Error('No product bundles in the market')
  // A fresh output directory keeps immutable archives and packuments from mixing with an earlier build.
  await mkdir(output)
  await mkdir(join(output, 'archives'))
  await mkdir(join(output, 'packuments'))
  for (const plugin of plugins) {
    const requirement = requirements[plugin.name]
    if (requirement) {
      const description = plugin.description
      plugin.description = Object.fromEntries(['en', 'zh'].map(language => [
        language,
        [typeof description === 'string' ? description : description?.[language] ?? description?.en, requirement[language]]
          .filter(Boolean).join(' '),
      ]))
    }
    const versions = {}
    const time = {}
    let latest
    for (const version of plugin.versions) {
      const candidates = archives.filter(entry => entry.name === plugin.name && entry.version === version.version)
      if (candidates.length !== 1) throw new Error('Expected one archive for ' + plugin.name + '@' + version.version)
      const { file, sha256 } = candidates[0]
      const prefix = plugin.name.replace(/^@/, '').replace('/', '-')
      if (!/^[a-f0-9]{64}$/.test(sha256) || file !== prefix + '-' + version.version + '-' + sha256.slice(0, 12) + '.tgz') {
        throw new Error('Invalid content-addressed archive name for ' + plugin.name)
      }
      const archive = join(catalog, 'packages', file)
      const bytes = await readFile(archive)
      if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Archive checksum mismatch for ' + plugin.name)
      const manifest = JSON.parse(execFileSync('tar', ['-xOzf', archive, 'package/package.json'], {
        encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true, timeout: 30_000,
      }))
      if (manifest.name !== plugin.name || manifest.version !== version.version || manifest.private === true
        || !manifest.dsh?.bundle?.patch || manifest.engines?.dsh !== version.engines?.dsh) {
        throw new Error('Native bundle metadata differs from the catalog for ' + plugin.name)
      }
      version.source = { type: 'npm', registry }
      versions[version.version] = { ...manifest, dist: {
        tarball: new URL('archives/' + file, origin).href,
        integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
        shasum: createHash('sha1').update(bytes).digest('hex'),
      } }
      time[version.version] = new Date(version.publishTimestamp * 1000).toISOString()
      if (!latest || version.publishTimestamp > latest.publishTimestamp) latest = version
      await writeFile(join(output, 'archives', file), bytes)
    }
    await writeFile(join(output, 'packuments', encodeURIComponent(plugin.name) + '.json'), JSON.stringify({
      name: plugin.name, 'dist-tags': { latest: latest.version }, versions, time,
    }))
  }
  const snapshot = { ...index, plugins }
  parser.parseMarketIndex(snapshot, new URL(indexFile, origin).href)
  await writeFile(join(output, indexFile), JSON.stringify(snapshot, null, 2) + '\n')
  return plugins.length
}

export async function nativeMarketServer(directory) {
  const bytes = await readFile(join(directory, indexFile))
  const index = JSON.parse(bytes)
  const packuments = new Map()
  const archives = new Map()
  const registry = new URL(index.plugins[0].versions[0].source.registry)
  const base = new URL('../', registry)
  for (const { name } of index.plugins) {
    const packument = await readFile(join(directory, 'packuments', encodeURIComponent(name) + '.json'))
    packuments.set(name, packument)
    for (const version of Object.values(JSON.parse(packument).versions)) {
      const url = new URL(version.dist.tarball)
      const file = join(directory, 'archives', basename(url.pathname))
      archives.set(url.pathname, { file, length: (await stat(file)).size })
    }
  }
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      const reply = (status, headers, body) => {
        res.writeHead(status, headers)
        res.end(req.method === 'HEAD' ? undefined : body)
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405, { allow: 'GET, HEAD' })
      if (url.pathname === new URL(indexFile, base).pathname) return reply(200, catalogOptions, bytes)
      const archive = archives.get(url.pathname)
      if (archive) {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': archive.length,
          'cache-control': 'public, max-age=31536000, immutable' })
        if (req.method === 'HEAD') return res.end()
        await pipeline(createReadStream(archive.file), res)
        return
      }
      if (url.pathname.startsWith(registry.pathname)) {
        const name = decodeURIComponent(url.pathname.slice(registry.pathname.length))
        const packument = packuments.get(name)
        if (packument) return reply(200, catalogOptions, packument)
        // pnpm asks the selected registry for transitive dependencies as well.
        // Redirect ordinary npm names only, keeping our package names reserved to this snapshot.
        if (packagePath.test(name) && !name.startsWith('@ipollo/') && !name.startsWith('@local/')) {
          return reply(307, { location: new URL(encodeURIComponent(name).replace('%40', '@'), publicRegistry).href })
        }
      }
      return reply(404, catalogOptions, '{"error":"not found"}')
    } catch (error) {
      if (res.headersSent) return res.destroy()
      res.writeHead(error instanceof URIError ? 400 : 500, catalogOptions).end()
    }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { positionals: [command, path], values } = parseArgs({
    allowPositionals: true,
    options: { base: { type: 'string' }, port: { type: 'string' } },
  })
  if (command === 'stage' && path && values.base) {
    const directory = resolve(path)
    await mkdir(resolve(directory, '..'), { recursive: true })
    console.log('Staged ' + await stageNativeMarket(directory, values.base) + ' native plugin bundles in ' + directory)
  } else if (command === 'serve' && path && /^[1-9][0-9]{0,4}$/.test(values.port ?? '')) {
    const server = await nativeMarketServer(resolve(path))
    server.listen(Number(values.port), '127.0.0.1', () => console.log('Native market listening on 127.0.0.1:' + values.port))
  } else {
    throw new Error('Usage: native-market.mjs stage DIRECTORY --base URL | serve DIRECTORY --port PORT')
  }
}
