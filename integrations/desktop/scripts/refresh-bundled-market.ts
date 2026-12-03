/** Update the offline plugin catalog of a verified local Windows build. */
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import semver from 'semver'
import { DESKTOP_RUNTIME_FILE, verifyDesktopRuntime, writeDesktopRuntimeAsync } from '../src/runtime-tree.ts'
import { verifyBundledRuntimeContract } from '../../tooling/runtime-contract.mjs'
import { resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'

interface Archive {
  name: string
  version: string
  sha256: string
  file: string
}

const suiteSource = resolve(import.meta.dirname, '../../../plugins/ipollowork-suite')
const paths = resolveDesktopTargetBuildPaths()
const suite = join(paths.dsh, 'node_modules/@ipollo/dsh-suite')
const suiteManifest = join(suite, 'package.json')
const catalog = join(suite, 'catalog')
const sourceCatalog = join(suiteSource, 'catalog')
const releaseFilename = 'bundled-releases.json'

if (process.platform !== 'win32' || process.arch !== 'x64' || process.env.DSH_DESKTOP_UNSIGNED !== '1') {
  throw new Error('Refreshing the bundled market requires a local unsigned Windows x64 build')
}
const { version } = verifyBundledRuntimeContract(resolve(import.meta.dirname, '../../..'))
const target = { platform: 'win32', arch: 'x64' } as const
const descriptor = await verifyDesktopRuntime(paths.dsh, version, target)
const runtimeManifest = join(paths.dsh, DESKTOP_RUNTIME_FILE)
const oldDescriptor = readFileSync(runtimeManifest)
const oldManifest = readFileSync(suiteManifest)
const shipped = JSON.parse(oldManifest.toString('utf8'))
const source = JSON.parse(readFileSync(join(suiteSource, 'package.json'), 'utf8'))
if (shipped.name !== source.name || shipped.version !== source.version) {
  throw new Error('The Suite version changed. Prepare a fresh desktop build before refreshing its market.')
}
const prior: Archive[] = JSON.parse(readFileSync(join(catalog, releaseFilename), 'utf8')).plugins
const next: Archive[] = JSON.parse(readFileSync(join(sourceCatalog, releaseFilename), 'utf8')).plugins
const versions = new Map(next.map(archive => [archive.name, archive]))
for (const archive of prior) {
  const replacement = versions.get(archive.name)
  if (replacement === undefined || (replacement.sha256 !== archive.sha256 && !semver.gt(replacement.version, archive.version))) {
    throw new Error(`Market refresh requires a newer version of ${archive.name} when its archive changes`)
  }
}

const staging = mkdtempDisposableSync(join(dirname(paths.dsh), 'market-refresh-'))
const previous = join(staging.path, 'previous')
const updated = join(staging.path, 'catalog')
try {
  mkdirSync(join(updated, 'packages'), { recursive: true })
  for (const file of ['index.json', releaseFilename, 'retired-plugins.json', 'plugin-requirements.json']) {
    copyFileSync(join(sourceCatalog, file), join(updated, file))
  }
  for (const { file } of next) copyFileSync(join(sourceCatalog, 'packages', file), join(updated, 'packages', file))
  renameSync(catalog, previous)
  renameSync(updated, catalog)
  shipped.files = [...shipped.files.filter((file: string) => !file.startsWith('catalog/packages/')),
    ...next.map(({ file }) => `catalog/packages/${file}`)]
  writeFileSync(suiteManifest, JSON.stringify(shipped, null, 2) + '\n')
  await writeDesktopRuntimeAsync(paths.dsh, descriptor.release, descriptor.sharedPackages.map(entry => entry.name), target)
  await verifyDesktopRuntime(paths.dsh, version, target)
} catch (error) {
  if (existsSync(previous)) {
    try {
      if (existsSync(catalog)) renameSync(catalog, updated)
      renameSync(previous, catalog)
      writeFileSync(suiteManifest, oldManifest)
      writeFileSync(runtimeManifest, oldDescriptor)
    } catch (rollback) {
      throw new AggregateError([error, rollback], `Restore the prepared build from ${staging.path}`)
    }
  }
  staging.remove()
  throw error
}
staging.remove()
console.log(`Refreshed ${next.length} verified bundled plugin archives for DSH ${version}`)
