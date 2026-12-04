import type { Context } from '@deepseek-ai/cordis'
import { confirmSocialWrite } from './workbench-publish-approval.ts'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { basename } from 'node:path'
import { z } from 'zod'
import { desktopEnterprise, hasXiaohongshuDesktopBrowser } from '../host/desktop-enterprise.ts'

const desktop = {
  available: hasXiaohongshuDesktopBrowser,
  request: (value: object, signal: AbortSignal) => desktopEnterprise('xiaohongshu-browser', value, signal),
}
const toolName = 'ipollo_xiaohongshu_browser'
const accountId = z.number().int().positive()
const searchId = z.string().regex(/^(?:[a-f0-9-]{36}|run_[a-f0-9]{64})$/i)
const args = z.discriminatedUnion('action', [
  z.object({ action: z.literal('analytics'), accountId }).strict(),
  z.object({ action: z.literal('search'), accountId, searchId }).strict(),
  z.object({ action: z.literal('sync-comments'), accountId }).strict(),
  z.object({ action: z.literal('execute'), accountId, jobId: z.uuid() }).strict(),
])
const remoteCommentId = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/)
const inboxInteractionId = z.string().regex(/^inbox_[a-f0-9]{64}$/)
const sort = z.enum(['general', 'newest', 'likes', 'comments', 'collections'])
const account = z.object({ id: accountId, enabled: z.boolean(), handle: z.string().min(1), expectedProfileId: z.string().min(1),
  browserProfileId: z.string().regex(/^xiaohongshu-ops:[a-f0-9-]{36}$/i).transform(value => value.slice('xiaohongshu-ops:'.length)).pipe(z.uuid()) })
const job = z.object({
  id: z.uuid(), accountId, status: z.string(), workerThreadId: z.string().nullable(), attempts: z.number(),
  type: z.enum(['publish_note', 'create_comment', 'reply_comment']),
  payload: z.object({ mediaKind: z.enum(['image', 'video']).optional(), mediaPaths: z.array(z.string()).optional(),
    title: z.string().optional(), body: z.string().optional(), topics: z.array(z.string()).optional(),
    targetUrl: z.string().optional(), commentBody: z.string().optional(), targetCommentId: remoteCommentId.optional(),
    targetAuthor: z.string().min(1).max(200).optional(), targetCommentText: z.string().min(1).max(4000).optional(),
    evidence: z.object({ sessionExecution: z.literal(true), inboxInteractionId: inboxInteractionId.optional() }) }),
  resultUrl: z.string().nullish(), error: z.string().nullish(),
})
const identity = z.object({ state: z.literal('verified'), actualAccount: z.string(), actualProfileId: z.string() })
const blocked = z.object({ state: z.literal('blocked'), message: z.string() })
const commentsResult = identity.extend({ state: z.literal('comments'),
  comments: z.array(z.object({ remoteCommentId, remoteAuthor: z.string().min(1).max(200), body: z.string().min(1).max(4000),
    targetUrl: z.url().max(2000) })).max(100) })
const xhsReviewReceipt = '已在小红书创作服务平台核对到笔记，当前审核中。'
const receipt = z.discriminatedUnion('state', [
  blocked, z.object({ state: z.literal('unknown'), message: z.string() }), z.object({ state: z.literal('complete'), url: z.url() }),
  z.object({ state: z.literal('reviewing') }),
])
const searchResults = z.discriminatedUnion('state', [
  blocked, z.object({ state: z.literal('found'), results: z.array(z.object({
    url: z.url(), title: z.string().min(1).max(300), author: z.string().max(200), excerpt: z.literal(''),
    publishedAt: z.null(), likes: z.null(), comments: z.null(), collections: z.null(),
  })).max(100) }),
])
const metric = z.number().int().nonnegative().nullable()
const analyticsResult = z.object({ state: z.literal('analytics'), actualAccount: z.string(), actualProfileId: z.string(),
  followers: metric, likes: metric, collections: metric,
  worksObserved: z.boolean().optional(),
  articles: z.array(z.object({ title: z.string().min(1).max(200), url: z.string().max(2000), views: metric,
    likes: metric, collections: metric, comments: metric })).max(200),
})
const quoted = (value: string | number | null) => value == null ? '' : '"' + String(value).replace(/"/g, '""') + '"'

type Call = (action: string, input?: Record<string, unknown>) => Promise<unknown>
type Session = { id: string; call: Call }

function describeJob(pending: z.infer<typeof job>, name: string) {
  if (pending.type === 'publish_note') {
    if (!pending.payload.title || !pending.payload.body || !pending.payload.mediaPaths?.length) throw new Error('发布任务缺少文案或素材')
    const { title, body, mediaPaths, topics = [], mediaKind = 'image' } = pending.payload
    return {
      action: { action: 'publish', jobId: pending.id, kind: mediaKind, title, body, topics, files: mediaPaths.map(path => basename(path)) },
      reason: '发布小红书笔记',
      detail: ['账号「' + name + '」发布「' + title + '」', body, topics.map(topic => '#' + topic).join(' '), '素材 ' + mediaPaths.length + ' 项'].join('\n'),
    }
  }
  if (!pending.payload.targetUrl || !pending.payload.commentBody) throw new Error('评论任务缺少目标或正文')
  if (pending.type === 'reply_comment') {
    const { targetUrl: url, commentBody: body, targetCommentId, targetAuthor, targetCommentText } = pending.payload
    if (!pending.payload.evidence.inboxInteractionId || !targetCommentId || !targetAuthor || !targetCommentText)
      throw new Error('回复任务缺少已同步的原评论')
    return {
      action: { action: 'reply', url, body, targetCommentId, targetAuthor, targetCommentText },
      reason: '回复小红书评论',
      detail: ['账号「' + name + '」回复「' + targetAuthor + '」的评论', targetCommentText, url, body].join('\n'),
    }
  }
  return {
    action: { action: 'comment', url: pending.payload.targetUrl, body: pending.payload.commentBody },
    reason: '发送小红书评论',
    detail: ['账号「' + name + '」评论这条帖子', pending.payload.targetUrl, pending.payload.commentBody].join('\n'),
  }
}

/** The desktop returns only verified identity, visible post cards, or an operation receipt. */
export function xiaohongshuBrowserTool(ctx: Context, lifetime: AbortSignal, sessionFor: (exec: ToolExecution) => Session,
  browser = desktop) {
  return defineTool({
    name: toolName,
    description: '通过已登录的小红书账号浏览器读取帖子、数据和收到的评论，或执行当前会话已锁定的发布/评论任务。analytics 和 sync-comments 传 accountId，search 传 accountId/searchId，execute 传 accountId/jobId。按账号验证后执行，回执自动写回。',
    parameters: { action: { type: 'string', enum: ['analytics', 'search', 'sync-comments', 'execute'], required: true },
      accountId: { type: 'integer', required: true }, searchId: { type: 'string' }, jobId: { type: 'string' } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    timeoutMs: 210_000,
    async execute(raw, exec) {
      if (!browser.available()) throw new Error('当前会话没有桌面账号浏览器，请在 iPolloWork 桌面版打开运营台')
      const input = args.parse(raw)
      const { id, call } = sessionFor(exec)
      const signal = AbortSignal.any([exec.signal, lifetime])
      const available = z.object({ accounts: z.array(z.unknown()) }).parse(await call('list-accounts')).accounts
      const selected = account.safeParse(available.find(item => item !== null && typeof item === 'object' && 'id' in item && item.id === input.accountId))
      if (!selected.success || !selected.data.enabled) throw new Error('请从运营台选择已登录并启用的小红书账号')
      const bound = { profile: selected.data.browserProfileId, name: selected.data.handle, number: selected.data.expectedProfileId }
      const run = (command: object) => browser.request({ ...bound, ...command }, signal)

      if (input.action === 'analytics') {
        const prepared = z.object({ job: z.object({ id: z.uuid(), status: z.string() }) })
          .parse(await call('prepare-analytics-sync', { accountId: input.accountId })).job
        if (prepared.status === 'running') return { status: 'running', jobId: prepared.id }
        const jobId = prepared.id
        await call('claim-job', { jobId, accountId: input.accountId })
        try {
          const result = z.union([analyticsResult, blocked]).parse(await run({ action: 'analytics' }))
          if (result.state === 'blocked') {
            await call('block-job', { jobId, code: 'analytics_unavailable', message: result.message })
            return { status: 'blocked', jobId, message: result.message }
          }
          if (result.actualProfileId !== bound.number || result.actualAccount.trim().toLowerCase() !== bound.name.trim().toLowerCase())
            throw new Error('同步数据的网页账号与所选账号不一致')
          const rows = [['账号', result.actualProfileId, '', '', result.followers, '', result.likes, result.collections, ''],
            ...result.articles.map(row => ['文章', result.actualProfileId, row.title, row.url, '', row.views, row.likes, row.collections, row.comments])]
          const analyticsCsv = ['类型,小红书号,标题,链接,粉丝数,阅读量,点赞数,收藏数,评论数', ...rows.map(row => row.map(quoted).join(','))].join('\n')
          await call('complete-job', { jobId, actualAccount: result.actualAccount, actualProfileId: result.actualProfileId,
            resultUrl: 'https://creator.xiaohongshu.com/new/home', analyticsCsv,
            ...(result.worksObserved === true && { analyticsWorksObserved: true }) })
          return { status: 'succeeded', jobId, ...(result.worksObserved !== undefined && { worksObserved: result.worksObserved }),
            ...(result.worksObserved !== false && { articleCount: result.articles.length }) }
        } catch {
          const message = '数据读取或保存失败，请检查所选账号的登录及数据页'
          await call('fail-job', { jobId, code: 'analytics_failed', message }).catch(() => {})
          return { status: 'failed', jobId, message }
        }
      }

      if (input.action === 'search') {
        const state = z.object({ searches: z.array(z.object({ id: z.string(), query: z.string(), sort })) })
          .parse(await call('studio-state', { accountId: input.accountId, searchId: input.searchId }))
        const search = state.searches.find(item => item.id === input.searchId)
        if (!search) throw new Error('找不到当前账号的搜索记录')
        const result = searchResults.parse(await run({ action: 'search', keyword: search.query, sort: search.sort }))
        if (result.state === 'blocked') {
          await call('set-search-error', { accountId: input.accountId, searchId: input.searchId, error: result.message })
          return { status: 'blocked', message: result.message }
        }
        await call('save-search-results', { accountId: input.accountId, searchId: input.searchId, results: result.results })
        return { status: 'ready', searchId: input.searchId, count: result.results.length }
      }

      if (input.action === 'sync-comments') {
        const result = z.union([commentsResult, blocked]).parse(await run({ action: 'sync-comments' }))
        if (result.state === 'blocked') return { status: 'blocked', message: result.message }
        if (result.actualProfileId !== bound.number || result.actualAccount.trim().toLowerCase() !== bound.name.trim().toLowerCase())
          throw new Error('评论来自与当前选择不匹配的小红书账号')
        const { count } = z.object({ count: z.number().int().nonnegative() }).parse(await call('save-inbox-comments', {
          accountId: input.accountId, actualAccount: result.actualAccount, actualProfileId: result.actualProfileId, comments: result.comments,
        }))
        return { status: 'succeeded', count }
      }

      const pending = job.parse(z.object({ job: z.unknown() }).parse(await call('get-job', { jobId: input.jobId })).job)
      if (pending.accountId !== input.accountId) throw new Error('该任务不属于所选账号')
      if (pending.type === 'publish_note') {
        const status = pending.status
        if (status === 'succeeded') return { status, jobId: pending.id, resultUrl: pending.resultUrl ?? null }
        if (status === 'needs_reconcile' && pending.error === xhsReviewReceipt)
          return { status: 'reviewing', jobId: pending.id, message: xhsReviewReceipt }
        if (status === 'blocked' || status === 'failed' || status === 'needs_reconcile') {
          const fallback = status === 'needs_reconcile' ? '请先在小红书作品列表核对原任务' : '原发布任务已停止，请查看任务记录'
          return { status, jobId: pending.id, message: pending.error?.trim().slice(0, 1000) || fallback }
        }
      }
      if (pending.workerThreadId !== id) throw new Error('该任务不属于当前会话')
      if (pending.status === 'succeeded') return { status: 'succeeded', jobId: pending.id, resultUrl: pending.resultUrl ?? null }
      if (!['queued', 'dispatched'].includes(pending.status) || pending.attempts > 0)
        throw new Error('任务已有执行记录，请查看当前状态，避免重复发布或评论')
      const planned = describeJob(pending, bound.name)
      const verified = z.union([identity, blocked]).parse(await run({ action: 'probe' }))
      if (verified.state === 'blocked') return { status: 'blocked', message: verified.message }
      if (!await confirmSocialWrite(ctx, exec, toolName, planned.reason, planned.detail, signal, pending.type === 'publish_note')) {
        return { status: 'waiting_approval', jobId: pending.id }
      }
      signal.throwIfAborted()
      const actual = { actualAccount: verified.actualAccount, actualProfileId: verified.actualProfileId }
      const claimed = job.parse(z.object({ job: z.unknown() }).parse(await call('claim-job', {
        jobId: pending.id, accountId: input.accountId, ...actual,
      })).job)
      const execution = describeJob(claimed, bound.name)
      if (JSON.stringify(execution.action) !== JSON.stringify(planned.action)) {
        await call('block-job', { jobId: claimed.id, code: 'approved_content_changed', message: '任务内容与已确认的内容不一致' })
        throw new Error('任务内容发生变化，请重新核对')
      }
      try {
        const result = receipt.parse(await run(execution.action))
        if (result.state === 'blocked') {
          await call('block-job', { jobId: claimed.id, code: 'browser_unavailable', message: result.message })
          return { status: 'blocked', jobId: claimed.id, message: result.message }
        }
        if (result.state === 'complete') {
          await call('complete-job', { jobId: claimed.id, resultUrl: result.url, ...actual })
          return { status: 'succeeded', jobId: claimed.id, resultUrl: result.url }
        }
        if (result.state === 'reviewing') {
          if (execution.action.action !== 'publish') throw new Error('收到与任务类型不符的审核回执')
          await call('uncertain-job', { jobId: claimed.id, message: xhsReviewReceipt })
          return { status: 'reviewing', jobId: claimed.id, message: xhsReviewReceipt }
        }
        await call('uncertain-job', { jobId: claimed.id, message: result.message })
        return { status: 'needs_reconcile', jobId: claimed.id, message: result.message }
      } catch {
        const message = '执行中断或回执写回失败，请先在小红书核对，避免重复提交'
        await call('uncertain-job', { jobId: claimed.id, message }).catch(() => {})
        return { status: 'needs_reconcile', jobId: claimed.id, message }
      }
    },
  })
}
