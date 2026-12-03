import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { officialBuildCache } from '../scripts/official-build-cache.ts'
import { packageTarget, parseDesktopPackageInvocation } from '../scripts/package-target.ts'

vi.mock('../scripts/official-build-cache.ts', () => ({ officialBuildCache: vi.fn() }))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  mkdirSync: vi.fn(),
  rmSync: vi.fn(),
}))

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

const environment = { DSH_DESKTOP_APP_ID: 'com.example.test', DSH_DESKTOP_AUTO_UPDATE_ENV: 'test',
  DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com', DOWNLOAD_TEST_RELEASE_ID: '0123456789abcdef0123456789abcdef' }

function supervisor() {
  vi.stubEnv('npm_execpath', 'fixture-pnpm.cjs')
  const stages: string[] = []
  const run = { directory: 'fixture-record', finish: vi.fn(), run: vi.fn(async (stage: string) => { stages.push(stage) }) }
  return { run, stages }
}

it.each([false, true])('checks the final Intel package on a DSH cache hit or miss (%s)', async hit => {
  const { run, stages } = supervisor()
  const cache = { restore: vi.fn(() => hit), retain: vi.fn() }
  vi.stubEnv('DSH_DESKTOP_OFFICIAL_BUILD_CACHE_DIR', resolve('fixture-official-cache'))
  vi.stubEnv('DSH_DESKTOP_OFFICIAL_BUILD_TOOLCHAIN', 'fixture-toolchain')
  vi.mocked(officialBuildCache).mockReturnValueOnce(cache)
  await packageTarget(parseDesktopPackageInvocation(['mac-x64', '--unsigned'], 'darwin', 'x64'), environment, run)
  expect(cache.restore).toHaveBeenCalledOnce()
  expect(stages.includes('run build:official')).toBe(!hit)
  expect(cache.retain).toHaveBeenCalledTimes(hit ? 0 : 1)
  expect(stages).toContain('run prepare:dsh')
  expect(stages.at(-1)).toBe('exec tsx scripts/smoke-packaged-runtime.ts --unsigned')
})

it('refreshes only the Windows market in a prepared runtime before packaging and checking the installer', async () => {
  const { run, stages } = supervisor()
  const invocation = parseDesktopPackageInvocation(['win-x64', '--unsigned', '--refresh-market-from', resolve('fixture-market')], 'win32', 'x64')
  await packageTarget(invocation, environment, run)
  expect(stages).not.toContain('run build:official')
  expect(stages).not.toContain('run prepare:dsh')
  expect(stages).toContain('exec tsx scripts/refresh-bundled-market.ts')
  expect(stages.at(-2)).toContain('exec electron-builder')
  expect(stages.at(-1)).toBe('exec tsx scripts/smoke-packaged-runtime.ts --unsigned')
})
