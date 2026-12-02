import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createWorkbench from '../business/service/workbench.mjs';

test('desktop-confirmed failures can retry while uncertain submissions block writes and allow sync', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-channels-retry-'));
  const runtime = { storage: { dataDir: directory }, workspace: { root: directory } };
  let workbench = createWorkbench(runtime);
  const call = (name, input, context) => workbench.actions[name](input, context);
  const executor = { sessionId: 'first-session', desktopBrowserAvailable: true };
  const desktop = { ...executor, trusted: true, nativeChannels: true };
  async function request(name, input) {
    const { url } = await call('open-workbench');
    const page = new URL(url);
    const token = new URLSearchParams(page.hash.slice(1)).get('token');
    return fetch(new URL(`/api/actions/${name}`, page), {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        'X-Ipw-Channels-Desktop-Receipt': '1' }, body: JSON.stringify(input),
    });
  }

  try {
    const { account } = await call('connect-account');
    const accountId = account.id;
    const url = 'https://channels.weixin.qq.com/platform/';
    await call('observe-browser-session', { url, browserProfileId: account.browserProfileId,
      tree: 'StaticText "视频号名称：样例视频号"\nStaticText "视频号ID：sph_fixture"' }, desktop);
    await writeFile(join(directory, 'fixture.mp4'), Buffer.from('0000ftyp0000'));
    const { asset } = await call('import-media', { sourcePath: 'fixture.mp4' });
    const { draft } = await call('save-draft', { accountId, title: '样例草稿', description: '固定内容', assetId: asset.id });
    const params = { accountId, draftId: draft.id, type: 'publish', operationKey: 'initial-publish' };
    const { job: legacy } = await call('prepare-job', params, desktop);
    const ids = { jobId: legacy.id, actualChannelId: 'sph_fixture', profileId: 'wechat-channels-ops:' + account.browserProfileId };
    const evidence = '平台没有显示视频上传控件';
    await call('claim-job', ids, desktop);
    await call('mark-submitting', ids, desktop);
    await call('report-job', { ...ids, status: 'failed', evidence }, executor);
    assert.equal((await request('retry-job', { jobId: legacy.id, accountId, attempt: 1 })).status, 409);

    const { draft: updated } = await call('save-draft', { ...draft, title: '更新的草稿' });
    const publish = { ...params, operationKey: 'updated-publish' };
    const { job } = await call('prepare-job', publish, desktop);
    const current = { ...ids, jobId: job.id };
    await call('claim-job', current, desktop);
    await call('mark-submitting', current, desktop);
    const receipt = { ...current, status: 'failed', evidence, retryableBeforeSubmit: true };
    await assert.rejects(call('report-job', receipt, executor), /重试依据必须来自视频号桌面浏览器/);
    assert.equal((await request('report-job', receipt)).status, 403);
    await call('report-job', receipt, desktop);
    await workbench.dispose();
    workbench = createWorkbench(runtime);

    const retry = { jobId: job.id, accountId, attempt: 1 };
    const { job: saved } = await call('get-job', { jobId: job.id });
    assert.equal(saved.status, 'failed');
    assert.equal(saved.retryableBeforeSubmit, true);
    assert.equal((await request('retry-job', { ...retry, accountId: 'another-account' })).status, 400);
    const responses = await Promise.all([request('retry-job', retry), request('retry-job', retry)]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
    const { job: prepared } = await responses.find(response => response.ok).json();
    assert.equal(prepared.status, 'prepared');
    assert.equal(prepared.sessionId, null);
    assert.equal(prepared.attempt, 2);
    assert.equal(prepared.retryableBeforeSubmit, false);
    assert.deepEqual(prepared.payload, job.payload);
    assert.equal(prepared.payload.revision, updated.revision);
    assert.equal((await call('prepare-job', publish, desktop)).job.id, job.id);

    await assert.rejects(call('claim-job', current, desktop), /任务已开始新的尝试/);
    const next = { ...desktop, sessionId: 'second-session' };
    const currentAttempt = { ...current, attempt: prepared.attempt };
    const reader = { ...desktop, sessionId: 'read-session' };
    const { job: videos } = await call('prepare-job', { accountId, type: 'sync-videos', operationKey: 'sync-after-publish' }, reader);
    const videosIds = { ...ids, jobId: videos.id };
    assert.equal((await call('claim-job', currentAttempt, next)).job.sessionId, next.sessionId);
    assert.equal((await call('claim-job', videosIds, reader)).blockedByStatus, 'running');
    await assert.rejects(call('mark-submitting', current, next), /任务已开始新的尝试/);
    await call('mark-submitting', currentAttempt, next);
    assert.equal((await call('claim-job', videosIds, reader)).blockedByStatus, 'submitting');
    await assert.rejects(call('report-job', { ...receipt, attempt: prepared.attempt }, desktop), /任务不属于当前执行会话/);
    const { job: uncertain } = await call('report-job', { ...currentAttempt, status: 'uncertain', evidence: '点击后页面中断' }, next);
    assert.equal(uncertain.status, 'uncertain');
    assert.equal(uncertain.attempt, 2);
    assert.equal(uncertain.retryableBeforeSubmit, false);
    assert.equal((await request('retry-job', { ...retry, attempt: 2 })).status, 409);

    assert.equal((await call('claim-job', videosIds, reader)).job.status, 'running');
    const { job: otherRead } = await call('prepare-job', { accountId, type: 'sync-videos', operationKey: 'concurrent-read' }, reader);
    assert.equal((await call('claim-job', { ...ids, jobId: otherRead.id }, reader)).blockedByJobId, videos.id);
    await call('report-job', { ...videosIds, status: 'succeeded', evidence: '记录到一条作品',
      videos: [{ remoteId: 'fixture-video', title: '已有作品', status: '已发布' }] }, reader);
    const [video] = (await call('studio-state')).videos;
    const { job: comments } = await call('prepare-job', { accountId, type: 'sync-comments', videoId: video.id,
      operationKey: 'sync-fixture-comments' }, reader);
    const commentsIds = { ...ids, jobId: comments.id };
    assert.equal((await call('claim-job', commentsIds, reader)).job.status, 'running');
    await call('report-job', { ...commentsIds, status: 'succeeded', evidence: '确认没有评论', comments: [] }, reader);

    const { job: reply } = await call('prepare-job', { accountId, type: 'reply', operationKey: 'reply-after-uncertain',
      videoTitle: video.title, targetAuthor: '评论者', targetComment: '原评论', body: '回复' }, next);
    const queued = await call('claim-job', { ...ids, jobId: reply.id }, next);
    assert.equal(queued.job.status, 'prepared');
    assert.equal(queued.blockedByJobId, uncertain.id);
    assert.equal(queued.blockedByStatus, 'uncertain');
    assert.equal(queued.requiresReconciliation, true);
    assert.equal((await call('get-job', { jobId: uncertain.id })).job.status, 'uncertain');

    const verified = { ...ids, jobId: uncertain.id, status: 'reviewing', resultUrl: 'https://channels.weixin.qq.com/platform/post/list',
      evidence: '固定作品回执', platformWorkId: video.remoteId };
    await assert.rejects(call('reconcile-job', verified, executor), /需要桌面浏览器的作品回执/);
    assert.equal((await request('reconcile-job', verified)).status, 403);
    assert.equal((await call('get-job', { jobId: uncertain.id })).job.status, 'uncertain');
    const { job: reviewing } = await call('reconcile-job', verified, desktop);
    assert(reviewing.submittingAt && reviewing.submissionSettledAt);
    assert.equal(reviewing.platformWorkId, video.remoteId);
    await assert.rejects(call('reconcile-job', { ...verified, status: 'published', platformWorkId: 'different-work' }, desktop), /作品回执与此任务不一致/);
    const { job: verifiedPublish } = await call('reconcile-job', { ...verified, status: 'published' }, desktop);
    assert.equal(verifiedPublish.submissionSettledAt, reviewing.submissionSettledAt);
    assert.equal(verifiedPublish.status, 'published');

    assert.equal((await call('claim-job', { ...ids, jobId: reply.id }, next)).job.status, 'running');
    await workbench.dispose();
    workbench = createWorkbench(runtime);
    const { job: interrupted } = await call('get-job', { jobId: reply.id });
    assert.equal(interrupted.status, 'blocked');
    assert.equal(interrupted.retryableBeforeSubmit, true);
    const retryReply = await request('retry-job', { jobId: reply.id, accountId, attempt: 1 });
    assert.equal(retryReply.status, 200);
    const { job: resumed } = await retryReply.json();
    assert.equal(resumed.attempt, 2);
    assert.equal(resumed.status, 'prepared');
    assert.deepEqual(resumed.payload, reply.payload);
  } finally {
    await workbench.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
