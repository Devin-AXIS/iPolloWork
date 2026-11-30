import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { nativeMarketServer } from '../native-market.mjs'

test('the native registry serves pinned packages and redirects only ordinary npm dependencies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipollo-native-market-test-'))
  const root = 'http://127.0.0.1/market/'
  const registry = new URL('registry/', root).href
  const tarball = new URL('archives/test.tgz', root).href
  const archive = Buffer.from('immutable fixture')
  const name = '@ipollo/dsh-test'
  const index = { format: 1, plugins: [{ name, versions: [{ source: { type: 'npm', registry } }] }] }
  const metadata = { name, versions: { '1.0.0': { name, version: '1.0.0', dist: { tarball } } } }
  let server
  try {
    await mkdir(join(directory, 'packuments'))
    await mkdir(join(directory, 'archives'))
    await writeFile(join(directory, 'index.json'), JSON.stringify(index))
    await writeFile(join(directory, 'packuments', encodeURIComponent(name) + '.json'), JSON.stringify(metadata))
    await writeFile(join(directory, 'archives/test.tgz'), archive)
    server = await nativeMarketServer(directory)
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    const origin = 'http://127.0.0.1:' + server.address().port + '/market/'
    const request = (path, options) => fetch(new URL(path, origin), { redirect: 'manual', ...options })
    assert.deepEqual(await (await request('index.json')).json(), index)
    assert.deepEqual(await (await request('registry/@ipollo%2Fdsh-test')).json(), metadata)
    assert.deepEqual(Buffer.from(await (await request('archives/test.tgz')).arrayBuffer()), archive)
    const head = await request('archives/test.tgz', { method: 'HEAD' })
    assert.equal(Number(head.headers.get('content-length')), archive.length)
    assert.equal(await head.text(), '')
    const redirect = await request('registry/@deepseek-ai%2Fcordis')
    assert.equal(redirect.status, 307)
    assert.equal(redirect.headers.get('location'), 'https://registry.npmjs.org/@deepseek-ai%2Fcordis')
    assert.equal((await request('registry/@ipollo%2Fmissing')).status, 404)
    assert.equal((await request('registry/%2e%2e%2findex.json')).status, 404)
    assert.equal((await request('registry/%ff')).status, 400)
    assert.equal((await request('registry/@ipollo%2Fdsh-test', { method: 'PUT' })).status, 405)
  } finally {
    if (server) {
      server.closeAllConnections()
      await new Promise(done => server.close(done))
    }
    await rm(directory, { recursive: true, force: true })
  }
})
