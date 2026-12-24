import { workspacePaths } from '../../../_shared/workspace-path.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { z } from 'zod'
import { readFile, realpath, mkdir } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { IncomingMessage, ServerResponse, OutgoingHttpHeaders } from 'node:http'
import { join, resolve, relative, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { bundleAuthorization } from './credentials.ts'
import { manifestSchema, socialLoginPlugins, type ActionContext, type BusinessRuntime, type BusinessService, type BundleState } from './contracts.ts'
import { capabilityActions } from './media.ts'
import { frameStyle } from './frame-style.ts'
import { installSocialWorkbench, socialWorkbenchStyle } from './social-workbench.ts'
import { workbenchAiRoute } from './workbench-ai.ts'
import { withWorkbenchPublishApproval, workbenchPublishApproval } from './workbench-publish-approval.ts'
import { hasSocialVideoDesktopBrowser, hasXiaohongshuDesktopBrowser } from '../host/desktop-enterprise.ts'
import { xiaohongshuBrowserTool } from './xiaohongshu-browser.ts'
import { douyinAccountId, socialVideoBrowserTool, socialVideoToolName } from './social-video-browser.ts'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { toolOffered } from '../../../_shared/tool-availability.ts'

function frameSetup(nonce = '', prefix = '', social = false): string {
  const safeNonce = /^[A-Za-z0-9+/=_-]*$/.test(nonce) ? nonce : ''
  const code = `window.ipolloPortedHost=true;window.ipolloworkUi={requireRuntime:()=>window.parent.__ipolloPortedUi};const t=parent.getComputedStyle(parent.document.body);for(let i=0;i<t.length;i++){const k=t[i];if(k.startsWith('--dsw-'))document.documentElement.style.setProperty(k,t.getPropertyValue(k))}const p=${JSON.stringify(prefix)};if(p){const f=window.fetch;window.fetch=(v,o)=>f(typeof v==='string'&&v.startsWith('/')&&!v.startsWith(p+'/')?p+v:v,o);document.addEventListener('click',e=>{const a=e.target.closest('a[href^="/"]');if(a&&!a.getAttribute('href').startsWith(p+'/'))a.href=p+a.getAttribute('href')},true)}`
  const workbench = social ? '\n;(' + installSocialWorkbench.toString() + ')();' : ''
  return `<style>${frameStyle}${social ? socialWorkbenchStyle : ''}</style><script nonce="${safeNonce}">${code}${workbench}</script>`
}

const callSchema = z.object({ workspace: z.string().min(1), sessionId: z.string().optional(), resource: z.string(), action: z.string(), input: z.record(z.string(), z.unknown()).default({}) }).strict()
const channelSyncSession = { sessionId: z.string().min(1), accountId: z.uuid() }
const channelSyncInput = z.discriminatedUnion('type', [
  z.object({ ...channelSyncSession, type: z.literal('sync-videos') }).strict(),
  z.object({ ...channelSyncSession, type: z.literal('sync-comments'), videoId: z.string().min(1).max(700) }).strict(),
])
const douyinReadInput = z.object({ ...channelSyncSession, accountId: douyinAccountId, jobId: z.uuid() }).strict()
const douyinReadJob = z.object({ id: z.uuid(), accountId: douyinAccountId, transport: z.literal('browser'),
  browserAction: z.enum(['list-videos', 'video-data', 'list-comments', 'search-videos']) })
const channelsReconcileInput = z.object({ ...channelSyncSession, jobId: z.uuid() }).strict()
const publishCall = { callId: z.uuid() }
const publishDecision = z.object({ ...publishCall, allow: z.boolean() }).strict()
const channelsPublishInput = z.union([
  z.object({ ...channelSyncSession, ...publishCall, draftId: z.uuid(), operationKey: z.string().min(1).max(180) }).strict(),
  channelsReconcileInput.extend(publishCall),
])
const douyinPublishInput = douyinReadInput.extend(publishCall)
const replyBody = z.string().trim().min(1).max(1000)
const channelsReplyInput = z.object({ ...channelSyncSession, ...publishCall, commentId: z.uuid(), body: replyBody }).strict()
const xhsReplyInput = z.object({ sessionId: z.string().min(1), accountId: z.number().int().positive(), ...publishCall, interactionId: z.uuid(), body: replyBody }).strict()
const xhsSyncSession = { sessionId: z.string().min(1), accountId: z.number().int().positive() }
const xhsPublishInput = z.object({ ...xhsSyncSession, ...publishCall, draftId: z.uuid() }).strict()
const xhsSyncInput = z.discriminatedUnion('action', [
  z.object({ ...xhsSyncSession, action: z.literal('analytics') }).strict(),
  z.object({ ...xhsSyncSession, action: z.literal('search'), searchId: z.string().regex(/^(?:[a-f0-9-]{36}|run_[a-f0-9]{64})$/i) }).strict(),
  z.object({ ...xhsSyncSession, action: z.literal('sync-comments') }).strict(),
])
const observationCount = z.number().int().nonnegative().optional()
const nativeSyncResult = z.object({ status: z.enum(['succeeded', 'ready', 'blocked', 'failed', 'queued', 'running', 'published', 'reviewing', 'uncertain']),
  count: observationCount, articleCount: observationCount, observedCount: observationCount,
  worksObserved: z.boolean().optional(), message: z.string().max(1000).optional() })
const nativePublishResult = z.object({
  status: z.enum(['succeeded', 'replied', 'published', 'reviewing', 'submitted', 'waiting_approval', 'blocked', 'failed', 'uncertain', 'needs_reconcile', 'queued', 'running']),
  jobId: z.uuid().optional(), message: z.string().max(1000).optional(),
  blockedByJobId: z.uuid().optional(), blockedByStatus: z.enum(['running', 'submitting', 'uncertain']).optional(),
  requiresReconciliation: z.boolean().optional(),
})
const socialObservation = z.object({
  type: z.literal('ipollo-social-login'), requestId: z.number().int().positive(),
  input: z.object({ plugin: z.string(), workspace: z.string().min(1), sessionId: z.string().min(1),
    browserProfileId: z.uuid(), url: z.string().max(2000), tree: z.string().min(1).max(25_000),
    nativeChannels: z.literal(true).optional(), channelsSidebar: z.literal(true).optional() }).strict(),
})
const json = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)) }
async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; let size = 0
  for await (const chunk of req) { size += chunk.length; if (size > 40 * 1024 * 1024) throw new Error('Request too large'); chunks.push(chunk) }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
/** Reject traversal and links escaping the business package before reading shipped content. */
export async function packageFile(root: string, path: string): Promise<string> {
  const base = await realpath(root), file = await realpath(resolve(base, path))
  const rest = relative(base, file)
  if (!rest || isAbsolute(rest) || rest === '..' || rest.startsWith('..' + (process.platform === 'win32' ? '\\' : '/'))) throw new Error('Invalid package path')
  return file
}
const profileBrowserTools = ['ipollowork_browser_open_url', 'ipollowork_browser_snapshot', 'ipollowork_browser_act']
const profileBrowserActions: Readonly<Record<string, readonly string[]>> = {
  'xiaohongshu-ops': ['prepare-job', 'prepare-draft-publish', 'prepare-comment-batch', 'claim-job'],
  'wechat-channels-ops': ['prepare-job', 'claim-job'],
  'douyin-ops': ['claim-browser-job'],
}
const browserUnavailable = '当前会话缺少可操作所选账号的浏览器。请在运营台打开平台网页继续。'
const douyinBrowserActions = ['publish-draft', 'comment-video', 'reply-comment', 'list-videos', 'video-data', 'list-comments', 'search-videos']

/** Native DSH lifecycle around business services; no old host or Agent loop is loaded. */
export async function applyBundle(ctx: Context, raw: unknown, root: string): Promise<void> {
  const manifest = manifestSchema.parse(raw), base = '/ipollo-ported/' + manifest.id
  const aiTask = workbenchAiRoute(ctx, manifest.id, manifest.name)
  const publicationRequests = new Map<string, ReturnType<typeof workbenchPublishApproval>>()
  const authorization = bundleAuthorization(ctx.credentials, manifest.id)
  const lifetime = new AbortController()
  const services = new Map<string, Promise<BusinessService>>()
  const launches = new Map<string, URL>()
  const pending = new Set<ReturnType<typeof httpRequest>>()
  const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: false })
  const actions = manifest.resources.flatMap(resource => (resource.actions ?? []).map(action => ({ ...action, resource: resource.id, validate: ajv.compile(action.inputSchema) })))
  const secretFields = new Set(manifest.authorization?.methods.flatMap(method => method.fields.filter(field => field.secret).map(field => field.id)) ?? [])
  const requestsSecret = (value: unknown): boolean => Boolean(value && typeof value === 'object' && Object.entries(value).some(([key, child]) => secretFields.has(key) || requestsSecret(child)))
  const isSocial = socialLoginPlugins.has(manifest.id)
  const videoPlatform = manifest.id === 'douyin-ops' || manifest.id === 'wechat-channels-ops' ? manifest.id : undefined
  const hasDesktopBrowser = videoPlatform ? hasSocialVideoDesktopBrowser(videoPlatform)
    : manifest.id === 'xiaohongshu-ops' && hasXiaohongshuDesktopBrowser()
  const channelsNativeReconcile = videoPlatform === 'wechat-channels-ops' && hasDesktopBrowser &&
    process.env.IPOLLOWORK_DESKTOP_CHANNELS_RECONCILE === '1'
  const xiaohongshuInboxComments = manifest.id === 'xiaohongshu-ops' && hasDesktopBrowser &&
    process.env.IPOLLOWORK_DESKTOP_XHS_INBOX === '1' &&
    actions.some(action => action.id === 'save-inbox-comments') && actions.some(action => action.id === 'prepare-inbox-reply')
  const desktopBrowserTool = videoPlatform ? socialVideoToolName(videoPlatform) : 'ipollo_xiaohongshu_browser'
  const toolActions = actions.filter(action => !(isSocial && action.id === 'observe-browser-session') && action.id !== 'prepare-analytics-sync'
    && action.id !== 'save-inbox-comments'
    && !requestsSecret(action.inputSchema) && !(secretFields.size && /credential|authorization|(?:add|save|update)[-_]account|account[-_](?:add|save|update)/i.test(action.id)))
  const workspace = (id: string) => {
    const value = workspacePaths(ctx.workspaceRegistry).find(item => item.id === id)
    if (!value || lifetime.signal.aborted) throw new Error('Choose an existing workspace')
    return value
  }
  const serviceFor = async (id: string, resourceId: string): Promise<BusinessService> => {
    const current = workspace(id), key = id + ':' + resourceId
    let service = services.get(key)
    if (!service) {
      if (services.size >= 32) throw new Error('Too many open plugin workspaces')
      service = (async () => {
        const resource = manifest.resources.find(item => item.type === 'local-service' && item.id === resourceId)
        if (!resource || manifest.id === 'deepseek-harness') throw new Error('Use the native DSH Agent and subagent tools')
        const file = await packageFile(root, resource.path.replace(/\.ts$/, '.js'))
        const module: { default?: (runtime: BusinessRuntime) => BusinessService | Promise<BusinessService> } = await import(pathToFileURL(file).href)
        if (typeof module.default !== 'function') throw new Error('Invalid business service')
        const dataDir = process.env.IPW_PORTED_DATA_ROOT ? join(resolve(process.env.IPW_PORTED_DATA_ROOT), manifest.id) : join(homedir(), '.ipollowork/plugin-data', manifest.id)
        await mkdir(dataDir, { recursive: true })
        const runtime: BusinessRuntime = { plugin: { id: manifest.id, version: manifest.package.version }, workspace: { root: current.path }, storage: { dataDir }, authorization,
          host: { callAction: (name, input, context) => capabilityActions(ctx, current, name, input, context?.signal ?? lifetime.signal) } }
        const value = await module.default(runtime)
        if (lifetime.signal.aborted) { await value.dispose?.(); throw new Error('Plugin disabled') }
        return value
      })()
      services.set(key, service)
      void service.catch(() => services.delete(key))
    }
    return service
  }
  const invoke = async (id: string, resource: string, actionId: string, input: Record<string, unknown>, context: ActionContext) => {
    const action = actions.find(item => item.resource === resource && item.id === actionId)
    if (!action || !action.validate(input)) throw new Error('Invalid plugin action input')
    if (isSocial && actionId === 'observe-browser-session' && !context.trusted) throw new Error('Account recognition requires a desktop observation')
    if (manifest.id === 'xiaohongshu-ops' && actionId === 'save-inbox-comments' && !context.trusted)
      throw new Error('小红书评论同步需要桌面账号浏览器回执')
    const desktopPreparation = context.desktopBrowserAvailable && (videoPlatform === 'wechat-channels-ops'
      ? actionId === 'prepare-job' && ['publish', 'reply', 'sync-videos', 'sync-comments'].some(type => type === input.type)
      : !videoPlatform && (actionId === 'prepare-draft-publish' || actionId === 'prepare-comment-batch'
        || actionId === 'prepare-job' && (input.type === 'publish_note' || input.type === 'create_comment')))
    const desktopReceipt = hasDesktopBrowser && (videoPlatform === 'douyin-ops' ? ['finish-browser-job']
      : videoPlatform === 'wechat-channels-ops' ? ['mark-submitting', 'report-job', 'reconcile-job']
      : ['complete-job', 'block-job', 'fail-job', 'uncertain-job']).includes(actionId)
    if (context.profileBrowserAvailable === false && profileBrowserActions[manifest.id]?.includes(actionId)
      && !desktopPreparation) {
      throw Object.assign(new Error(browserUnavailable), { code: 'IPW_PROFILE_BROWSER_UNAVAILABLE' })
    }
    if (context.profileBrowserAvailable === false && desktopReceipt) throw new Error('桌面网页任务会自动写回执行结果')
    const service = await serviceFor(id, resource)
    const actionFn = service.actions[actionId]
    if (!actionFn) throw new Error('Plugin action unavailable')
    const douyinBrowser = videoPlatform === 'douyin-ops' && context.desktopBrowserAvailable && douyinBrowserActions.includes(actionId)
    return actionFn(input, douyinBrowser ? { ...context, profileBrowserAvailable: true } : context)
  }
  const desktopSession = (exec: ToolExecution) => {
    const session = exec.agent?.session
    const current = session && workspacePaths(ctx.workspaceRegistry).find(item => item.path === session.header.cwd && item.sessionIds.some(id => id === session.id))
    if (!current || !session || ctx.sandboxPolicy.resolve({ session }).mode === 'read-only')
      throw new Error('请在可写工作区的当前会话运行账号网页任务')
    const call = (action: string, input: Record<string, unknown> = {}, options?: { channelsSidebar?: true; approvedVideoReuse?: string }) => {
      const target = actions.find(item => item.id === action)
      if (!target) throw new Error('插件未提供所需的任务操作')
      return invoke(current.id, target.resource, action, input, {
        directory: current.path, workspaceId: current.id, sessionId: session.id, signal: lifetime.signal,
        profileBrowserAvailable: true, desktopBrowserAvailable: true, trusted: true,
        ...(videoPlatform === 'wechat-channels-ops' && { nativeChannels: true,
          ...(action === 'observe-browser-session' && options?.channelsSidebar && { channelsSidebar: true }),
          ...(action === 'claim-job' && options?.approvedVideoReuse && { approvedVideoReuse: options.approvedVideoReuse }) }),
      })
    }
    return { id: session.id, call }
  }
  if (hasDesktopBrowser) ctx.effect(() => ctx.tools.register(videoPlatform
    ? socialVideoBrowserTool(ctx, videoPlatform, lifetime.signal, desktopSession)
    : xiaohongshuBrowserTool(ctx, lifetime.signal, desktopSession)), 'ported plugin: account desktop browser')
  const observer = socialLoginPlugins.has(manifest.id) && actions.find(action => action.id === 'observe-browser-session')
  if (observer && process.send) ctx.effect(() => {
    const receive = (message: unknown): void => {
      const parsed = socialObservation.safeParse(message)
      if (!parsed.success || parsed.data.input.plugin !== manifest.id) return
      const { requestId, input: { workspace: id, sessionId, browserProfileId, url, tree, nativeChannels, channelsSidebar } } = parsed.data
      const reply = (result: 'waiting' | 'connected' | 'mismatch' | 'duplicate', error?: string): void => {
        if (process.connected) process.send?.({ type: 'ipollo-social-login', requestId, result, error }, () => {})
      }
      void (async () => {
        const current = workspace(id)
        if (!current.sessionIds.some(candidate => candidate === sessionId)) throw new Error('Invalid desktop login session')
        const value = z.object({ connected: z.boolean(), reason: z.string().optional() }).parse(
          await invoke(id, observer.resource, observer.id, { browserProfileId, url, tree },
            { directory: current.path, workspaceId: id, sessionId, signal: lifetime.signal, trusted: true,
              ...(manifest.id === 'wechat-channels-ops' && nativeChannels ? { nativeChannels, ...(channelsSidebar && { channelsSidebar }) } : {}) }))
        reply(value.connected ? 'connected' : value.reason === 'duplicate' ? 'duplicate'
          : value.reason === 'account_mismatch' || value.reason === 'identity_mismatch' ? 'mismatch' : 'waiting')
      })().catch(() => reply('waiting', 'Account recognition unavailable'))
    }
    process.on('message', receive)
    return () => { process.off('message', receive) }
  }, 'ported plugin: desktop account recognition')
  ctx.effect(() => async () => {
    lifetime.abort(); for (const request of pending) request.destroy()
    await Promise.allSettled([...services.values()].map(async value => (await value).dispose?.()))
    services.clear(); launches.clear()
  }, 'ported plugin: services and requests')
  for (const resource of manifest.resources.filter(item => item.type === 'skill')) {
    const path = resource.path.endsWith('.md') ? resource.path : resource.path + '/SKILL.md'
    const file = await packageFile(root, path)
    const original = await readFile(file, 'utf8')
    const browserGuidance = !isSocial
      ? "Old ipollowork_browser_* names refer to separately configured native browser/MCP tools: discover real available tools, never invent one. This DSH pin does not provide the former per-account browser profiles or automatic account observation. Explain that limitation before attempting browser-only workflows."
      : hasDesktopBrowser
      ? 'When profileBrowser.desktop is true, call ' + desktopBrowserTool + ' with the selected account and stored job ID. For Xiaohongshu search, pass the stored search ID. For Channels, use the desktop tool for publishing, syncing posts, reading comments, and replying. The tool writes the receipt; do not call old browser tools for that flow.'
      : 'Old ipollowork_browser_* names refer to optional browser tools that may be unavailable in this DSH session. Discover actual available tools before attempting a browser workflow.'
    const content = manifest.id === 'deepseek-harness' ? original : `Native DSH integration: this plugin's business actions are exposed by ipollo_${manifest.id.replaceAll('-', '_')}. Call action="describe" with resource="${actions[0]?.resource ?? ''}" first to read exact action input schemas. Old extension service names in the following business instructions refer to those actions, not to the removed multi-engine host. ${browserGuidance} Use native credentials and sessions. Workbench actions run in their own native sessions with a short user message and separate workbench context. Publishing and paid generation still require the user's requested scope.\n\n${original}`
    ctx.effect(() => ctx.skills.register({ name: resource.id, description: resource.description ?? resource.label ?? resource.id, content,
      source: 'runtime', resourceBase: { kind: 'directory', path: resolve(file, '..') } }), 'ported plugin: ' + resource.id)
  }
  for (const resource of manifest.resources.filter(item => item.type === 'mcp')) {
    const config = z.object({ type: z.literal('remote'), url: z.url() }).passthrough().parse(JSON.parse(await readFile(await packageFile(root, resource.path), 'utf8')))
    ctx.inject(['mcpManager'], scope => { scope.effect(() => scope.mcpManager.register('ipollo-' + manifest.id, { transport: 'streamable-http', url: config.url })) })
  }
  if (toolActions.length && manifest.id !== 'deepseek-harness') ctx.effect(() => ctx.tools.register(defineTool({
    name: 'ipollo_' + manifest.id.replaceAll('-', '_'), description: manifest.description + ' Call describe first to read exact business action input schemas. Credentials are configured only through the owner workbench.',
    parameters: { resource: { type: 'string', enum: [...new Set(toolActions.map(item => item.resource))], required: true }, action: { type: 'string', enum: ['describe', ...toolActions.map(item => item.id)], required: true }, input: { type: 'object', additionalProperties: true } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    timeoutMs: 180_000,
    async execute(args, exec) {
      const session = exec.agent?.session
      const current = workspacePaths(ctx.workspaceRegistry).find(item => item.path === session?.header.cwd && item.sessionIds.some(id => id === session?.id))
      if (!current || !session) throw new Error('Start in a registered workspace')
      const profileBrowserAvailable = isSocial ? profileBrowserTools.every(name => toolOffered(ctx.tools, name, exec.agent, exec.toolStep)) : undefined
      const desktopBrowserAvailable = hasDesktopBrowser && toolOffered(ctx.tools, desktopBrowserTool, exec.agent, exec.toolStep)
      if (args.action === 'describe') return z.json().parse(JSON.parse(JSON.stringify({
        actions: toolActions.filter(item => item.resource === args.resource).map(({ id, title, description, effect, inputSchema }) => ({ id, title, description, effect, inputSchema })),
        ...(isSocial && { profileBrowser: { available: profileBrowserAvailable || desktopBrowserAvailable,
          ...(desktopBrowserAvailable && { desktop: true, tool: desktopBrowserTool }),
          ...(profileBrowserAvailable || desktopBrowserAvailable ? {} : { reason: browserUnavailable }) } }),
      })))
      const action = toolActions.find(item => item.resource === args.resource && item.id === args.action)
      if (!action || (action.effect !== 'read' && ctx.sandboxPolicy.resolve({ session }).mode === 'read-only')) throw new Error('Action is not available in this session')
      const value = await invoke(current.id, args.resource, args.action, args.input ?? {}, { directory: current.path, workspaceId: current.id, sessionId: session.id, signal: AbortSignal.any([exec.signal, lifetime.signal]), ...(profileBrowserAvailable !== undefined && { profileBrowserAvailable, desktopBrowserAvailable }) })
      // Workbench URLs can contain service tokens: only the owner HTTP flow may receive them.
      if (value && typeof value === 'object' && 'url' in value) { const { url: _url, ...safe } = value; return z.json().parse(safe) }
      return z.json().parse(JSON.parse(JSON.stringify(value ?? null)))
    },
    presentCall: args => ({ card: 'generic', title: manifest.name, kind: actions.find(item => item.resource === args.resource && item.id === args.action)?.effect === 'read' ? 'read' : 'edit' }),
  })), 'ported plugin: tools')
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: base, handler: async (req, res) => {
    try {
      const admission = ctx.connection.admit(req)
      if ('rejection' in admission) { json(res, admission.rejection, { error: 'unauthorized' }); return }
      if (admission.peer.principal.kind !== 'owner') { json(res, 403, { error: 'forbidden' }); return }
      if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== ctx.webServer.getOrigin())) { json(res, 403, { error: 'foreign_origin' }); return }
      const url = new URL(req.url ?? '/', 'http://localhost'), path = url.pathname.slice(base.length)
      if (await aiTask(req, res, url, path)) return
      const workspaceId = url.searchParams.get('workspace') ?? ''
      const publishKey = (id: string) => JSON.stringify([admission.peer.id, workspaceId, id])
      if (path === '/native-publish-confirmation' && hasDesktopBrowser) {
        if (admission.peer.interactions !== 'answer') { json(res, 403, { error: 'forbidden' }); return }
        if (req.method === 'GET') {
          const id = z.uuid().parse(url.searchParams.get('callId'))
          json(res, 200, { details: publicationRequests.get(publishKey(id))?.details ?? null }); return
        }
        if (req.method === 'POST') {
          const decision = publishDecision.parse(await body(req))
          const accepted = publicationRequests.get(publishKey(decision.callId))?.answer(decision.allow) ?? false
          json(res, accepted ? 200 : 409, { accepted }); return
        }
      }
      const publish = path === '/native-publish'
      const reply = path === '/native-reply' && (manifest.id !== 'xiaohongshu-ops' || xiaohongshuInboxComments)
      const write = publish || reply
      const reconcile = path === '/native-reconcile' && channelsNativeReconcile
      if ((path === '/native-sync' || reconcile || write) && req.method === 'POST' && hasDesktopBrowser &&
          (videoPlatform || manifest.id === 'xiaohongshu-ops')) {
        const raw = await body(req)
        const input = publish ? (videoPlatform === 'wechat-channels-ops' ? channelsPublishInput
          : videoPlatform === 'douyin-ops' ? douyinPublishInput : xhsPublishInput).parse(raw)
          : reply ? (videoPlatform === 'wechat-channels-ops' ? channelsReplyInput
            : videoPlatform === 'douyin-ops' ? douyinPublishInput : xhsReplyInput).parse(raw)
          : reconcile ? channelsReconcileInput.parse(raw)
          : videoPlatform === 'wechat-channels-ops' ? channelSyncInput.parse(raw)
          : videoPlatform === 'douyin-ops' ? douyinReadInput.parse(raw) : xhsSyncInput.parse(raw)
        const { sessionId: requestedSession, ...payload } = input
        const { callId, ...selected } = payload as typeof payload & { callId?: string }
        if ('action' in selected && selected.action === 'sync-comments' && !xiaohongshuInboxComments) {
          json(res, 200, { status: 'blocked', message: '当前桌面版本未提供小红书收到的评论同步' }); return
        }
        const current = workspace(workspaceId)
        const sessionId = current.sessionIds.find(id => id === requestedSession)
        const agent = sessionId ? ctx.agents.get(sessionId) : undefined
        if (!agent || !toolOffered(ctx.tools, desktopBrowserTool, agent) || ctx.sandboxPolicy.resolve({ session: agent.session }).mode === 'read-only') {
          json(res, 200, { status: 'blocked', message: '当前工作区没有可用的账号浏览器工具' }); return
        }
        const approval = write && callId ? workbenchPublishApproval() : undefined
        const key = approval && callId ? publishKey(callId) : undefined
        if (write && (!approval || !key || admission.peer.interactions !== 'answer')) {
          json(res, 403, { error: 'approval_unavailable' }); return
        }
        if (key && publicationRequests.has(key)) { json(res, 409, { error: 'publication_already_pending' }); return }
        if (key && approval) publicationRequests.set(key, approval)
        const cancelled = new AbortController()
        const onClose = () => { if (!res.writableEnded) cancelled.abort() }
        res.once('close', onClose)
        const signal = AbortSignal.any([lifetime.signal, admission.peer.signal, cancelled.signal, AbortSignal.timeout(write ? 475_000 : 260_000)])
        try {
          const context = { directory: current.path, workspaceId: current.id, sessionId: requestedSession, signal, desktopBrowserAvailable: true }
          let toolInput: unknown = selected
          if (publish && 'draftId' in selected) {
            const actionId = videoPlatform === 'wechat-channels-ops' ? 'prepare-job' : 'prepare-draft-publish'
            const action = actions.find(item => item.id === actionId)
            if (!action) throw new Error('插件没有提供发布草稿操作')
            const args = 'operationKey' in selected ? { ...selected, type: 'publish' } : selected
            const { job } = z.object({ job: z.object({ id: z.uuid() }) }).parse(await invoke(current.id, action.resource, actionId, args, context))
            toolInput = { accountId: selected.accountId, jobId: job.id, ...(!videoPlatform && { action: 'execute' }) }
          } else if (reply && ('interactionId' in selected || 'commentId' in selected)) {
            const xhs = 'interactionId' in selected
            const actionId = xhs ? 'prepare-inbox-reply' : 'prepare-job'
            const action = actions.find(item => item.id === actionId)
            if (!action) throw new Error('插件没有提供评论回复操作')
            const args = xhs ? selected : { ...selected, type: 'reply', operationKey: 'reply:' + selected.commentId }
            const { job } = z.object({ job: z.object({ id: z.uuid() }) }).parse(await invoke(current.id, action.resource, actionId, args, context))
            toolInput = { accountId: selected.accountId, jobId: job.id, ...(xhs && { action: 'execute' }) }
          } else if (write && 'jobId' in selected) {
            const job = z.object({ job: z.object({ id: z.uuid(), accountId: douyinAccountId,
              type: z.string().optional(), transport: z.string().optional(), browserAction: z.string().optional() }) }).parse(await invoke(
              current.id, 'workbench', 'get-job', { jobId: selected.jobId }, context,
            )).job
            if (job.id !== selected.jobId || job.accountId !== selected.accountId || (videoPlatform === 'douyin-ops'
              ? job.transport !== 'browser' || !(reply ? ['reply-comment', 'comment-video'].includes(job.browserAction ?? '') : job.browserAction === 'publish-draft') : job.type !== 'publish')) {
              json(res, 200, { status: 'blocked', message: reply ? '当前账号没有这条待发送的评论任务' : '当前账号没有这条待发布作品任务' }); return
            }
          } else if ('type' in selected) {
            const { job } = z.object({ job: z.object({ id: z.uuid() }) }).parse(await invoke(
              current.id, 'workbench', 'prepare-job', { ...selected, operationKey: selected.type + ':' + randomUUID() }, context,
            ))
            toolInput = { accountId: selected.accountId, jobId: job.id }
          } else if ('jobId' in selected && reconcile) {
            toolInput = { ...selected, operation: 'reconcile' }
          } else if ('jobId' in selected) {
            const saved = z.object({ job: douyinReadJob }).safeParse(await invoke(
              current.id, 'workbench', 'get-job', { jobId: selected.jobId }, context,
            ))
            if (!saved.success || saved.data.job.accountId !== selected.accountId || saved.data.job.id !== selected.jobId) {
              json(res, 200, { status: 'blocked', message: '当前账号没有这条网页读取任务' }); return
            }
          }
          const toolId = randomUUID() as ToolCallId
          const execute = () => ctx.tools.execute({ agent, signal, calls: [{
            type: 'tool-call', id: toolId, name: desktopBrowserTool, arguments: JSON.stringify(toolInput),
          }] })
          const batch = await (approval ? withWorkbenchPublishApproval(toolId, approval, execute) : execute())
          if (write) {
            const result = nativePublishResult.safeParse(batch.results[0]?.result?.value)
            json(res, 200, result.success ? result.data : { status: 'failed', message: reply ? '评论未取得可核对的回执，请查看任务记录' : '发布未取得可核对的回执，请查看任务记录' })
            return
          }
          const result = nativeSyncResult.safeParse(batch.results[0]?.result?.value)
          if (!result.success) {
            json(res, 200, { status: 'failed', message: '同步未取得有效结果，请核对任务记录' }); return
          }
          const { status, message, count, articleCount, worksObserved } = result.data
          const observedCount = count ?? articleCount ?? result.data.observedCount
          if ('type' in selected && status === 'succeeded' && observedCount === undefined) {
            json(res, 200, { status: 'failed', message: '视频号同步未取得有效结果，请核对任务记录' }); return
          }
          json(res, 200, { status, message, observedCount, worksObserved }); return
        } finally {
          res.off('close', onClose)
          approval?.answer(false)
          if (key) publicationRequests.delete(key)
        }
      }
      if (path === '/state' && req.method === 'GET') {
        const value: BundleState = { id: manifest.id, title: manifest.name, description: manifest.description,
          ...(isSocial && { directPublish: hasDesktopBrowser }),
          ...(videoPlatform === 'wechat-channels-ops' && { channelsBrowserAutomation: hasDesktopBrowser, channelsDirectSync: hasDesktopBrowser, channelsNativeReconcile }),
          ...(videoPlatform === 'douyin-ops' && { douyinDirectJobs: hasDesktopBrowser }),
          ...(manifest.id === 'xiaohongshu-ops' && { xiaohongshuBrowserAutomation: hasDesktopBrowser, xiaohongshuDirectSync: hasDesktopBrowser, xiaohongshuInboxComments }),
          workspaces: workspacePaths(ctx.workspaceRegistry).map(({ id, title }) => ({ id, title })),
          actions: actions.map(({ id, resource, title, effect, inputSchema }) => ({ id, resource, title: title ?? id, effect, inputSchema })),
          views: manifest.resources.filter(item => item.type === 'ui').map(item => ({ id: item.id, title: item.label ?? item.id })),
          methods: (manifest.authorization?.methods ?? []).filter(method => method.fields.length > 0).map(method => ({ id: method.id, label: method.label ?? method.id, fields: method.fields.map(field => ({ id: field.id, label: field.label ?? field.id, secret: field.secret ?? false, required: field.required ?? false })) })),
          connections: await authorization.listConnections(), skills: manifest.resources.filter(item => item.type === 'skill').map(item => ({ id: item.id, title: item.label ?? item.id })) }
        json(res, 200, value); return
      }
      if (path === '/credential' && req.method === 'POST') {
        const input = z.object({ method: z.string(), account: z.string().min(1).max(200), values: z.record(z.string(), z.string()) }).strict().parse(await body(req))
        const method = manifest.authorization?.methods.find(item => item.id === input.method)
        if (!method || Object.keys(input.values).some(key => !method.fields.some(field => field.id === key)) || method.fields.some(field => field.required && !input.values[field.id]?.trim())) throw new Error('Invalid credential fields')
        await authorization.saveCredential(input.method, input.account, input.values); json(res, 200, { saved: true }); return
      }
      if (path === '/call' && req.method === 'POST') {
        const input = callSchema.parse(await body(req)), current = workspace(input.workspace)
        if (input.sessionId && !current.sessionIds.some(id => id === input.sessionId)) throw new Error('Session does not belong to this workspace')
        const sessionId = isSocial && current.sessionIds.find(id => id === input.sessionId)
        const agent = sessionId ? ctx.agents.get(sessionId) : undefined
        const requestLifetime = new AbortController()
        const onClose = () => { if (!res.writableEnded) requestLifetime.abort() }
        res.once('close', onClose)
        let result: unknown
        try {
          result = await invoke(current.id, input.resource, input.action, input.input, {
            directory: current.path, workspaceId: current.id, ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            ...(isSocial && { profileBrowserAvailable: Boolean(agent && profileBrowserTools.every(name => toolOffered(ctx.tools, name, agent))) }),
            ...(hasDesktopBrowser && { desktopBrowserAvailable: Boolean(agent && toolOffered(ctx.tools, desktopBrowserTool, agent)) }),
            signal: AbortSignal.any([lifetime.signal, requestLifetime.signal]),
          })
        } finally { res.off('close', onClose) }
        if (/^(open-workbench|open-studio)$/.test(input.action) && result && typeof result === 'object' && 'url' in result && typeof result.url === 'string') {
          const launch = new URL(result.url)
          if (launch.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(launch.hostname)) throw new Error('Invalid local workbench')
          launches.set(current.id, launch)
          json(res, 200, { url: `${base}/workbench/${encodeURIComponent(current.id)}${launch.pathname}${launch.search ? '?' + new URLSearchParams([...launch.searchParams].filter(([key]) => !['token', 'session'].includes(key))) : ''}` }); return
        }
        json(res, 200, result ?? null); return
      }
      if (path === '/view' && req.method === 'GET') {
        workspace(url.searchParams.get('workspace') ?? '')
        const view = manifest.resources.find(item => item.type === 'ui' && item.id === url.searchParams.get('id'))
        if (!view) throw new Error('Unknown view')
        const file = await packageFile(root, view.path)
        let html = await readFile(file, 'utf8')
        html = html.replace(/from\s+"@ipollowork\/ui\/runtime-contract"/g, 'from "' + base + '/frame-runtime.js"')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); res.end(html.replace(/<head([^>]*)>/i, '<head$1>' + frameSetup())); return
      }
      if (path === '/frame-runtime.js' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end('export function requireRuntime(){return window.parent.__ipolloPortedUi}'); return }
      const match = path.match(/^\/workbench\/([^/]+)(\/.*)$/)
      if (!match) { json(res, 404, { error: 'not_found' }); return }
      const id = decodeURIComponent(match[1]!); workspace(id)
      const launch = launches.get(id)
      if (!launch) throw new Error('Open the workbench first')
      const prefix = `${base}/workbench/${encodeURIComponent(id)}`
      const target = new URL(match[2]! + url.search, launch.origin)
      if (target.origin !== launch.origin) throw new Error('Invalid workbench origin')
      for (const key of ['token', 'session']) { const value = launch.searchParams.get(key); if (value) target.searchParams.set(key, value) }
      const headers = { ...req.headers, host: target.host, origin: target.origin, authorization: '' }
      delete headers.cookie; delete headers['accept-encoding']
      const token = new URLSearchParams(launch.hash.slice(1)).get('token')
      if (token) headers.authorization = 'Bearer ' + token
      await new Promise<void>((done, reject) => {
        const upstream = httpRequest(target, { method: req.method, headers }, incoming => {
          const responseHeaders: OutgoingHttpHeaders = { ...incoming.headers, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
          delete responseHeaders['set-cookie']
          if (typeof incoming.headers.location === 'string') {
            const destination = new URL(incoming.headers.location, target)
            if (destination.origin === launch.origin) {
              destination.searchParams.delete('token'); destination.searchParams.delete('session')
              responseHeaders.location = prefix + destination.pathname + destination.search
            }
          }
          if (String(incoming.headers['content-type']).includes('text/html')) {
            // Only transformed HTML has a different length. Video seeking needs the original byte count.
            delete responseHeaders['content-length']
            const chunks: Buffer[] = []; let size = 0
            incoming.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 8 * 1024 * 1024) incoming.destroy(new Error('Page too large')); else chunks.push(chunk) })
            incoming.on('end', () => {
              const html = Buffer.concat(chunks).toString('utf8'), nonce = html.match(/name="ipollowork-ui-nonce" content="([A-Za-z0-9+/=_-]+)"/)?.[1] ?? randomUUID()
              responseHeaders['content-security-policy'] = `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'self'`
              res.writeHead(incoming.statusCode ?? 502, responseHeaders)
              res.end(html.replace(/(src|href|action)="\/(?!\/)/g, `$1="${prefix}/`).replace(/<script(?![^>]*\bnonce=)([^>]*)>/g, `<script nonce="${nonce}"$1>`).replace(/<head([^>]*)>/i, '<head$1>' + frameSetup(nonce, prefix, socialLoginPlugins.has(manifest.id)) + `<base href="${prefix}/">`)); done()
            })
          } else { res.writeHead(incoming.statusCode ?? 502, responseHeaders); incoming.pipe(res); incoming.on('end', done) }
          incoming.on('error', reject)
        })
        pending.add(upstream); upstream.on('close', () => pending.delete(upstream)); upstream.on('error', reject)
        upstream.setTimeout(120_000, () => upstream.destroy(new Error('Workbench timeout'))); req.pipe(upstream)
      })
    } catch (cause) {
      if (res.destroyed) return
      if (res.headersSent) { res.destroy(); return }
      if (cause instanceof Error && 'code' in cause && cause.code === 'IPW_PROFILE_BROWSER_UNAVAILABLE') {
        json(res, 409, { error: cause.code, message: cause.message }); return
      }
      if (cause instanceof Error && 'code' in cause
          && (cause.code === 'IPW_PORTED_MEDIA_FAILED' || cause.code === 'IPW_PORTED_RUNTIME_MISSING')) {
        json(res, 422, { error: cause.code, message: cause.message.slice(0, 500) }); return
      }
      json(res, 400, { error: 'plugin_action_failed' })
    }
  } }), 'ported plugin: owner workbench')
}
