import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startServer } from '../business/service/server.mjs';

test('the workbench scopes records by account and latest selected-work comments', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-channels-scoped-'));
  const { origin, token, operations, close } = await startServer({ dataDir: directory, workspaceRoot: directory });
  t.after(async () => { await close(); await rm(directory, { recursive: true, force: true }); });
  const { account } = operations.connectAccount({});
  const other = operations.saveAccount({ name: '另一个账号' }).account;
  const context = { nativeAutomation: true, nativeChannels: true, sessionId: 'fixture-session' };
  const profileId = `wechat-channels-ops:${account.browserProfileId}`;
  const actualChannelId = 'sph_example';
  operations.observeBrowserSession({ browserProfileId: account.browserProfileId,
    url: 'https://channels.weixin.qq.com/platform/',
    tree: `StaticText "视频号名称：测试账号"\nStaticText "视频号ID：${actualChannelId}"` }, context);

  const sync = async (type, operationKey, records, videoId, completeSnapshot = false) => {
    const { job } = await operations.prepareJob({ accountId: account.id, type, operationKey, videoId }, context);
    const identity = { jobId: job.id, actualChannelId, profileId };
    await operations.jobs.claim(identity, context);
    const key = type === 'sync-videos' ? 'videos' : 'comments';
    const receipt = { ...identity, status: 'succeeded', evidence: '本地隔离测试记录', [key]: records };
    if (!completeSnapshot) return operations.jobs.report(receipt, context);
    receipt.completeSnapshot = true;
    assert.throws(() => operations.jobs.report(receipt, context), /完整作品列表必须由账号桌面浏览器核对/);
    return operations.jobs.report(receipt, { ...context, desktopReceipt: true });
  };
  const rows = [
    { remoteId: 'work-1', title: '所选视频号作品一', status: '已发布', metrics: { plays: 0, likes: 82 } },
    { remoteId: 'work-2', title: '所选视频号作品二', status: '已发布' },
  ];
  await sync('sync-videos', 'videos-1', rows);
  const [first, second] = rows.map(row => `${account.id}:${row.remoteId}`);
  for (let index = 0; index < 100; index++) {
    operations.store.put('video', { id: `other:${index}`, accountId: other.id, title: `其他账号作品 ${index}` });
  }
  assert(!operations.state().videos.some(row => row.accountId === account.id));
  const scope = async (accountId, videoId = '') => {
    const query = new URLSearchParams({ accountId, videoId });
    const response = await fetch(`${origin}/api/state?${query}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    return response.json();
  };
  let state = await scope(account.id, first);
  assert.equal(state.selectedAccountId, account.id);
  assert(state.accounts.find(item => item.id === account.id).videosSyncedAt);
  assert.deepEqual(state.videos.find(video => video.id === first).metrics,
    { plays: 0, likes: 82, comments: null, shares: null, favorites: null });
  assert.equal((await operations.action('studio-state', { accountId: account.id, videoId: first })).videos.length, 2);
  await assert.rejects(operations.action('studio-state', { accountId: other.id, videoId: first }), /不属于当前账号/);

  const comment = { remoteId: 'target-comment-id', author: '读者', body: '目标评论' };
  await sync('sync-comments', 'first-visible', [comment], first);
  await sync('sync-comments', 'second-visible', [{ ...comment, remoteId: 'other-comment-id' }], second);
  state = await scope(account.id, first);
  assert.deepEqual(state.comments.map(item => item.remoteId), [comment.remoteId]);
  const reply = { type: 'reply', accountId: account.id, commentId: state.comments[0].id,
    body: '样例回复', operationKey: 'saved-reply' };
  const { job: savedReply } = await operations.prepareJob(reply, context);
  const { remoteCommentId, ...legacyPayload } = savedReply.payload;
  assert.equal(remoteCommentId, comment.remoteId);
  const legacyReply = operations.store.put('job', { ...savedReply, id: 'legacy-reply', operationKey: 'legacy-reply', payload: legacyPayload });
  const retryLegacy = { ...reply, operationKey: legacyReply.operationKey };
  assert.deepEqual(await operations.prepareJob(retryLegacy, context), { job: legacyReply, reused: true });
  await assert.rejects(operations.prepareJob({ ...retryLegacy, body: '已修改文字' }, context), /同一操作标识已绑定其他内容/);

  await sync('sync-comments', 'first-empty', [], first);
  await sync('sync-videos', 'videos-2', rows);
  state = await scope(account.id, first);
  assert.equal(state.videos.find(video => video.id === first).observedCommentCount, 0);
  assert(state.videos.find(video => video.id === first).commentsSyncedAt);
  assert.deepEqual(state.comments, []);
  assert(operations.store.get('comment', reply.commentId));
  assert.equal((await scope(account.id, second)).comments[0].remoteId, 'other-comment-id');
  assert.deepEqual((await scope(other.id, first)).comments, []);

  await sync('sync-videos', 'partial-visible-page', [rows[1]]);
  assert.equal((await scope(account.id)).videos.length, 2);
  await sync('sync-videos', 'complete-visible-list', [rows[1]], undefined, true);
  assert.deepEqual((await scope(account.id)).videos.map(row => row.id), [second]);
  assert(operations.store.get('comment', reply.commentId));
  assert(operations.store.get('job', savedReply.id));
  await sync('sync-videos', 'complete-empty-list', [], undefined, true);
  assert.deepEqual((await scope(account.id)).videos, []);
  assert.equal((await scope(other.id)).videos.length, 100);
});
