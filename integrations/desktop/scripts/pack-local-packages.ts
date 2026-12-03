/** Stage product packages and verified native payloads for Desktop builds. */
import { stageCuaHelper } from './stage-cua-helper.ts'
import { stageWindowsCuaHelper } from './stage-windows-cua-helper.ts'

import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { cpSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, writeFileSync, rmSync, readFileSync, realpathSync } from 'node:fs'
import { x, c } from 'tar'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import {
  readClientBuildRecord,
} from '../../../scripts/client-build-environment.ts'
import { releaseFamily, tarballName, type ReleaseFamily } from '../../../scripts/release/families.ts'
import { packFamilyMembers, parsePackConcurrency } from '../../../scripts/release/pack.ts'
import { pnpmInvocation } from '../../../scripts/pnpm-invocation.ts'
import { isEntry, runConcurrent } from '../../../scripts/release/process.ts'
import { packedManifest, tarballFiles } from '../../../scripts/release/tarball.ts'
import { writeDesktopComposition } from '../../tooling/desktop-composition.mjs'
import { resolveDesktopAccountOrigin } from '../../tooling/account-service.mjs'
import { readDesktopReleaseConfig } from '../../tooling/desktop-release-config.mjs'
import { stageEnterprisePlugins } from './pack-enterprise-plugins.ts'

/** Pack the desktop inputs with one worker and one pnpm process. */
export async function packDesktopFamilyInOneProcess(root: string, family: ReleaseFamily, destination: string): Promise<string[]> {
  const { order: members } = family.publishOrder(family.members(root))
  family.verifyVersions(members)
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, { recursive: true })
  if (members.length === 0) return []
  const { command, args } = pnpmInvocation([
    'pack', '--recursive', '--workspace-concurrency=1',
    ...members.map(member => `--filter=${member.name}`),
    '--pack-destination', destination,
  ])
  await runConcurrent(command, args, { cwd: root })
  return members.map(member => {
    const filename = tarballName(member)
    const archive = join(destination, filename)
    family.validatePayload(member, tarballFiles(archive))
    family.validatePackedManifest(member, packedManifest(archive))
    return filename
  })
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, concurrency: { type: 'string' } },
    allowPositionals: false,
  })
  if (values.out === undefined) throw new Error('desktop local pack: --out must name the package staging directory')
  const concurrency = parsePackConcurrency(values.concurrency)
  const root = process.cwd()
  const upstream = resolve(root, '.upstream/dsh')
  readClientBuildRecord(upstream)
  const destination = resolve(root, values.out)
  const family = releaseFamily('dsh')
  const packed = process.platform === 'darwin' && process.arch === 'x64' && concurrency === 1
    ? await packDesktopFamilyInOneProcess(upstream, family, destination)
    : await packFamilyMembers(upstream, family, destination, concurrency)
  if (process.platform === 'darwin') {
    const version = JSON.parse(readFileSync(resolve(upstream, 'packages/experimental/cua-macos/package.json'), 'utf8')).version
    await stageCuaHelper(resolve(destination, `deepseek-ai-dsh-cua-macos-${version}.tgz`), resolve(root, 'integrations/desktop/.desktop-build/cua-helper'))
  }
  if (process.platform === 'win32') {
    const version = JSON.parse(readFileSync(resolve(upstream, 'packages/experimental/cua-windows/package.json'), 'utf8')).version
    await stageWindowsCuaHelper(resolve(destination, `deepseek-ai-dsh-cua-windows-${version}.tgz`), root)
  }
  const distribution = readDesktopReleaseConfig()
  const dshVersion = JSON.parse(readFileSync(join(upstream, 'package.json'), 'utf8')).version as string
  const enterprise = stageEnterprisePlugins(distribution.plugins, destination, dshVersion)
  const host = mkdtempDisposableSync(join(tmpdir(), 'ipollo-desktop-host-'))
  try {
    const source = resolve(root, 'integrations/desktop-host')
    for (const file of ['package.json', 'lib', 'locale', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'LICENSE.upstream']) {
      cpSync(join(source, file), join(host.path, file), { recursive: true })
    }
    await writeDesktopComposition(host.path, resolveDesktopAccountOrigin(), enterprise)
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--pack-destination', destination], { cwd: host.path, stdio: 'inherit', shell: process.platform === 'win32' })
  } finally { host.remove() }
  // The local desktop staging directory can contain a junction to the Suite checkout.
  const suite = realpathSync(resolve(root, 'plugins/ipollowork-suite'))
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: suite, stdio: 'inherit', shell: process.platform === 'win32' })
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--pack-destination', destination], { cwd: suite, stdio: 'inherit', shell: process.platform === 'win32' })
  // Keep checked Studio archives available to the market without installing either plugin by default.
  const suiteName = JSON.parse(readFileSync(resolve(root, 'plugins/ipollowork-suite/package.json'), 'utf8'))
  const suiteArchive = resolve(destination, `ipollo-dsh-suite-${suiteName.version}.tgz`)
  const staging = mkdtempSync(join(tmpdir(), 'ipollo-desktop-suite-'))
  try {
    await x({ file: suiteArchive, cwd: staging })
    const catalog = join(staging, 'package/catalog')
    const releases = JSON.parse(readFileSync(join(catalog, 'bundled-releases.json'), 'utf8')) as {
      plugins: { file: string; sha256: string }[]
    }
    for (const { file, sha256 } of releases.plugins) {
      const actual = createHash('sha256').update(readFileSync(join(catalog, 'packages', file))).digest('hex')
      if (actual !== sha256) throw new Error(`desktop local pack: catalog archive checksum mismatch: ${file}`)
    }
    const manifestPath = join(staging, 'package/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const name of ['@ipollo/dsh-design-resources', '@ipollo/dsh-video-resources', 'deepseek-idesign', 'deepseek-ivideo']) {
      delete manifest.dependencies?.[name]
      delete manifest.optionalDependencies?.[name]
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    await c({ gzip: true, file: suiteArchive, cwd: staging }, ['package'])
  } finally { rmSync(staging, { recursive: true, force: true }) }
  console.log(`desktop local pack: ${String(packed.length)} tarball(s) in ${destination}`)
}

if (isEntry(import.meta.url)) await main()
