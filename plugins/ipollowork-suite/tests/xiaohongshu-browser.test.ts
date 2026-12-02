import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { xiaohongshuBrowserTool } from '../src/ported/xiaohongshu-browser.ts'

const jobId = '4a73ed03-2885-4990-9424-98d658bf2ef9'
const searchId = '56586e4e-d7dc-461d-8cbb-fbd9f694aa61'
const profile = '86586e4e-d7dc-461d-8cbb-fbd9f694aa61'
const noteUrl = 'https://www.xiaohongshu.com/explore/testnote001'

const incoming = { remoteCommentId: 'comment-fixture', remoteAuthor: 'Fixture commenter', body: 'Original comment', targetUrl: noteUrl }

function harness(options: { approved?: boolean; uncertain?: boolean; mismatchedInbox?: boolean } = {}) {
  const calls: Array<[string, Record<string, unknown>]> = []
  const desktop: Array<Record<string, unknown>> = []
  let status = 'queued'
  let attempts = 0
  let requestedApproval: Record<string, unknown> | undefined
  const lifetime = new AbortController()
  const ctx = { get: () => ({ request: async (input: Record<string, unknown>) => {
    requestedApproval = input
    return options.approved ? 'allowed-once' : 'rejected'
  } }) } as unknown as Context
  const tool = xiaohongshuBrowserTool(ctx, lifetime.signal, () => ({
    id: 'session-a',
    async call(action, input = {}) {
      calls.push([action, input])
      if (action === 'list-accounts') return { accounts: [{
        id: 1, enabled: true, handle: 'fixture', expectedProfileId: 'fixture-profile', browserProfileId: 'xiaohongshu-ops:' + profile,
      }] }
      if (action === 'studio-state') return { searches: [{ id: searchId, query: 'fixture keywords', sort: 'general' }] }
      if (action === 'save-inbox-comments') return { count: 1 }
      if (action === 'prepare-analytics-sync') return { job: { id: jobId, status: 'dispatched' } }
      if (action === 'claim-job') { status = 'running'; attempts++ }
      if (action === 'claim-job' || action === 'get-job') return { job: {
        id: jobId, accountId: 1, workerThreadId: 'session-a', status, attempts, type: 'create_comment', resultUrl: status === 'succeeded' ? noteUrl : null,
        payload: { evidence: { sessionExecution: true }, targetUrl: noteUrl, commentBody: 'fixture comment' },
      } }
      if (action === 'complete-job') status = 'succeeded'
      if (action === 'uncertain-job') status = 'needs_reconcile'
      return {}
    },
  }), { available: () => true, async request(command) {
    const input = command as Record<string, unknown>
    desktop.push(input)
    if (input.action === 'probe') return { state: 'verified', actualAccount: 'fixture', actualProfileId: 'fixture-profile' }
    if (input.action === 'analytics') return { state: 'analytics', actualAccount: 'fixture', actualProfileId: 'fixture-profile',
      followers: 123, likes: 0, collections: null, articles: [{ title: '标题,"测试"', url: noteUrl, views: null, likes: 3, collections: null, comments: 1 }] }
    if (input.action === 'search') return { state: 'found', results: [
      { url: noteUrl, title: 'Observed title', author: 'Fixture author', excerpt: '', publishedAt: null, likes: null, comments: null, collections: null },
    ] }
    if (input.action === 'sync-comments') return { state: 'comments', actualAccount: 'fixture',
      actualProfileId: options.mismatchedInbox ? 'different-profile' : 'fixture-profile', comments: [incoming] }
    return options.uncertain ? { state: 'unknown', message: 'No response after sending' } : { state: 'complete', url: noteUrl }
  } })
  const exec = { agent: {}, signal: lifetime.signal } as unknown as Parameters<typeof tool.execute>[1]
  return { calls, desktop, approval: () => requestedApproval, run: (input: unknown) => tool.execute(input, exec) }
}

test('search gets its query and browser profile from the stored records and writes the observed results', async () => {
  const fixture = harness()
  assert.deepEqual(await fixture.run({ action: 'search', accountId: 1, searchId }), { status: 'ready', searchId, count: 1 })
  assert.equal(fixture.desktop[0]?.profile, profile)
  assert.equal(fixture.desktop[0]?.keyword, 'fixture keywords')
  assert.equal(fixture.calls.at(-1)?.[0], 'save-search-results')
  assert.equal(fixture.approval(), undefined)
})

test('a rejected write never claims a task or sends a comment', async () => {
  const fixture = harness()
  assert.deepEqual(await fixture.run({ action: 'execute', accountId: 1, jobId }), { status: 'waiting_approval', jobId })
  assert.deepEqual(fixture.desktop.map(command => command.action), ['probe'])
  assert(!fixture.calls.some(([action]) => action === 'claim-job'))
})

test('analytics verifies the selected account and commits visible metrics through the existing job', async () => {
  const fixture = harness()
  assert.deepEqual(await fixture.run({ action: 'analytics', accountId: 1 }), { status: 'succeeded', jobId, articleCount: 1 })
  assert.deepEqual(fixture.calls.map(([name]) => name), ['list-accounts', 'prepare-analytics-sync', 'claim-job', 'complete-job'])
  assert.equal(fixture.desktop[0]?.profile, profile)
  assert.match(String(fixture.calls.at(-1)?.[1].analyticsCsv), /"标题,""测试"""/)
  assert.equal(fixture.approval(), undefined)
})

test('inbox synchronization only saves a matching browser account receipt', async () => {
  const fixture = harness()
  const action = { action: 'sync-comments', accountId: 1 }
  assert.deepEqual(await fixture.run(action), { status: 'succeeded', count: 1 })
  assert.deepEqual(fixture.calls.at(-1), ['save-inbox-comments', {
    accountId: 1, actualAccount: 'fixture', actualProfileId: 'fixture-profile', comments: [incoming],
  }])
  assert.equal(fixture.approval(), undefined)
  const wrong = harness({ mismatchedInbox: true })
  await assert.rejects(wrong.run(action), /不匹配/)
  assert.deepEqual(wrong.calls.map(([name]) => name), ['list-accounts'])
})

test('an approved write submits the exact stored comment and records the verified receipt once', async () => {
  const fixture = harness({ approved: true })
  const input = { action: 'execute', accountId: 1, jobId }
  const result = { status: 'succeeded', jobId, resultUrl: noteUrl }
  assert.deepEqual(await fixture.run(input), result)
  assert.deepEqual(await fixture.run(input), result)
  assert.deepEqual(fixture.desktop.map(command => command.action), ['probe', 'comment'])
  assert.equal(fixture.desktop[1]?.body, 'fixture comment')
  assert.match(JSON.stringify(fixture.approval()?.displayReason), /fixture comment/)
  assert.equal(fixture.calls.filter(([action]) => action === 'complete-job').length, 1)
})

test('a submission without a receipt remains pending reconciliation and cannot be repeated', async () => {
  const fixture = harness({ approved: true, uncertain: true })
  const input = { action: 'execute', accountId: 1, jobId }
  assert.deepEqual(await fixture.run(input), { status: 'needs_reconcile', jobId, message: 'No response after sending' })
  await assert.rejects(fixture.run(input), /已有执行记录/)
  assert.equal(fixture.desktop.filter(command => command.action === 'comment').length, 1)
})
