import { randomUUID } from 'node:crypto';
import { Media, fail } from './media.mjs';
import { Jobs } from './jobs.mjs';
import { now, text, record } from './validation.mjs';
import { officialUrl } from './validation.mjs';

const channelIdLabel = /^视频号\s*ID/i;
const channelNameLabel = /^(?:视频号(?:名称|昵称)|账号名称|帐号名称|账户名称)(?:\s*[:：]|$)/;
const pageHeadings = new Set(['视频号助手', '首页', '账号信息', '帐号信息', '账号设置', '帐号设置', '账号管理', '设置']);

function identityField(entries, index, label) {
  const inline = entries[index]?.value.replace(label, '').replace(/^\s*[:：]\s*/, '').trim();
  if (inline) return inline;
  const next = entries[index + 1]?.value;
  return /^[:：]$/.test(next ?? '') ? entries[index + 2]?.value : next;
}

export class Operations {
  constructor({ store, dataDir, workspaceRoot }) {
    this.store = store;
    this.media = new Media(store, dataDir, workspaceRoot);
    this.jobs = new Jobs(store, this.media);
  }
  listAccounts() {
    const accounts = this.store.list('account', null, 50);
    const isEmptyScan = account => account.autoNamed && !account.channelId && !account.verifiedAt
      && !account.positioning && !account.audience && !account.tone && !this.store.hasAccountRecords(account.id);
    const emptyScans = accounts.filter(isEmptyScan);
    const pending = emptyScans.find(account => account.status !== 'conflict');
    const hidden = new Set(emptyScans.filter(account => account !== pending).map(account => account.id));
    return accounts.filter(account => !hidden.has(account.id));
  }
  state(scope) {
    const accounts = this.listAccounts();
    const selected = scope && (scope.accountId ? accounts.find(account => account.id === scope.accountId) : accounts[0]);
    const list = kind => scope && !selected ? [] : this.store.list(kind, selected?.id);
    const videos = list('video');
    const video = scope && (videos.find(item => item.id === scope.videoId)
      ?? (videos.length === 1 ? videos[0] : undefined));
    const comments = scope ? (video ? this.store.videoComments(selected.id, video.id, video.commentsSyncJobId) : [])
      : this.store.list('comment');
    return { accounts, drafts: list('draft'), assets: this.store.list('asset'), jobs: list('job'), videos, comments,
      ...(scope && { selectedAccountId: selected?.id ?? '' }), localOnly: true, limit: 100 };
  }
  saveAccount(input) {
    const prior = input.id ? record(this.store, 'account', input.id) : null;
    if (!prior && this.store.count('account') >= 50) fail('最多管理 50 个账号');
    const channelId = text(input.channelId ?? prior?.channelId ?? '', '视频号 ID', 100, false);
    if (prior?.verifiedAt && channelId !== prior.channelId) fail('已核验账号的身份不能修改，请另建账号');
    const account = { ...prior, id: prior?.id || randomUUID(), browserProfileId: prior?.browserProfileId || randomUUID(),
      name: text(input.name, '账号名称', 60), channelId,
      positioning: text(input.positioning ?? '', '账号定位', 1000, false),
      audience: text(input.audience ?? '', '目标受众', 500, false),
      tone: text(input.tone ?? '', '表达风格', 500, false),
      autoNamed: false, status: prior?.status || 'unverified', verifiedAt: prior?.verifiedAt || null,
      observedName: prior?.observedName || '', createdAt: prior?.createdAt || now(), updatedAt: now() };
    return { account: this.store.put('account', account) };
  }
  connectAccount(input) {
    const prior = input.accountId ? record(this.store, 'account', input.accountId)
      : this.store.list('account', null, 50).find(item => item.autoNamed && !item.channelId && item.status !== 'conflict');
    if (!prior && this.store.count('account') >= 50) fail('最多管理 50 个账号');
    const account = this.store.put('account', { ...prior, id: prior?.id || randomUUID(),
      browserProfileId: prior?.browserProfileId || randomUUID(), name: prior?.name || '等待扫码连接',
      channelId: prior?.channelId || '', positioning: prior?.positioning || '', audience: prior?.audience || '',
      tone: prior?.tone || '', autoNamed: prior ? Boolean(prior.autoNamed) : true, status: 'connecting',
      verifiedAt: prior?.verifiedAt || null, observedName: prior?.observedName || '',
      connectionError: '', connectionStartedAt: now(), createdAt: prior?.createdAt || now(), updatedAt: now() });
    return { account, url: 'https://channels.weixin.qq.com/login.html', browserProfileId: account.browserProfileId };
  }
  observeBrowserSession(input, context) {
    const url = new URL(officialUrl(input.url));
    if (url.origin !== 'https://channels.weixin.qq.com') return { connected: false };
    const browserProfileId = text(input.browserProfileId, '浏览器环境', 36);
    const account = this.store.list('account', null, 50).find(item => item.browserProfileId === browserProfileId);
    if (!account) return { connected: false };
    if ((account.nativeChannels && !context.nativeChannels) || (account.channelsSidebar && !context.channelsSidebar)) {
      return { connected: false, accountId: account.id };
    }
    if (url.pathname === '/login.html' || url.pathname.startsWith('/platform/login')) {
      // A first visit to the new partition does not invalidate an existing WebView login.
      if (account.status === 'verified' && !!account.channelsSidebar === !!context.channelsSidebar)
        this.store.put('account', { ...account, status: 'expired', verifiedAt: null,
        verifiedSessionId: null, connectionError: '视频号登录已失效，请重新扫码登录', updatedAt: now() });
      return { connected: false, accountId: account.id };
    }
    if (!/^\/platform(?:\/home)?\/?$/.test(url.pathname)) return { connected: false };
    const tree = text(input.tree, '页面内容', 100_000);
    const entries = [...tree.matchAll(/\b(StaticText|heading)\s+("(?:[^"\\]|\\.)*")/g)].map(match => {
      try { return { role: match[1], value: JSON.parse(match[2]).trim() }; } catch { return null; }
    }).filter(Boolean);
    const marker = entries.findIndex(entry => channelIdLabel.test(entry.value));
    if (marker < 0) return { connected: false, accountId: account.id };
    const actualChannelId = identityField(entries, marker, channelIdLabel);
    if (!actualChannelId || !/^\S{1,100}$/.test(actualChannelId)
      || channelNameLabel.test(actualChannelId) || channelIdLabel.test(actualChannelId) || pageHeadings.has(actualChannelId))
      return { connected: false, accountId: account.id };
    const nameMarker = entries.findIndex((entry, index) => Math.abs(index - marker) <= 8 && channelNameLabel.test(entry.value));
    const heading = [...entries.slice(0, marker)].reverse()
      .find(entry => entry.role === 'heading' && entry.value && !pageHeadings.has(entry.value));
    const actualName = (nameMarker >= 0 ? identityField(entries, nameMarker, channelNameLabel) : undefined) ?? heading?.value;
    if (!actualName || actualName.length > 100 || pageHeadings.has(actualName)
      || channelIdLabel.test(actualName) || channelNameLabel.test(actualName))
      return { connected: false, accountId: account.id };
    const duplicate = this.store.list('account', null, 50).find(item => item.id !== account.id && item.channelId === actualChannelId);
    if (duplicate) {
      this.store.put('account', { ...account, status: 'conflict', connectionError: '这个视频号已经添加过了', updatedAt: now() });
      return { connected: false, accountId: duplicate.id, reason: 'duplicate' };
    }
    if (account.channelId && account.channelId !== actualChannelId) {
      this.store.put('account', { ...account, status: 'mismatch', connectionError: '扫码登录的视频号与当前账号不一致', updatedAt: now() });
      return { connected: false, accountId: account.id, reason: 'identity_mismatch' };
    }
    const observedName = text(actualName, '页面账号名称', 100);
    const saved = this.store.put('account', { ...account, name: account.autoNamed ? observedName : account.name,
      autoNamed: false, channelId: actualChannelId, observedName, status: 'verified', verifiedAt: now(),
      verifiedSessionId: context.sessionId, connectionError: '', updatedAt: now(),
      ...(context.nativeChannels && { nativeChannels: true, ...(context.channelsSidebar && { channelsSidebar: true }) }) });
    return { connected: true, accountId: saved.id };
  }
  verifyAccount(input, context) {
    const account = record(this.store, 'account', input.accountId);
    if (account.nativeChannels) fail('请在运营台打开该账号的内置视频号后台');
    if (input.profileId !== `wechat-channels-ops:${account.browserProfileId}`) fail('浏览器环境不属于当前账号');
    const channelId = text(input.actualChannelId, '页面视频号 ID', 100);
    if (account.channelId && account.channelId !== channelId) fail('页面视频号与预期账号不一致');
    text(input.evidence, '身份核验依据', 2000);
    officialUrl(input.sourceUrl);
    const observedName = text(input.actualName, '页面账号名称', 100);
    return { account: this.store.put('account', { ...account, name: account.autoNamed ? observedName : account.name,
      autoNamed: false, channelId, observedName, status: 'verified', verifiedAt: now(), connectionError: '',
      verifiedSessionId: context.sessionId, updatedAt: now() }) };
  }
  saveDraft(input) {
    const account = record(this.store, 'account', input.accountId);
    const prior = input.id ? record(this.store, 'draft', input.id, account.id) : null;
    const data = { accountId: account.id, title: text(input.title, '内部标题', 100),
      description: text(input.description ?? '', '视频描述', 2000, false),
      topics: text(input.topics ?? '', '话题', 500, false),
      assetId: text(input.assetId ?? '', '视频素材', 100, false),
      coverId: text(input.coverId ?? '', '封面素材', 100, false) };
    if (data.assetId && record(this.store, 'asset', data.assetId).kind !== 'video') fail('请选择视频素材');
    if (data.coverId && record(this.store, 'asset', data.coverId).kind !== 'image') fail('请选择图片封面');
    const operationKey = input.runKey ? text(input.runKey, '日程标识', 700) : null;
    const existing = operationKey && this.store.byOperation('draft', account.id, operationKey);
    if (existing && existing.id !== prior?.id) return { draft: existing, reused: true };
    if (!prior && this.store.count('draft') >= 1000) fail('草稿数量已达本地上限');
    const changed = !prior || Object.entries(data).some(([key, value]) => prior[key] !== value);
    const draft = { ...data, id: prior?.id || randomUUID(), revision: (prior?.revision || 0) + Number(changed),
      operationKey: prior?.operationKey || operationKey, createdAt: prior?.createdAt || now(), updatedAt: now() };
    return { draft: this.store.put('draft', draft) };
  }
  async prepareJob(input, context = {}) {
    const account = record(this.store, 'account', input.accountId);
    if (account.nativeChannels && !context.nativeAutomation)
      fail('当前会话没有该账号的 AI 浏览器工具。请在支持视频号 AI 操作的 iPolloWork Windows 桌面端运行。', 'native_browser_unavailable');
    if (!['publish', 'sync-videos', 'sync-comments', 'reply'].includes(input.type)) fail('任务类型无效');
    const operationKey = text(input.operationKey, '操作标识', 700);
    let payload;
    if (input.type === 'publish') {
      const draft = record(this.store, 'draft', input.draftId, account.id);
      if (!draft.assetId) fail('请先为草稿选择视频');
      await this.media.path(draft.assetId);
      if (draft.coverId) await this.media.path(draft.coverId);
      payload = { draftId: draft.id, revision: draft.revision, title: draft.title, description: draft.description,
        topics: draft.topics, assetId: draft.assetId, coverId: draft.coverId };
    } else if (input.type === 'reply') {
      const body = text(input.body, '回复内容', 1000);
      if (input.commentId || !account.nativeChannels || !context.nativeAutomation) {
        const comment = record(this.store, 'comment', input.commentId, account.id);
        const remoteCommentId = text(comment.remoteId ?? '', '平台评论 ID', 200, false);
        payload = { commentId: comment.id, videoId: comment.videoId, author: comment.author, originalText: comment.body, body,
          ...(remoteCommentId && { remoteCommentId }) };
      } else {
        payload = { videoTitle: text(input.videoTitle, '目标作品标题或描述', 300),
          author: text(input.targetAuthor, '评论作者', 200), originalText: text(input.targetComment, '原评论全文', 2000), body };
      }
    } else {
      payload = input.type === 'sync-comments' ? { videoId: record(this.store, 'video', input.videoId, account.id).id } : {};
    }
    return this.store.transaction(() => {
      const existing = this.store.byOperation('job', account.id, operationKey);
      if (existing) {
        const previous = JSON.stringify(existing.payload);
        const { remoteCommentId, ...previousFormat } = payload;
        const legacyReply = input.type === 'reply' && remoteCommentId && !Object.hasOwn(existing.payload, 'remoteCommentId')
          && previous === JSON.stringify(previousFormat);
        if (existing.type !== input.type || (previous !== JSON.stringify(payload) && !legacyReply))
          fail('同一操作标识已绑定其他内容，请核对原任务', 'conflict');
        return { job: existing, reused: true };
      }
      const jobs = this.store.list('job', account.id, 1000);
      const duplicate = input.type === 'publish' && jobs.find(job => job.type === 'publish' &&
        job.payload.draftId === payload.draftId && job.payload.revision === payload.revision && job.status !== 'cancelled');
      if (duplicate) return { job: duplicate, reused: true };
      if (this.store.count('job') >= 1000) fail('任务数量已达本地上限');
      return { job: this.store.put('job', { id: randomUUID(), accountId: account.id, type: input.type,
        operationKey, payload, status: 'prepared', sessionId: account.nativeChannels ? null : context.sessionId || null,
        createdAt: now(), updatedAt: now(), evidence: '', resultUrl: '' }) };
    });
  }
  async action(name, input = {}, context = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('操作参数无效');
    const executorOnly = ['observe-browser-session', 'verify-account', 'claim-job', 'mark-submitting', 'report-job', 'reconcile-job'];
    if (executorOnly.includes(name) && (!context.trusted || !context.sessionId)) fail('此操作需要主软件会话执行', 'host_required');
    switch (name) {
      case 'studio-state': {
        if (input.accountId === undefined) {
          if (input.videoId !== undefined) fail('指定作品前请先选择账号');
          return this.state();
        }
        const accountId = record(this.store, 'account', input.accountId).id;
        const videoId = input.videoId === undefined ? undefined : record(this.store, 'video', input.videoId, accountId).id;
        return this.state({ accountId, videoId });
      }
      case 'list-accounts': return { accounts: this.listAccounts() };
      case 'save-account': return this.saveAccount(input);
      case 'connect-account': return this.connectAccount(input);
      case 'observe-browser-session': return this.observeBrowserSession(input, context);
      case 'verify-account': return this.verifyAccount(input, context);
      case 'save-draft': return this.saveDraft(input);
      case 'import-media': return { asset: await this.media.import(input.sourcePath) };
      case 'prepare-job': return this.prepareJob(input, context);
      case 'get-job': return this.jobs.get(input, context);
      case 'retry-job': {
        if (!context.workbenchOwner) fail('请在视频号运营台重新发起发布', 'forbidden');
        return this.jobs.retry(input);
      }
      case 'cancel-job': {
        const job = record(this.store, 'job', input.jobId);
        if (job.status !== 'prepared') fail('只能取消尚未执行的任务');
        return { job: this.store.put('job', { ...job, status: 'cancelled', cancelledOperationKey: job.operationKey,
          operationKey: null, updatedAt: now() }) };
      }
      case 'browser-target': {
        const account = record(this.store, 'account', input.accountId);
        if (account.nativeChannels) fail('请在运营台打开该账号的内置视频号后台');
        return { url: 'https://channels.weixin.qq.com/platform/', browserProfileId: account.browserProfileId,
          profileId: `wechat-channels-ops:${account.browserProfileId}`, accountId: account.id };
      }
      case 'claim-job': return this.jobs.claim(input, context);
      case 'mark-submitting': return this.jobs.markSubmitting(input, context);
      case 'report-job': return this.jobs.report(input, context);
      case 'reconcile-job': return this.jobs.reconcile(input, context);
      default: fail('没有找到此操作', 'not_found');
    }
  }
}
