import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const testProvider = 'ipollo-release-local'
export const testModel = 'ipollo-release-model'

/** Start real local inference on a disposable runner and configure the supported DSH model provider. */
export async function startInstalledLocalModel(home, output) {
  const root = resolve(process.env.RUNNER_TEMP) + sep
  const binary = resolve(process.env.IPOLLO_QA_LLAMA_BINARY)
  const model = resolve(process.env.IPOLLO_QA_LLAMA_MODEL)
  assert.ok(binary.startsWith(root) && model.startsWith(root))
  const portProbe = createServer()
  portProbe.listen(0, '127.0.0.1')
  await once(portProbe, 'listening')
  const port = portProbe.address().port
  await new Promise(done => portProbe.close(done))
  const child = spawn(binary, ['--model', model, '--host', '127.0.0.1', '--port', String(port),
    '--alias', testModel, '--ctx-size', '16384', '--parallel', '1', '--threads', '4', '--n-gpu-layers', '0'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/TOKEN|KEY|SECRET|PASSWORD/i.test(key))),
  })
  const log = join(output, 'local-model.log')
  child.stderr.on('data', data => appendFileSync(log, data))
  let startupError
  child.on('error', error => { startupError = error })
  const stop = () => child.kill('SIGTERM')
  const origin = `http://127.0.0.1:${port}`
  try {
    const readyBy = Date.now() + 60_000
    let ready = false
    while (!ready && Date.now() < readyBy) {
      if (startupError) throw startupError
      assert.equal(child.exitCode, null, 'The QA model server exited during startup')
      const response = await fetch(origin + '/health', { signal: AbortSignal.timeout(900) }).catch(() => undefined)
      ready = response?.ok === true
      await response?.body?.cancel()
      if (!ready) await delay(400)
    }
    assert.ok(ready, 'The QA model server did not start')
    await appendFile(join(home, 'profiles/desktop/cordis.patch.yml'), `\n- id: llm-pi-ai\n  config:\n    providers:\n      ${testProvider}:\n        apiKeyEnv: IPOLLO_QA_LOCAL_PROVIDER\n        api: openai-completions\n        baseURL: ${origin}/v1\n        models:\n          - id: ${testModel}\n            contextWindow: 16384\n            maxTokens: 40\n`)
    return stop
  } catch (error) {
    stop()
    throw error
  }
}
