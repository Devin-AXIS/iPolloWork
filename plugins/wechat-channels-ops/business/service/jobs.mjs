import { text, now, record, officialUrl } from './validation.mjs';
import { fail } from './media.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

const ACTIVE = ['running', 'submitting'];
const METRICS = ['plays', 'likes', 'comments', 'shares', 'favorites'];
const writeJob = job => job.type === 'publish' || job.type === 'reply';
const normalizeCaption = value => value.normalize('NFC').replace(/\s+/g, '');
const caption = job => normalizeCaption([job.payload.description, job.payload.topics].filter(Boolean).join(' '));
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function checkAttempt(job, attempt) {
  if (job.attempt !== attempt) fail('任务已开始新的尝试，请刷新状态', 'conflict');
}

export class Jobs {
  constructor(store, media) {
    Object.assign(this, { store, media });
    // Restart never repeats an external submission whose outcome is unknown.
    for (const job of store.list('job', null, 1000)) {
      if (!ACTIVE.includes(job.status)) continue;
      const updatedAt = now();
      const beforeSubmit = job.status === 'running';
      const retryable = beforeSubmit && writeJob(job) && store.get('account', job.accountId)?.nativeChannels;
      store.put('job', { ...job, status: beforeSubmit ? 'blocked' : 'uncertain',
        evidence: beforeSubmit ? '执行服务在提交前中断' : '执行服务中断，需核对页面后处理', updatedAt,
        ...(retryable && { retryableBeforeSubmit: true }),
        ...(!beforeSubmit && { submissionSettledAt: updatedAt }) });
    }
  }
  identity(account, input, context) {
    if (input.actualChannelId !== account.channelId || !account.channelId ||
      input.profileId !== `wechat-channels-ops:${account.browserProfileId}`) fail('页面身份或浏览器环境不匹配');
    if (account.status !== 'verified' || !account.verifiedAt ||
      Date.now() - Date.parse(account.verifiedAt) > 15 * 60_000) fail('请重新核验登录身份');
  }
  get(input, context) {
    const job = record(this.store, 'job', input.jobId);
    if (!context.trusted || !context.nativeAutomation || !context.sessionId || job.status !== 'prepared' || !writeJob(job))
      return { job };
    const account = record(this.store, 'account', job.accountId);
    if (!account.nativeChannels) return { job };
    return this.#checkAndClaim(job, account, job.attempt, context, null);
  }
  claim(input, context) {
    const job = record(this.store, 'job', input.jobId), account = record(this.store, 'account', job.accountId);
    if (account.nativeChannels && !context.nativeAutomation) fail('领取此任务需要视频号账号浏览器');
    this.identity(account, input, context);
    return this.#checkAndClaim(job, account, input.attempt, context, input.profileId);
  }
  async #checkAndClaim(job, account, attempt, context, profileId) {
    checkAttempt(job, attempt);
    if (!['prepared', 'blocked'].includes(job.status)) fail('任务不处于待执行状态，不可重复领取');
    if (job.sessionId && job.sessionId !== context.sessionId && !(account.nativeChannels && job.status === 'prepared'))
      fail('任务已绑定其他会话');
    const reading = job.type === 'sync-videos' || job.type === 'sync-comments';
    const accountJobs = () => this.store.list('job', account.id, 1000).filter(other => other.id !== job.id);
    const checked = new Map(), reused = [];
    const description = normalizeCaption(job.payload.description ?? '');
    const queued = blocker => ({ job, queued: true, retryAfterMs: 2000, blockedByJobId: blocker.id,
      blockedByStatus: blocker.status, requiresReconciliation: blocker.status === 'uncertain' });
    const initial = accountJobs();
    const active = initial.find(other => ACTIVE.includes(other.status));
    if (active) return queued(active);
    const unresolved = reading ? [] : initial.filter(other => other.status === 'uncertain');
    let media, fingerprint;
    for (const other of unresolved) {
      if (!account.nativeChannels || job.type !== 'publish' || other.type !== 'publish'
        || job.payload.draftId === other.payload.draftId
        || !caption(job) || !caption(other) || caption(job) === caption(other)) return queued(other);
      let sameVideo = job.payload.assetId === other.payload.assetId;
      if (!sameVideo) {
        try {
          media ??= await this.media.path(job.payload.assetId);
          const prior = await this.media.path(other.payload.assetId);
          if (media.asset.size === prior.asset.size) {
            fingerprint ??= await digest(media.path);
            sameVideo = await digest(prior.path) === fingerprint;
          }
        } catch {
          return queued(other);
        }
      }
      if (sameVideo) {
        const priorDescription = normalizeCaption(other.payload.description ?? '');
        if (!description || !priorDescription || description === priorDescription) return queued(other);
        reused.push(other);
      }
      checked.set(other.id, other.updatedAt);
    }
    const mediaPaths = [];
    for (const id of [job.payload.assetId, job.payload.coverId].filter(Boolean)) mediaPaths.push((await this.media.path(id)).path);
    // Async media checks may yield to another claimant. Recheck atomically.
    return this.store.transaction(() => {
      const current = record(this.store, 'job', job.id);
      checkAttempt(current, attempt);
      if (!['prepared', 'blocked'].includes(current.status)) fail('任务已被领取');
      const blocker = accountJobs().find(other => ACTIVE.includes(other.status) ||
        (!reading && other.status === 'uncertain' && checked.get(other.id) !== other.updatedAt));
      if (blocker) return queued(blocker);
      if (reused.length) {
        const priorJobs = reused.map(other => [other.id, other.updatedAt]).sort();
        const key = createHash('sha256').update(JSON.stringify([current.id, current.attempt, current.payload, priorJobs])).digest('hex');
        if (profileId === null) return { job: current, videoReuse: { key, priorCount: reused.length } };
        if (context.approvedVideoReuse !== key) return queued(reused[0]);
      }
      if (profileId === null) return { job: current };
      const claimed = this.store.put('job', { ...job, status: 'running', sessionId: context.sessionId, updatedAt: now() });
      return { job: claimed, mediaPaths, profileId };
    });
  }
  owned(input, context) {
    const job = record(this.store, 'job', input.jobId);
    if (job.sessionId !== context.sessionId) fail('任务不属于当前执行会话');
    checkAttempt(job, input.attempt);
    this.identity(record(this.store, 'account', job.accountId), input, context);
    return job;
  }
  markSubmitting(input, context) {
    const job = this.owned(input, context);
    if (!writeJob(job) || job.status !== 'running') fail('任务不能进入提交状态');
    const submittingAt = now();
    return { job: this.store.put('job', { ...job, status: 'submitting', submittingAt, updatedAt: submittingAt }) };
  }
  observations(job, input) {
    const key = job.type === 'sync-videos' ? 'videos' : 'comments';
    const entries = input[key];
    if (!Array.isArray(entries) || entries.length > 100) fail('每次最多同步 100 条可见记录');
    const syncedAt = now();
    const records = entries.map(entry => {
      if (!entry || typeof entry !== 'object') fail('平台记录无效');
      const remoteId = text(entry.remoteId, '平台记录 ID', 200);
      const id = key === 'comments' ? `${job.payload.videoId}:${remoteId}` : `${job.accountId}:${remoteId}`;
      if (key === 'comments') return { id, accountId: job.accountId, remoteId,
        videoId: job.payload.videoId, author: text(entry.author, '评论作者', 200),
        body: text(entry.body, '评论正文', 4000), syncedAt, syncJobId: job.id };
      const metrics = {};
      for (const name of METRICS) {
        const value = entry.metrics?.[name];
        if (value != null && (!Number.isSafeInteger(value) || value < 0)) fail('作品指标必须为非负整数或空值');
        metrics[name] = value ?? null;
      }
      return { id, accountId: job.accountId, remoteId, title: text(entry.title, '作品标题', 200),
        status: text(entry.status, '平台作品状态', 100), url: entry.url ? officialUrl(entry.url) : '',
        publishedAt: text(entry.publishedAt ?? '', '平台发布时间', 100, false), metrics, syncedAt };
    });
    return { kind: key === 'videos' ? 'video' : 'comment', records, syncedAt };
  }
  report(input, context) {
    const job = record(this.store, 'job', input.jobId), evidence = text(input.evidence, '页面结果依据', 4000);
    if (job.sessionId !== context.sessionId) fail('任务不属于当前执行会话');
    checkAttempt(job, input.attempt);
    // Lost login/network must still be reportable after the one permitted click.
    if (!['uncertain', 'blocked', 'failed'].includes(input.status)) this.owned(input, context);
    if (!['running', 'submitting'].includes(job.status)) fail('此任务已结束或需要核对，不可重复回写');
    const writing = writeJob(job);
    const allowed = job.status === 'submitting' ? ['submitted', 'reviewing', 'published', 'replied', 'uncertain', 'failed']
      : writing ? ['blocked', 'failed'] : ['succeeded', 'blocked', 'failed'];
    if (!allowed.includes(input.status) || (input.status === 'replied' && job.type !== 'reply') ||
      (['submitted', 'reviewing', 'published'].includes(input.status) && job.type !== 'publish')) fail('任务结果与当前阶段不匹配');
    const retryable = input.retryableBeforeSubmit === true;
    if (retryable && (!context.desktopReceipt || !context.nativeAutomation || job.type !== 'publish' ||
      job.status !== 'submitting' || input.status !== 'failed')) fail('重试依据必须来自视频号桌面浏览器', 'forbidden');
    const completeSnapshot = input.completeSnapshot === true;
    if (completeSnapshot && (!context.desktopReceipt || !context.nativeAutomation || job.type !== 'sync-videos' ||
      input.status !== 'succeeded')) fail('完整作品列表必须由账号桌面浏览器核对', 'forbidden');
    const observations = input.status === 'succeeded' ? this.observations(job, input) : null;
    const resultUrl = input.resultUrl ? officialUrl(input.resultUrl) : '';
    if (['published', 'replied'].includes(input.status) && !resultUrl) fail('成功结果需要平台页面地址');
    return this.store.transaction(() => {
      if (observations) {
        const seen = new Set(observations.records.map(item => item.id));
        if (seen.size !== observations.records.length) fail('平台返回了重复记录');
        if (completeSnapshot) this.store.removeUnobservedVideos(job.accountId, [...seen]);
        const additions = observations.records.filter(item => !this.store.get(observations.kind, item.id)).length;
        if (this.store.count(observations.kind) + additions > 1000) fail('平台记录已达到本地上限');
        for (const item of observations.records) {
          const prior = this.store.get(observations.kind, item.id);
          this.store.put(observations.kind, { ...prior, ...item });
        }
        if (job.type === 'sync-comments') {
          const video = record(this.store, 'video', job.payload.videoId, job.accountId);
          this.store.put('video', { ...video, commentsSyncJobId: job.id, commentsSyncedAt: observations.syncedAt,
            observedCommentCount: observations.records.length });
        }
        const account = record(this.store, 'account', job.accountId);
        this.store.put('account', { ...account,
          [job.type === 'sync-videos' ? 'videosSyncedAt' : 'commentsSyncedAt']: observations.syncedAt });
      }
      const updatedAt = now();
      return { job: this.store.put('job', { ...job, status: input.status, evidence, resultUrl,
        ...(retryable && { retryableBeforeSubmit: true }),
        ...(job.status === 'submitting' && { submissionSettledAt: updatedAt }),
        observedCount: observations?.records.length ?? null, updatedAt }) };
    });
  }
  retry(input) {
    const accountId = text(input.accountId, '账号', 100);
    return this.store.transaction(() => {
      const job = record(this.store, 'job', input.jobId, accountId);
      const attempt = job.attempt ?? 1;
      const recoverable = job.type === 'publish' && job.status === 'failed' || writeJob(job) && job.status === 'blocked';
      if (!recoverable || job.retryableBeforeSubmit !== true || attempt !== input.attempt)
        fail('此任务无法重试，请刷新并核对任务状态', 'conflict');
      if (job.type === 'publish') {
        const draft = record(this.store, 'draft', job.payload.draftId, accountId);
        if (draft.revision !== job.payload.revision) fail('草稿已更新，请从草稿重新发起发布', 'conflict');
      }
      return { job: this.store.put('job', { ...job, status: 'prepared', attempt: attempt + 1,
        retryableBeforeSubmit: false, sessionId: null, evidence: '', resultUrl: '',
        submittingAt: null, submissionSettledAt: null, updatedAt: now() }) };
    });
  }
  reconcile(input, context) {
    const job = record(this.store, 'job', input.jobId);
    const account = record(this.store, 'account', job.accountId);
    this.identity(account, input, context);
    if (!['uncertain', 'blocked', 'submitted', 'reviewing'].includes(job.status)) fail('任务不需要核对');
    const status = text(input.status, '核对结果');
    const successes = job.type === 'publish' ? ['published', 'reviewing'] : job.type === 'reply' ? ['replied'] : [];
    if (!['failed', ...successes].includes(status)) fail('核对结果无效');
    let platformWorkId;
    if (account.nativeChannels) {
      if (!context.desktopReceipt || !context.nativeAutomation || job.type !== 'publish' || !successes.includes(status) || job.status === 'blocked')
        fail('视频号原生账号的核对结果需要桌面浏览器的作品回执', 'forbidden');
      platformWorkId = text(input.platformWorkId, '平台作品 ID', 200);
      if (job.platformWorkId && job.platformWorkId !== platformWorkId) fail('作品回执与此任务不一致', 'conflict');
      if (this.store.list('job', account.id, 1000).some(other => other.id !== job.id && other.platformWorkId === platformWorkId))
        fail('该作品已经关联其他任务', 'conflict');
    }
    const resultUrl = input.resultUrl ? officialUrl(input.resultUrl) : '';
    if (successes.includes(status) && !resultUrl) fail('平台结果需要页面地址');
    return { job: this.store.put('job', { ...job, status, resultUrl,
      ...(platformWorkId && { platformWorkId }),
      evidence: text(input.evidence, '核对依据', 4000), reconciledBy: context.sessionId, updatedAt: now() }) };
  }
}
