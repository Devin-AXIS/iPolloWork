import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { socialVideoBrowserTool, type SocialVideoPlatform } from '../src/ported/social-video-browser.ts'

const accountId = '56586e4e-d7dc-461d-8cbb-fbd9f694aa61'
const profile = '86586e4e-d7dc-461d-8cbb-fbd9f694aa61'
const jobId = '4a73ed03-2885-4990-9424-98d658bf2ef9'
const assetId = '195862a1-8993-411b-a274-d11e2c75d0db'
const coverId = '1f83ec7e-978c-4873-badc-1ecf7712915b'

function fixture(platform: SocialVideoPlatform, { approved = true, ambiguous = false, mismatch = false,
  channelsType = 'reply', preparedSession = 'fixture', douyinRead = false, selectedAccountId = accountId } = {}) {
  const calls: Array<{ action: string; input: Record<string, unknown> }> = []
  const dispatches: Record<string, unknown>[] = []
  const dy = platform === 'douyin-ops'
  let approvals = 0
  let status = dy ? 'pending' : 'prepared'
  const controller = new AbortController()
  const ctx = { get: () => ({ request: async () => { approvals++; return approved ? 'allowed-once' : 'rejected' } }) } as unknown as Context
  const tool = socialVideoBrowserTool(ctx, platform, controller.signal, () => ({
    id: 'fixture',
    async call(action, input = {}) {
      calls.push({ action, input })
      if (action === 'list-accounts') return { accounts: [{ id: selectedAccountId, browserProfileId: profile,
        webIdentity: 'dy_fixture', channelId: 'sph_fixture', nativeChannels: true }] }
      if (action === 'observe-browser-session') return { connected: true, accountId }
      if (action === 'studio-state') return { videos: [{ id: 'video-fixture', accountId, remoteId: 'remote-fixture', title: '指定作品' }] }
      if (action === 'mark-submitting') { status = 'submitting'; return {} }
      if (action === 'claim-browser-job' || action === 'claim-job') status = 'running'
      if (['get-job', 'claim-browser-job', 'claim-job'].includes(action)) return {
        job: {
          id: jobId, accountId: selectedAccountId, status, sessionId: status === 'prepared' ? preparedSession : 'fixture',
          ...(dy ? { transport: 'browser', ...(douyinRead ? { browserAction: 'search-videos', payload: { keyword: '测试词', count: 3 } }
              : { browserAction: 'publish-draft', payload: { assetId, text: '保存的抖音文案' } }) }
            : { type: channelsType, payload: channelsType === 'publish'
                ? { assetId, coverId, description: '视频号文案', topics: '#样例' }
                : channelsType === 'sync-comments' ? { videoId: 'video-fixture' }
                : { videoId: 'video-fixture', remoteCommentId: 'comment-fixture', author: '测试人', originalText: '原评论', body: '保存的视频号回复' } }),
        },
        ...(dy ? { executionToken: 'one-use', mediaPath: 'C:/fixture/' + assetId + '.mp4' }
          : { mediaPaths: ['C:/fixture/' + assetId + '.mp4', 'C:/fixture/' + coverId + '.png'] }),
      }
      if (action === 'report-job') status = String(input.status)
      if (action === 'finish-browser-job') status = String(input.outcome)
      return {}
    },
  }), {
    available: () => true,
    async request(value) {
      const sent = value as Record<string, unknown>
      dispatches.push(sent)
      if (sent.action === 'probe') return { state: 'verified', account: mismatch ? 'another' : dy ? 'dy_fixture' : 'sph_fixture', name: '测试账号' }
      if (sent.action === 'sync-comments') return { state: 'synced', kind: 'comments', records: [{ remoteId: 'comment-fixture', author: '测试人', body: '原评论' }] }
      if (sent.action === 'search-videos') return { state: 'synced', items: [{ title: '观察到的作品', link: 'https://www.douyin.com/video/123', item_id: '123' }] }
      if (ambiguous) return { state: 'unknown', message: '未返回平台回执' }
      return dy || channelsType === 'publish' ? { state: 'complete', phase: 'reviewing' }
        : { state: 'complete', phase: 'replied', url: 'https://channels.weixin.qq.com/platform/interaction/comment' }
    },
  })
  const exec = { agent: {}, signal: controller.signal } as unknown as Parameters<typeof tool.execute>[1]
  return { calls, dispatches, approvalCount: () => approvals, execute: () => tool.execute({ accountId: selectedAccountId, jobId }, exec) }
}

test('Douyin uses the original account and approved MP4, then records an under-review publication once', async () => {
  const f = fixture('douyin-ops')
  await f.execute()
  await f.execute()
  assert.deepEqual(f.dispatches, [
    { platform: 'douyin-ops', profile, account: 'dy_fixture', action: 'probe' },
    { platform: 'douyin-ops', profile, account: 'dy_fixture', action: 'publish', text: '保存的抖音文案', video: assetId + '.mp4' },
  ])
  assert.equal(f.calls.find(item => item.action === 'finish-browser-job')?.input.publicationStatus, 'under_review')
})

test('Channels re-verifies the native session and durably records submission before the exact reply', async () => {
  const f = fixture('wechat-channels-ops')
  await f.execute()
  assert.deepEqual(f.calls.map(item => item.action), ['get-job', 'list-accounts', 'studio-state', 'observe-browser-session', 'claim-job', 'mark-submitting', 'report-job'])
  assert.equal(f.calls[2]?.input.accountId, accountId)
  assert.equal(f.dispatches[1]?.videoTitle, '指定作品')
  assert.equal(f.dispatches[1]?.remoteId, 'remote-fixture')
  assert.equal(f.dispatches[1]?.remoteCommentId, 'comment-fixture')
  assert.equal(f.dispatches[1]?.original, '原评论')
  assert.equal(f.dispatches[1]?.text, '保存的视频号回复')
  assert.equal(f.calls.at(-1)?.input.status, 'replied')
})

test('denied or mismatched account writes remain unclaimed', async () => {
  const f = fixture('wechat-channels-ops', { approved: false })
  assert.deepEqual(await f.execute(), { status: 'waiting_approval', jobId })
  assert.deepEqual(f.dispatches.map(value => value.action), ['probe'])
  const wrong = fixture('douyin-ops', { mismatch: true })
  await assert.rejects(wrong.execute(), /账号不一致/)
  assert(wrong.calls.every(item => item.action !== 'claim-browser-job'))
})

test('ambiguous receipts cannot be resubmitted', async () => {
  const f = fixture('wechat-channels-ops', { ambiguous: true })
  await f.execute()
  assert.equal(f.calls.at(-1)?.input.status, 'uncertain')
  await assert.rejects(f.execute(), /已有执行记录/)
  assert.deepEqual(f.dispatches.map(value => value.action), ['probe', 'reply'])
})

test('Channels can dispatch a previously prepared draft from a new conversation with the original media', async () => {
  const f = fixture('wechat-channels-ops', { channelsType: 'publish', preparedSession: 'prior-session' })
  assert.deepEqual(await f.execute(), { status: 'reviewing', jobId })
  assert.equal(f.approvalCount(), 1)
  assert.deepEqual(f.dispatches[1], { platform: 'wechat-channels-ops', profile, account: 'sph_fixture',
    action: 'publish', text: '视频号文案\n#样例', video: `${assetId}.mp4`, cover: `${coverId}.png` })
  assert.deepEqual(f.calls.slice(-3).map(item => item.action), ['claim-job', 'mark-submitting', 'report-job'])
})

test('Channels reads and saves comments for the selected work without a submit command', async () => {
  const f = fixture('wechat-channels-ops', { channelsType: 'sync-comments', approved: false })
  assert.deepEqual(await f.execute(), { status: 'succeeded', jobId, count: 1 })
  assert.equal(f.approvalCount(), 0)
  assert.equal(f.dispatches[1]?.remoteId, 'remote-fixture')
  assert.equal(f.dispatches[1]?.videoTitle, '指定作品')
  assert(!f.calls.some(item => item.action === 'mark-submitting'))
  assert.deepEqual(f.calls.at(-1)?.input.comments, [{ remoteId: 'comment-fixture', author: '测试人', body: '原评论' }])
})

test('Douyin browser reads use the saved query and write back observed records', async () => {
  const f = fixture('douyin-ops', { douyinRead: true, approved: false, selectedAccountId: 'bdb433db36f3e0c1b07ef3971c4d1be4' })
  assert.deepEqual(await f.execute(), { status: 'succeeded', jobId, count: 1 })
  assert.equal(f.approvalCount(), 0)
  assert.deepEqual(f.dispatches[1], { platform: 'douyin-ops', profile, account: 'dy_fixture', action: 'search-videos', keyword: '测试词', count: 3 })
  assert.deepEqual(f.calls.at(-1)?.input.items, [{ title: '观察到的作品', item_id: '123', link: 'https://www.douyin.com/video/123' }])
})
