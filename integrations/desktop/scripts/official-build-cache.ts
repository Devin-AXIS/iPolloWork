/** Cache only generated outputs of a successful pinned DSH official build. */
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, globSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'

const clientRecord = '.dsh-build/client-build-environment.json'
const outputDirs = ['apps/*/lib', 'apps/web/dist', 'packages/*/*/lib', 'vendor/*/lib',
  'native/system/lib', 'native/system/packages/*/lib', 'native/system/packages/*/bin']
const outputPath = /^(?:apps\/[^/]+\/lib|apps\/web\/dist|packages\/[^/]+\/[^/]+\/lib|vendor\/[^/]+\/lib|native\/system\/(?:lib|packages\/[^/]+\/(?:lib|bin)))\//
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

interface FileReceipt {
  readonly sha256: string
  readonly mode: number
}

interface Receipt {
  readonly key: string
  readonly files: Readonly<Record<string, FileReceipt>>
}

export function officialBuildCache(repository: string, cache: string, toolchain: string, checkClientFiles?: (root: string) => unknown) {
  if (!isAbsolute(cache) || !toolchain.trim()) throw new Error('An absolute DSH cache path and a toolchain identity are required')
  const upstream = join(repository, '.upstream/dsh')
  const pinBytes = readFileSync(join(repository, 'integrations/runtime/upstream.json'))
  const pin = JSON.parse(pinBytes.toString('utf8'))
  const source = JSON.parse(readFileSync(join(repository, '.upstream/source-files.json'), 'utf8'))
  if (source.revision !== pin.sourceRevision || source.archive !== pin.sourceArchiveSha256) {
    throw new Error('DSH build cache source inventory does not match the pin')
  }
  const key = hash(Buffer.from(JSON.stringify([hash(pinBytes), process.platform, process.arch, process.version, toolchain])))
  const receiptPath = join(cache, 'receipt.json')
  const validPath = (path: string) => (path === clientRecord || outputPath.test(path))
    && path.split('/').every(part => part !== '.' && part !== '..' && part !== '' && !/[\\:\x00]/u.test(part))
    && !Object.hasOwn(source.files, path)
  const verifyClientRecord = (directory: string) => {
    const { environment } = JSON.parse(readFileSync(join(directory, clientRecord), 'utf8'))
    if (environment.DSH_CLIENT_BUILD_PROFILE !== 'official'
      || environment.DSH_CLIENT_VERSION !== pin.npmVersion
      || environment.DSH_CLIENT_COMMIT_HASH !== pin.sourceRevision.slice(0, 7)) {
      throw new Error('Cached DSH client metadata does not identify the pinned official build')
    }
    checkClientFiles?.(directory)
  }

  return {
    restore(): boolean {
      if (!existsSync(receiptPath)) return false
      let files: [string, FileReceipt][]
      try {
        const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Receipt
        files = Object.entries(receipt.files)
        if (receipt.key !== key || !Object.hasOwn(receipt.files, clientRecord) || files.length < 2) return false
        for (const [path, expected] of files) {
          if (!validPath(path) || !Number.isInteger(expected.mode) || expected.mode < 0 || expected.mode > 0o777) return false
          const artifact = join(cache, 'files', path)
          if (!lstatSync(artifact).isFile() || hash(readFileSync(artifact)) !== expected.sha256) return false
        }
        verifyClientRecord(join(cache, 'files'))
      } catch {
        return false
      }
      for (const [path, { mode }] of files) {
        const target = join(upstream, path)
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(join(cache, 'files', path), target)
        chmodSync(target, mode)
      }
      return true
    },
    retain(): void {
      verifyClientRecord(upstream)
      const outputs = globSync(outputDirs.map(path => `${path}/**/*`), { cwd: upstream })
        .map(path => path.split(sep).join('/'))
        .filter(path => validPath(path) && lstatSync(join(upstream, path)).isFile())
        .sort()
      if (outputs.length === 0) throw new Error('The official DSH build produced no cacheable outputs')
      const files = Object.fromEntries([clientRecord, ...outputs].map(path => {
        const artifact = join(upstream, path)
        const bytes = readFileSync(artifact)
        const target = join(cache, 'files', path)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, bytes)
        return [path, { sha256: hash(bytes), mode: lstatSync(artifact).mode & 0o777 }]
      }))
      const pending = join(cache, `receipt.${process.pid}.json`)
      writeFileSync(pending, JSON.stringify({ key, files } satisfies Receipt) + '\n')
      renameSync(pending, receiptPath)
    },
  }
}
