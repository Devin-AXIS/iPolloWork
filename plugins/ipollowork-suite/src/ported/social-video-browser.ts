import type { Context } from '@deepseek-ai/cordis'
import { confirmSocialWrite } from './workbench-publish-approval.ts'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { basename } from 'node:path'
import { z } from 'zod'
import { desktopEnterprise, hasSocialVideoDesktopBrowser } from '../host/desktop-enterprise.ts'

export type SocialVideoPlatform = 'douyin-ops' | 'wechat-channels-ops'
export const socialVideoToolName = (platform: SocialVideoPlatform) =>
  platform === 'douyin-ops' ? 'ipollo_douyin_browser' : 'ipollo_wechat_channels_browser'
type Call = (action: string, input?: Record<string, unknown>, options?: { channelsSidebar?: true; approvedVideoReuse?: string }) => Promise<unknown>
export const douyinAccountId = z.union([z.uuid(), z.string().regex(/^[a-f0-9]{32}$/)])
const args = z.object({ accountId: douyinAccountId, jobId: z.uuid(), operation: z.literal('reconcile').optional() }).strict()
const account = z.object({
  id: douyinAccountId, browserProfileId: z.uuid(), webIdentity: z.string().nullish(), channelId: z.string().optional(),
  nickname: z.string().optional(), name: z.string().optional(), nativeChannels: z.boolean().optional(), channelsSidebar: z.literal(true).optional(),
})
const payload = z.object({
  text: z.string().optional(), title: z.string().optional(), assetId: z.uuid().optional(), coverId: z.string().optional(),
  description: z.string().optional(), topics: z.string().optional(), targetUrl: z.string().optional(), itemId: z.string().optional(),
  targetComment: z.string().optional(), targetAuthor: z.string().optional(), content: z.string().optional(),
  originalText: z.string().optional(), author: z.string().optional(), videoId: z.string().optional(), videoTitle: z.string().optional(),
  remoteCommentId: z.string().min(1).max(200).optional(),
  body: z.string().optional(),
  keyword: z.string().optional(), count: z.number().int().min(1).max(20).optional(), itemIds: z.array(z.string()).max(20).optional(),
})
const job = z.object({
  id: z.uuid(), accountId: douyinAccountId, status: z.string(), payload, resultUrl: z.string().optional(),
  type: z.string().optional(), sessionId: z.string().nullable().optional(), transport: z.string().optional(), browserAction: z.string().optional(),
  targetUrl: z.string().optional(), attempt: z.number().int().min(2).optional(),
  platformWorkId: z.string().min(1).max(200).optional(),
  evidence: z.string().nullish(),
  submittingAt: z.string().nullable().optional(), submissionSettledAt: z.string().nullable().optional(),
})
const blocked = z.object({ state: z.literal('blocked'), message: z.string() })
const identity = z.object({ state: z.literal('verified'), account: z.string(), name: z.string().optional() })
const outcome = z.discriminatedUnion('state', [
  blocked, z.object({ state: z.literal('unknown'), message: z.string() }),
  z.object({ state: z.literal('complete'), url: z.url().optional(), phase: z.enum(['published', 'reviewing', 'replied']) }),
])
const reconciled = z.discriminatedUnion('state', [blocked, z.object({ state: z.literal('unknown'), message: z.string() }),
  z.object({ state: z.literal('reconciled'), phase: z.enum(['published', 'reviewing']), platformWorkId: z.string().min(1).max(200),
    account: z.string(), name: z.string().min(1), url: z.literal('https://channels.weixin.qq.com/platform/post/list') }),
])
const synced = z.discriminatedUnion('kind', [
  z.object({ state: z.literal('synced'), kind: z.literal('videos'), records: z.array(z.object({
    remoteId: z.string().min(1).max(200), title: z.string().min(1).max(200), status: z.string().min(1).max(100),
    url: z.string().max(2000).optional(), publishedAt: z.string().max(100).optional(), metrics: z.record(z.string(), z.number().int().nonnegative()).optional(),
  })).max(100), completeSnapshot: z.boolean().optional() }),
  z.object({ state: z.literal('synced'), kind: z.literal('comments'), records: z.array(z.object({
    remoteId: z.string().min(1).max(200), author: z.string().min(1).max(200), body: z.string().min(1).max(4000),
  })).max(100) }),
])
const resultJob = z.object({ job })
const queuedJob = resultJob.extend({ queued: z.boolean().optional(), blockedByJobId: z.uuid().optional(),
  blockedByStatus: z.enum(['running', 'submitting', 'uncertain']).optional(), requiresReconciliation: z.boolean().optional(),
  videoReuse: z.object({ key: z.string().regex(/^[0-9a-f]{64}$/), priorCount: z.number().int().positive() }).optional() })

function channelsQueued(result: z.infer<typeof queuedJob>) {
  const { blockedByJobId, blockedByStatus, requiresReconciliation } = result
  return { status: requiresReconciliation ? 'needs_reconcile' : 'queued', jobId: result.job.id,
    ...(blockedByJobId && { blockedByJobId }), ...(blockedByStatus && { blockedByStatus }),
    requiresReconciliation: requiresReconciliation === true,
    message: requiresReconciliation
      ? '这个账号有可能与本次任务重复的提交，请先在任务记录核对原任务。本次任务仍待执行。'
      : '这个账号有任务正在执行。请等该任务结束后，从运营台再发起本次任务。' }
}
const douyinItems = z.object({ state: z.literal('synced'), items: z.array(z.object({
  title: z.string().min(1).max(2000), link: z.url().optional(), item_id: z.string().optional(), comment_id: z.string().optional(),
  nickname: z.string().optional(), content: z.string().optional(), statistics: z.record(z.string(), z.string()).optional(),
})).max(20) })
const douyinReads = ['list-videos', 'video-data', 'list-comments', 'search-videos']

function commandFor(selected: z.infer<typeof job>, isDouyin: boolean) {
  const data = selected.payload
  if (isDouyin ? selected.browserAction === 'publish-draft' : selected.type === 'publish') {
    if (!data.assetId) throw new Error('发布任务缺少视频素材')
    const text = isDouyin ? (data.text ?? '') : [data.description, data.topics].filter(Boolean).join('\n')
    return { action: 'publish', text, video: data.assetId + '.mp4' }
  }
  if (isDouyin && (selected.browserAction === 'comment-video' || selected.browserAction === 'reply-comment')) {
    const url = data.targetUrl?.startsWith('https://www.douyin.com/video/') ? data.targetUrl
      : /^\d+$/.test(data.itemId || '') ? 'https://www.douyin.com/video/' + data.itemId : undefined
    if (!url || !data.content) throw new Error('抖音评论任务需要明确的作品链接和评论正文')
    const action = selected.browserAction === 'comment-video' ? 'comment' : 'reply'
    return { action, url, text: data.content, ...(action === 'reply' && { author: data.targetAuthor, original: data.targetComment }) }
  }
  if (!isDouyin && selected.type === 'reply' && data.body && data.author && data.originalText)
    return { action: 'reply', text: data.body, author: data.author, original: data.originalText,
      ...(data.remoteCommentId && { remoteCommentId: data.remoteCommentId }) }
  if (!isDouyin && selected.type === 'sync-videos') return { action: 'sync-videos', text: '' }
  if (!isDouyin && selected.type === 'sync-comments' && data.videoId) return { action: 'sync-comments', text: '' }
  if (isDouyin && selected.browserAction && douyinReads.includes(selected.browserAction)) {
    return { action: selected.browserAction, text: '', ...(data.keyword && { keyword: data.keyword }),
      ...(data.count && { count: data.count }), ...(data.itemIds && { itemIds: data.itemIds }),
      ...(selected.browserAction === 'list-comments' && { url: selected.targetUrl, itemId: data.itemId }) }
  }
  throw new Error('该任务缺少在桌面浏览器执行所需的信息')
}

export function socialVideoBrowserTool(ctx: Context, platform: SocialVideoPlatform, lifetime: AbortSignal,
  sessionFor: (exec: ToolExecution) => { id: string; call: Call }, browser = {
    available: () => hasSocialVideoDesktopBrowser(platform),
    request: (value: object, signal: AbortSignal) => desktopEnterprise('social-video-browser', value, signal),
  }) {
  const name = socialVideoToolName(platform)
  const isDouyin = platform === 'douyin-ops'
  const label = isDouyin ? '抖音' : '视频号'
  const inFlight = new Set<string>()
  return defineTool({
    name,
    description: '复用所选' + label + '账号的已登录桌面浏览器执行已保存的任务。传 accountId 和 jobId。' +
      (isDouyin ? '可读作品、作品数据和评论，并搜索作品。' : '可同步作品、读取指定作品的评论，以及使用 operation=reconcile 核对发布结果。') + '发布或回复由用户确认，工具自动写回回执。',
    parameters: { accountId: { type: 'string', required: true }, jobId: { type: 'string', required: true },
      ...(!isDouyin && { operation: { type: 'string' as const, enum: ['reconcile'] } }) },
    output: { schema: { type: 'json' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    timeoutMs: 460_000,
    async execute(raw, exec) {
      if (!browser.available()) throw new Error('当前桌面端没有可用的' + label + '账号浏览器')
      const input = (isDouyin ? args : args.extend({ accountId: z.uuid() })).parse(raw)
      if (isDouyin || input.operation === 'reconcile') return executeJob(input, exec)
      const key = input.accountId + ':' + input.jobId
      if (inFlight.has(key)) return { status: 'running', jobId: input.jobId, message: '本次任务正在处理，请等待原调用结果。' }
      inFlight.add(key)
      try { return await executeJob(input, exec) }
      finally { inFlight.delete(key) }
    },
  })

  async function executeJob(input: z.infer<typeof args>, exec: ToolExecution) {
    const { id, call } = sessionFor(exec)
    const signal = AbortSignal.any([exec.signal, lifetime])
    const readiness = queuedJob.parse(await call('get-job', { jobId: input.jobId }))
    const initial = readiness.job
    const preparedChannelsJob = !isDouyin && initial.status === 'prepared'
    const checking = input.operation === 'reconcile'
    const stoppedBeforeReceipt = ['failed', 'blocked'].includes(initial.status)
    const savedChannelsPublication = !isDouyin && initial.type === 'publish'
      && (stoppedBeforeReceipt || ['submitted', 'reviewing', 'published', 'uncertain'].includes(initial.status))
    if (initial.accountId !== input.accountId
      || (initial.sessionId && initial.sessionId !== id && !preparedChannelsJob && !checking && !savedChannelsPublication))
      throw new Error('任务不属于所选账号或当前会话')
    if (isDouyin && initial.transport !== 'browser') throw new Error('该任务使用官方 API，结果可从原任务读取')
    if (checking) {
      if (isDouyin || initial.type !== 'publish' || !['uncertain', 'submitted', 'reviewing'].includes(initial.status))
        throw new Error('此任务没有待核对的视频号发布记录')
    } else {
      if (savedChannelsPublication) {
        if (stoppedBeforeReceipt) {
          return { status: initial.status, jobId: initial.id,
            message: initial.evidence?.trim().slice(0, 1000) || '这次视频号发布已停止，可在任务记录查看状态。' }
        }
        const message = initial.status === 'published' ? '这版草稿已在视频号发表。'
          : initial.status === 'uncertain' ? '这版草稿已尝试提交，请在任务记录核对发布结果。' : undefined
        return { status: initial.status, jobId: initial.id, ...(message && { message }) }
      }
      if (['succeeded', 'published', 'reviewing', 'replied', 'submitted'].includes(initial.status)) return { status: initial.status, jobId: initial.id }
      if (initial.status !== (isDouyin ? 'pending' : 'prepared')) throw new Error('任务已有执行记录，请先核对原任务')
    }
    if (!isDouyin && !checking && readiness.queued) return channelsQueued(readiness)
    const list = z.object({ accounts: z.array(z.unknown()) }).parse(await call('list-accounts')).accounts
    const saved = account.parse(list.find(item => item && typeof item === 'object' && 'id' in item && item.id === input.accountId))
    const number = isDouyin ? saved.webIdentity : saved.channelId
    if (!number || (!isDouyin && !saved.nativeChannels))
      return { status: 'blocked', jobId: initial.id, message: '请先在账号管理登录所选账号' }
    const bound = { platform, profile: saved.browserProfileId, account: number,
      ...(!isDouyin && saved.channelsSidebar && { channelsSidebar: true }) }
    const run = (command: object) => browser.request({ ...bound, ...command }, signal)
    const rememberIdentity = async (verified: { name?: string | undefined; account: string }) => {
      if (!verified.name) throw new Error('视频号助手未显示账号名称')
      if (verified.account !== number) throw new Error('无法重新核验已保存的视频号账号')
      const refreshed = z.object({ connected: z.boolean(), accountId: z.string().optional() }).parse(await call('observe-browser-session', {
        browserProfileId: saved.browserProfileId, url: 'https://channels.weixin.qq.com/platform/',
        tree: 'StaticText ' + JSON.stringify('视频号名称：' + verified.name) + '\nStaticText ' + JSON.stringify('视频号ID：' + verified.account),
      }, saved.channelsSidebar ? { channelsSidebar: true } : undefined))
      if (!refreshed.connected || refreshed.accountId !== input.accountId) throw new Error('无法重新核验已保存的视频号账号')
    }
    if (checking) {
      const text = [initial.payload.description, initial.payload.topics].filter(Boolean).join('\n')
      const started = Date.parse(initial.submittingAt ?? '')
      const finished = Date.parse(initial.submissionSettledAt ?? '')
      const { platformWorkId } = initial
      if (!platformWorkId && (!text.trim() || !Number.isFinite(started) || !Number.isFinite(finished) || finished < started))
        return { status: 'uncertain', jobId: initial.id, message: '原任务缺少可核对的作品身份或提交时间' }
      const checked = reconciled.parse(await run({ action: 'reconcile-publish', ...(platformWorkId ? { platformWorkId }
        : { text, earliest: Math.floor(started / 1000), latest: Math.floor(Math.min(finished, started + 240_000) / 1000) }) }))
      if (checked.state !== 'reconciled') return { status: checked.state === 'blocked' ? 'blocked' : 'uncertain', jobId: initial.id, message: checked.message }
      await rememberIdentity(checked)
      await call('reconcile-job', { jobId: initial.id, actualChannelId: checked.account, profileId: platform + ':' + saved.browserProfileId,
        status: checked.phase, platformWorkId: checked.platformWorkId, resultUrl: checked.url,
        evidence: checked.phase === 'published' ? '在所选账号作品页核对到已发表的作品' : '在所选账号作品页核对到审核中的作品' })
      return { status: checked.phase, jobId: initial.id }
    }
    const planned = commandFor(initial, isDouyin)
    const reading = planned.action === 'sync-videos' || planned.action === 'sync-comments' || (isDouyin && douyinReads.includes(planned.action))
    const cleanMedia = (filename: string) => {
      const name = basename(filename)
      if (!/^[0-9a-f-]{36}\.(?:mp4|png|jpe?g|webp)$/i.test(name)) throw new Error('插件返回了无效的素材位置')
      return name
    }
    let target: { videoTitle?: string; remoteId?: string } = {}
    if (!isDouyin && (planned.action === 'reply' || planned.action === 'sync-comments')) {
      const state = z.object({ videos: z.array(z.object({ id: z.string(), accountId: z.uuid(), remoteId: z.string(), title: z.string() })) })
        .parse(await call('studio-state', { accountId: input.accountId }))
      const matches = state.videos.filter(item => item.accountId === input.accountId && (initial.payload.videoId
        ? item.id === initial.payload.videoId : item.title === initial.payload.videoTitle))
      if (matches.length !== 1) throw new Error('找不到该视频号评论对应的唯一已同步作品')
      target = { videoTitle: matches[0]!.title, remoteId: matches[0]!.remoteId }
    }
    const verified = z.union([identity, blocked]).parse(await run({ action: 'probe' }))
    if (verified.state === 'blocked') return { status: 'blocked', message: verified.message }
    if (verified.account !== number) throw new Error('实际登录账号与所选账号不一致')
    const actionLabel = planned.action === 'publish' ? '发布作品' : '发送评论'
    const videoReuse = !isDouyin && planned.action === 'publish' ? readiness.videoReuse : undefined
    const details = [label + '账号「' + (saved.nickname || saved.name || number) + '」' + actionLabel,
      videoReuse && initial.payload.title ? '草稿《' + initial.payload.title + '》' : '',
      videoReuse ? '此视频文件曾用于 ' + videoReuse.priorCount + ' 条待核对的发布任务。确认后将用当前草稿的文案另发一条作品。' : '',
      'url' in planned ? planned.url : '', target.videoTitle, 'author' in planned ? planned.author : '',
      'original' in planned ? planned.original : '', planned.text,
      initial.payload.coverId ? '包含草稿已选封面' : ''].filter(Boolean).join('\n')
    if (!reading && !await confirmSocialWrite(ctx, exec, name, label + actionLabel, details, signal, planned.action === 'publish'))
      return { status: 'waiting_approval', jobId: initial.id,
        ...(!isDouyin && planned.action === 'publish' && { message: '本次发布未获确认。请结束本次任务，等待用户重新发起。' }) }
    signal.throwIfAborted()
    if (!isDouyin) await rememberIdentity(verified)
    const profileId = platform + ':' + saved.browserProfileId
    const ids = isDouyin ? { jobId: initial.id, actualProfileId: profileId, actualAccount: verified.account }
      : { jobId: initial.id, profileId, actualChannelId: verified.account, ...(initial.attempt !== undefined && { attempt: initial.attempt }) }
    const claimed = queuedJob.extend({ executionToken: z.string().optional(), mediaPath: z.string().optional(),
      mediaPaths: z.array(z.string()).optional() }).parse(await call(isDouyin ? 'claim-browser-job' : 'claim-job', ids, videoReuse ? { approvedVideoReuse: videoReuse.key } : undefined))
    if (claimed.queued) return isDouyin ? { status: 'queued', jobId: initial.id } : channelsQueued(claimed)
    if (isDouyin && !claimed.executionToken) throw new Error('抖音任务没有返回执行凭证')
    let channelSubmitting = false
    const finish = async (status: 'published' | 'reviewing' | 'replied' | 'failed' | 'uncertain', evidence: string,
      url?: string, retryableBeforeSubmit = false) => {
      if (isDouyin) return call('finish-browser-job', { ...ids, executionToken: claimed.executionToken, evidence,
        outcome: ['failed', 'uncertain'].includes(status) ? status : 'succeeded',
        ...(planned.action === 'publish' && ['published', 'reviewing'].includes(status) && { publicationStatus: status === 'reviewing' ? 'under_review' : 'published' }),
        ...(url && { resultUrl: url }),
      })
      return call('report-job', { ...ids, status: status === 'uncertain' && !channelSubmitting ? 'failed' : status,
        evidence, ...(url && { resultUrl: url }), ...(retryableBeforeSubmit && { retryableBeforeSubmit }) })
    }
    try {
      const command = commandFor(claimed.job, isDouyin)
      if (JSON.stringify(command) !== JSON.stringify(planned) || initial.payload.coverId !== claimed.job.payload.coverId
        || initial.payload.videoId !== claimed.job.payload.videoId || initial.payload.videoTitle !== claimed.job.payload.videoTitle) {
        await finish('failed', '任务内容与已确认的内容不一致')
        return { status: 'blocked', jobId: initial.id }
      }
      if (reading) {
        if (isDouyin) {
          const { text: _text, ...read } = command
          const page = z.union([douyinItems, blocked]).parse(await run(read))
          if (page.state === 'blocked') {
            await finish('failed', page.message)
            return { status: 'failed', jobId: initial.id, message: page.message }
          }
          await call('finish-browser-job', { ...ids, executionToken: claimed.executionToken, outcome: 'succeeded',
            evidence: `从已核验账号的抖音页面读取 ${page.items.length} 条可见记录`, items: page.items })
          return { status: 'succeeded', jobId: initial.id, count: page.items.length }
        }
        const page = z.union([synced, blocked]).parse(await run({ action: planned.action, ...target }))
        if (page.state === 'blocked') {
          await call('report-job', { ...ids, status: 'blocked', evidence: page.message })
          return { status: 'blocked', jobId: initial.id, message: page.message }
        }
        const kind = planned.action === 'sync-videos' ? 'videos' : 'comments'
        if (page.kind !== kind) throw new Error('浏览器返回了其他任务的数据')
        const count = page.records.length
        const completeSnapshot = page.kind === 'videos' && page.completeSnapshot === true
        await call('report-job', { ...ids, status: 'succeeded', [kind]: page.records,
          ...(completeSnapshot && { completeSnapshot }),
          evidence: `从已核验账号的视频号助手读取${completeSnapshot ? '完整列表的' : '可见页面的'} ${count} 条记录` })
        return { status: 'succeeded', jobId: initial.id, count }
      }
      let media = {}
      if (planned.action === 'publish') {
        const path = isDouyin ? claimed.mediaPath : claimed.mediaPaths?.[0]
        if (!path || cleanMedia(path) !== ('video' in planned ? planned.video : '')) throw new Error('领取后的视频与已确认的草稿不一致')
        media = { video: cleanMedia(path) }
        if (initial.payload.coverId) {
          const cover = claimed.mediaPaths?.[1]
          if (!cover || !cleanMedia(cover).startsWith(initial.payload.coverId + '.')) throw new Error('领取后的封面与草稿不一致')
          media = { ...media, cover: cleanMedia(cover) }
        }
      }
      if (!isDouyin) { await call('mark-submitting', ids); channelSubmitting = true }
      const result = outcome.parse(await run({ ...command, ...target, ...media }))
      if (result.state !== 'complete') {
        const status = result.state === 'unknown' ? 'uncertain' : 'failed'
        await finish(status, result.message, undefined, planned.action === 'publish' && result.state === 'blocked')
        return { status, jobId: initial.id, message: result.message }
      }
      const pageEvidence = result.phase === 'replied' ? '在目标页面看到所提交的评论或回复'
        : result.phase === 'reviewing' ? '官方页面显示已投稿或审核中' : '官方页面显示作品发布成功'
      await finish(result.phase, pageEvidence, result.url)
      return { status: result.phase, jobId: initial.id, ...(result.url && { url: result.url }) }
    } catch {
      const status = reading || (!isDouyin && !channelSubmitting) ? 'failed' : 'uncertain'
      const evidence = status === 'failed' ? '账号浏览器或结果保存中断，未提交发布或回复'
        : '执行或结果保存中断，请先在平台核对原任务，避免重复发送'
      await finish(status, evidence).catch(() => {})
      return { status, jobId: initial.id, message: evidence }
    }
  }
}
