/** Build the immutable first-party decision plugin with iPolloWork's DSH adaptation. */
import { readFile, writeFile, cp, mkdir, mkdtemp, symlink, unlink } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { featureArtwork } from './ported-artwork.mjs'
import { officialSdkVersions } from './runtime-contract.mjs'
import { packNativeArchive } from './native-package.mjs'
const root = resolve('.')
const source = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? '.ipollowork-dev/plugin-unify-decision-intelligence')
const pin = JSON.parse(await readFile(join(root, 'integrations/runtime/upstream.json'), 'utf8'))
const suiteManifest = JSON.parse(await readFile(join(root, 'plugins/ipollowork-suite/package.json'), 'utf8'))
const sdkVersions = officialSdkVersions(join(root, '.upstream/dsh'))
const revision = 'f95aaa5e185f69489b3bf8cebb87aa9cec8b3b1e'
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim() !== revision) throw Error('Decision plugin source revision changed')
const destination = join(root, 'dist/ported-plugins')
await mkdir(destination, { recursive: true })
const directory = await mkdtemp(join(destination, 'decision-source-'))
const snapshot = join(directory, 'source.tar')
execFileSync('git', ['archive', '--output=' + snapshot, revision], { cwd: source })
execFileSync('tar', ['-xf', snapshot, '-C', directory])
await unlink(snapshot)
execFileSync('git', ['apply', '--whitespace=nowarn', '--directory=' + relative(root, directory).replaceAll('\\', '/'),
  join(root, 'integrations/tooling/decision-intelligence-local.patch')], { cwd: root })
await symlink(join(source, 'node_modules'), join(directory, 'node_modules'), 'junction')
const file = join(directory, 'package.json'), pkg = JSON.parse(await readFile(file, 'utf8'))
if (pkg.name !== '@ipollo/dsh-decision-intelligence') throw Error('Unexpected package identity')
pkg.version = '1.0.1'; pkg.icon = './icon.svg'
pkg.description = 'Save and explore decision atlases in a DSH workspace. Cloud App Data and online publishing require iPolloWork.'
pkg.engines = { ...pkg.engines, node: suiteManifest.engines.node, dsh: pin.npmVersion }
for (const section of ['dependencies', 'peerDependencies', 'devDependencies']) for (const name of Object.keys(pkg[section] ?? {})) {
  const version = sdkVersions.get(name)
  if (name.startsWith('@deepseek-ai/') && version) pkg[section][name] = version
}
pkg.exports['./package.json'] = './package.json'; pkg.exports['./locale/*.json'] = './locale/*.json'
pkg.files = [...new Set([...pkg.files, 'icon.svg', 'locale'])]
pkg.peerDependencies['@deepseek-ai/dsh-client-ui-primitives'] = pin.npmVersion
pkg.dsh.client.inject = [...new Set([...pkg.dsh.client.inject, '@deepseek-ai/dsh-client-ui-primitives'])]
await writeFile(file, JSON.stringify(pkg, null, 2) + '\n')
await writeFile(join(directory, 'icon.svg'), featureArtwork('decision-intelligence'))
await mkdir(join(directory, 'locale'), { recursive: true })
for (const [language, title, description] of [
  ['zh', 'iPollo 决策情报', '在 DSH 工作区保存、查看和下载决策图谱。云端应用数据和在线分享需要 iPolloWork。'],
  ['en', 'iPollo Decision Intelligence', pkg.description],
]) await writeFile(join(directory, 'locale', language + '.json'), JSON.stringify({ meta: { title, description } }, null, 2) + '\n')
let client = await readFile(join(directory, 'src/client.js'), 'utf8')
if (!client.includes('IconGaugeOutlineRegular')) {
  client = client.replace("const React = require('react');", "const React = require('react');\n    const { IconGaugeOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives');")
  client = client.replace('order: 13, title, description:', 'order: 13, title, icon: IconGaugeOutlineRegular, description:')
}
client = client.replace("new URL('ipollo-decision-intelligence/editor', document.baseURI)", "new URL('/ipollo-decision-intelligence/editor', location.href)")
await writeFile(join(directory, 'src/client.js'), client)
const viewerPath = join(directory, 'viewer/report.html')
let viewer = await readFile(viewerPath, 'utf8')
if (!viewer.includes('id="closeFinder"')) {
  // The embedded viewer is deliberately sandboxed without form submission.
  viewer = viewer
    .replace('<dialog id="finder"><form method="dialog" class="dlghead"><b>查找节点、数据或来源</b><button aria-label="关闭">×</button></form>',
      '<dialog id="finder" aria-labelledby="finderTitle"><div class="dlghead"><b id="finderTitle">查找节点、数据或来源</b><button id="closeFinder" type="button" aria-label="关闭">×</button></div>')
    .replace('<dialog id="figure"><form method="dialog" class="dlghead"><b id="figtitle"></b><button aria-label="关闭图片">×</button></form>',
      '<dialog id="figure" aria-labelledby="figtitle"><div class="dlghead"><b id="figtitle"></b><button id="closeFigure" type="button" aria-label="关闭图片">×</button></div>')
    .replace("el('findText').oninput=findNodes;", "el('findText').oninput=findNodes;\nel('closeFinder').onclick=()=>el('finder').close();\nel('closeFigure').onclick=()=>el('figure').close();")
  if (!viewer.includes('id="closeFinder"') || !viewer.includes("el('closeFigure').onclick")) throw Error('Pinned viewer dialog markup changed')
  await writeFile(viewerPath, viewer)
}
const note = '\nDSH display metadata, guide icon and local workspace reports adapted by iPolloWork from ' + revision + '.\n'
const notice = await readFile(join(directory, 'NOTICE.txt'), 'utf8')
if (!notice.includes('Native display metadata and guide icon')) await writeFile(join(directory, 'NOTICE.txt'), notice + note)
if (process.argv.includes('--prepare-only')) {
  console.log(directory)
  process.exit(0)
}
const npm = process.env.npm_execpath
if (!npm) throw Error('The current npm CLI must be supplied')
execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: directory, stdio: 'inherit' })
const packed = await packNativeArchive(directory, destination, npm)
const bytes = await readFile(join(destination, packed.filename)), sha256 = createHash('sha256').update(bytes).digest('hex')
const archive = packed.filename.replace(/\.tgz$/, '-' + sha256.slice(0, 12) + '.tgz')
const suite = join(root, 'plugins/ipollowork-suite')
await cp(join(destination, packed.filename), join(suite, 'catalog/packages', archive))
const releaseFile = join(suite, 'catalog/bundled-releases.json'), releases = JSON.parse(await readFile(releaseFile, 'utf8'))
const replacement = { name: pkg.name, version: pkg.version, file: archive, sha256 }
const previousRelease = releases.plugins.findIndex(item => item.name === pkg.name)
if (previousRelease < 0) releases.plugins.push(replacement)
else releases.plugins[previousRelease] = replacement
await writeFile(releaseFile, JSON.stringify(releases, null, 2) + '\n')
const catalogFile = join(suite, 'catalog/index.json'), catalog = JSON.parse(await readFile(catalogFile, 'utf8'))
const entry = {
  name: pkg.name, title: { zh: 'iPollo 决策情报', en: 'iPollo Decision Intelligence' }, author: 'iPolloWork',
  description: { zh: '整理产业关系、关键指标和证据，生成可展开的决策图谱。', en: 'Explore industry relationships, key metrics, and evidence in a decision atlas.' },
  homepage: pkg.homepage, metadata: { category: 'productivity', keywords: ['decision', 'atlas', 'research'] },
  icon: 'data:image/svg+xml;base64,' + (await readFile(join(directory, 'icon.svg'))).toString('base64'),
  versions: [{ version: pkg.version, publishTimestamp: 1795382400, source: { type: 'npm' }, engines: { dsh: pkg.engines.dsh } }],
}
const previousEntry = catalog.plugins.findIndex(item => item.name === pkg.name)
if (previousEntry < 0) catalog.plugins.push(entry)
else catalog.plugins[previousEntry] = entry
const titles = catalog.plugins.find(item => item.name === '@deepseek-ai/dsh-experimental-session-titles-bundle')
titles.versions[0].version = pin.npmVersion
titles.versions[0].engines.dsh = pin.npmVersion
titles.icon = 'data:image/svg+xml;base64,' + (await readFile(join(root, '.upstream/dsh/packages/experimental/session-titles-bundle/icon.svg'))).toString('base64')
await writeFile(catalogFile, JSON.stringify(catalog, null, 2) + '\n')
const suiteFile = join(suite, 'package.json'), manifest = JSON.parse(await readFile(suiteFile, 'utf8'))
manifest.files = [...manifest.files.filter(item => !item.startsWith('catalog/packages/')), ...releases.plugins.map(item => 'catalog/packages/' + item.file)]
await writeFile(suiteFile, JSON.stringify(manifest, null, 2) + '\n')
console.log('Packaged Decision Intelligence ' + pkg.version + ' with native metadata, package artwork and guide icon')
