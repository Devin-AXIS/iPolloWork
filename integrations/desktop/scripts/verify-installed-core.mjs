import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { testModel, testProvider } from './start-installed-local-model.mjs'

/** Exercise real authenticated workspace operations using synthetic projects and a short-lived share. */
export async function verifyInstalledCore(invoke, home, output) {
  const evidence = { signedIn: true }
  async function request(path, body, select) {
    const result = await invoke(`(async () => {
      try {
        const response = await fetch(${JSON.stringify(path)}, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(7_500), body: ${JSON.stringify(JSON.stringify(body))},
        })
        if (!response.ok) return { status: response.status }
        const data = await response.json()
        const value = data.result ? data.result.value : data
        if (data.result && !data.result.ok) return { code: data.result.error?.code }
        return { value: ${select} }
      } catch (error) { return { code: error.name } }
    })()`)
    assert.ok(result && 'value' in result, `${path} failed (${result?.status ?? result?.code ?? 'unavailable'})`)
    return result.value
  }
  const rpc = (method, input, select) => request('/api/' + method, {
    type: 'client-request', rpcId: randomUUID(), method, payload: { args: { request: input } },
  }, select)
  async function waitFor(operation, message, timeout) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const result = await operation()
      if (result) return result
      await delay(450)
    }
    throw new Error(message)
  }

  try {
    const project = join(home, 'release-core-project')
    await mkdir(project)
    const workspaceId = await rpc('workspace/create', { path: project }, 'value.workspace.workspaceId')
    assert.ok(workspaceId)
    evidence.projectOpened = true
    const sessionId = await rpc('session/create', { workspaceId }, 'value.sessionId')
    assert.ok(sessionId)
    assert.equal(await rpc('session/events', { address: { kind: 'session', sessionId } }, 'Array.isArray(value.records)'), true)
    evidence.sessionOpened = true
    await waitFor(() => rpc('models/catalog', undefined, `value.groups?.some(group => group.id === ${JSON.stringify(testProvider)}
      && group.models?.some(model => model.id === ${JSON.stringify(testModel)}))`),
    'The isolated local model did not appear in the installed model catalog', 40_000)
    await rpc('session/selectModel', { sessionId, provider: testProvider, model: testModel }, 'Boolean(value.selected)')
    const accepted = await rpc('session/prompt', { sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: 'In one short English sentence, say hello to the iPolloWork test team.' }],
    }, 'value.accepted')
    assert.equal(accepted, true)
    await waitFor(() => rpc('session/events', { address: { kind: 'session', sessionId } }, `(() => {
      function assistantText(node) {
        if (!node || typeof node !== 'object') return false
        if (node.role === 'assistant' && (typeof node.content === 'string' && node.content.trim() ||
          Array.isArray(node.content) && node.content.some(item => typeof item?.text === 'string' && item.text.trim()))) return true
        return Object.values(node).some(assistantText)
      }
      return assistantText(value.records)
    })()`), 'The installed client did not store a response from the local model', process.platform === 'darwin' && process.arch === 'x64' ? 360_000 : 110_000)
    evidence.conversation = 'real-local-inference'
    const scheduleId = await rpc('schedule/create', {
      title: 'iPolloWork release QA one-time task', prompt: 'Reply with QA AUTOMATION CONFIRMED.',
      timing: { kind: 'after', after_seconds: 8 }, target: { kind: 'session', sessionId },
    }, 'value.id ?? value.record?.id')
    assert.ok(scheduleId)
    await waitFor(() => rpc('schedule/history', { id: scheduleId, limit: 1 },
      `value.records?.some(record => record.targetSessionId === ${JSON.stringify(sessionId)})`),
    'The one-time automation did not deliver to the test session', 45_000)
    evidence.automationDelivered = true

    const suite = '/ipollowork-suite/enterprise/native-sharing'
    const native = '/api/liveshare.'
    if (!await request(suite + '/configure', {}, 'value.ready === true')) {
      const ticket = await request(native + 'ownerLoginStart', {}, '({ state: value.state, url: value.authorizeUrl })')
      assert.equal(new URL(ticket.url).origin, 'https://cloud.ipollo.net')
      let verified = false
      try {
        assert.equal(await request(suite + '/authorize', { authorizeUrl: ticket.url }, 'value.status'), 'issued')
        verified = await request(native + 'ownerLoginStatus', { state: ticket.state }, 'value.status === "verified" && value.identity?.state === "verified"')
        assert.ok(verified)
      } finally {
        if (!verified) await request(native + 'ownerLoginCancel', { state: ticket.state }, 'true').catch(() => undefined)
      }
    }
    const prepared = await request(suite + '/prepare', { request: { sessionId,
      sessionTitle: 'iPolloWork release QA synthetic project', sessionMode: 'view', allowsFork: false, ttlMinutes: 10,
    }, audience: { kind: 'link' } }, 'value')
    const share = await rpc('liveshareShares/create', prepared, '({ id: value.shareId, link: value.link })')
    assert.ok(share.id)
    let viewer
    async function openViewer() {
      const response = await fetch(viewer, { redirect: 'manual', signal: AbortSignal.timeout(8_000) }).catch(() => undefined)
      const status = response?.status ?? 0
      const page = status === 200 ? await response.text() : ''
      if (status !== 200) await response?.body?.cancel()
      return { status, viewer: page.includes('/__liveshare/assets/') }
    }
    try {
      viewer = new URL(share.link)
      assert.equal(viewer.origin, 'https://cloud.ipollo.net')
      if (viewer.pathname === '/' && viewer.searchParams.get('shareId') === share.id) {
        viewer = new URL('/s/' + encodeURIComponent(share.id), viewer)
      }
      await waitFor(async () => (await openViewer()).viewer, 'The guest viewer did not open', 40_000)
      evidence.guestOpened = true
    } finally {
      assert.equal(await rpc('liveshareShares/stop', { shareId: share.id }, 'value.ok === true && value.relay !== "unreachable"'), true)
    }
    await waitFor(async () => [401, 403, 404, 410].includes((await openViewer()).status),
      'The guest could still access the stopped share', 35_000)
    evidence.revocationDeniedGuest = true
  } finally {
    await writeFile(join(output, 'core-evidence.json'), JSON.stringify(evidence, null, 2) + '\n')
  }
}
