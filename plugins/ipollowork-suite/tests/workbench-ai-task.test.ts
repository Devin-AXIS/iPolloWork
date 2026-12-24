import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { workbenchAiRoute } from '../src/ported/workbench-ai.ts'

test('workbench tasks keep context separate, start a fresh native turn and report its state', async () => {
  const workspace = { id: 'workspace-a', path: 'C:/workbench-test', sessionIds: [] as string[] }
  const received: unknown[] = []
  let running = false, needsInput = false, ending = 'completed', sessionIndex = 0
  const ctx = {
    effect() {},
    workspaceRegistry: { environments: { mainDirectory: () => workspace.path }, list: () => [{...workspace, defaultEnvironmentId:'env'}] },
    webServer: { getOrigin: () => 'http://localhost' },
    agents: { get(sessionId: string) { return {
      session: { header: { cwd: workspace.path } },
      inject(message: unknown) { received.push({ sessionId, message }) },
    } } },
    sessionController: {
      async create({ workspaceId }: { workspaceId: string }) {
        assert.equal(workspaceId, workspace.id)
        const id = 'session-test-' + ++sessionIndex
        workspace.sessionIds.push(id)
        return { sessionId: id }
      },
      async prompt(request: unknown) { received.push(request); return { accepted: true } },
      async state() { return { running, active: true, cursor: 9, pendingInput: needsInput ? [{}] : [], queue: [] } },
      async events() { return { records: [{ event: { type: 'turn/end', seq: 9, data: { reason: { kind: ending } } } }] } },
    },
  } as unknown as Context
  const handle = workbenchAiRoute(ctx, 'douyin-ops', '抖音运营台')
  async function call(method: 'GET' | 'POST', body?: unknown, id = workspace.id, origin = 'http://localhost') {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, headers: { origin } })
    let code = 0, value: unknown
    const response = { writeHead(status: number) { code = status }, end(text: string) { value = JSON.parse(text) } }
    assert.equal(await handle(request as unknown as IncomingMessage, response as unknown as ServerResponse,
      new URL('http://localhost/ai-task?workspace=' + id), '/ai-task'), true)
    return { code, value }
  }
  const text = '帮我分析这批抖音作品。'
  const context = { structuredContent: { accountId: 'test-account', observations: [{ title: '测试作品' }] } }
  assert.equal((await call('POST', { text, context }, 'other')).code, 404)
  assert.equal((await call('POST', { text, context }, workspace.id, 'https://other.example')).code, 403)
  assert.equal((await call('POST', { text: '第一行\n第二行' })).code, 400)
  assert.deepEqual(await call('GET'), { code: 200, value: null })
  assert.deepEqual(await call('POST', { text, context }), {
    code: 202, value: { sessionId: 'session-test-1', text, state: 'queued' },
  })
  assert.match(JSON.stringify(received[0]), /ipollo-workbench.*测试作品|测试作品.*ipollo-workbench/)
  assert.match(JSON.stringify(received[0]), /test-account/)
  assert.deepEqual((received[1] as { content: unknown }).content, [{ type: 'text', text }])
  running = true
  assert.deepEqual((await call('GET')).value, { sessionId: 'session-test-1', text, state: 'running' })
  needsInput = true
  assert.deepEqual((await call('GET')).value, { sessionId: 'session-test-1', text, state: 'needs-input' })
  running = needsInput = false
  assert.deepEqual((await call('GET')).value, { sessionId: 'session-test-1', text, state: 'completed' })
  ending = 'error'
  assert.deepEqual((await call('GET')).value, { sessionId: 'session-test-1', text, state: 'failed' })
  await call('POST', { text, context })
  assert.deepEqual(workspace.sessionIds, ['session-test-1', 'session-test-2'])
})
