/** Account-specific browser views for the social workbenches. */
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { WebContentsView, session, shell, type BrowserWindow, type WebContents, type WebPreferences } from 'electron'
import { z } from 'zod'
import { isSocialLoginReload, mountSocialLoginChrome } from './social-login-feedback.ts'

// A full-window feedback view can cover the renderer, so Chromium may delay paint timing until it is removed.
const WAIT_FOR_PLATFORM_CONTENT = `new Promise(resolve => {
  const hasContent = () => document.body.innerText.trim().length > 0
    || Array.from(document.body.querySelectorAll('img, svg, canvas, iframe, video')).some(element => {
      const box = element.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility === 'visible'
        && (!(element instanceof HTMLImageElement) || element.naturalWidth > 0)
    })
  if (hasContent()) { resolve(true); return }
  const check = () => {
    if (!hasContent()) return
    observer.disconnect()
    document.removeEventListener('load', check, true)
    resolve(true)
  }
  const observer = new MutationObserver(check)
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
  document.addEventListener('load', check, true)
})`

const wechatChannelsHome = 'https://channels.weixin.qq.com/platform/'
const returnVerificationWindowMs = 4_500
const finalVerificationLimitMs = 8_000

const platforms = {
  'douyin-ops': {
    label: '抖音账号登录',
    url: 'https://www.douyin.com/user/self',
    origins: ['https://www.douyin.com', 'https://sso.douyin.com', 'https://login.douyin.com', 'https://creator.douyin.com'],
    page: /^\/user\/[\w-]+\/?$/,
  },
  'xiaohongshu-ops': {
    label: '小红书账号登录',
    url: 'https://creator.xiaohongshu.com/new/home',
    loginEntry: 'https://creator.xiaohongshu.com/login',
    origins: ['https://creator.xiaohongshu.com', 'https://www.xiaohongshu.com'],
    page: /^\/new\/home\/?$/,
  },
}

export function socialBrowserPartition(plugin: SocialLoginRequest['plugin'], profile: string): string {
  return 'persist:ipollo-social-' + createHash('sha256').update(plugin + ':' + profile).digest('hex')
}

export function xhsBrowseUrl(address: string): boolean {
  const url = URL.parse(address)
  if (!url || url.username || url.password || url.hash) return false
  if (url.origin === 'https://creator.xiaohongshu.com') return url.pathname === '/new/home' && !url.search
  if (url.origin !== 'https://www.xiaohongshu.com') return false
  if (url.pathname === '/explore') return !url.search
  const [keyword, duplicate] = url.searchParams.getAll('keyword')
  return url.pathname === '/search_result'
    && keyword !== undefined && duplicate === undefined && keyword.trim().length > 0 && keyword.length <= 100
    && [...url.searchParams.keys()].every(key => key === 'keyword' || key === 'source')
}

function douyinCreatorBrowseUrl(address: string): boolean {
  const url = URL.parse(address)
  return Boolean(url && url.origin === 'https://creator.douyin.com'
    && url.pathname === '/creator-micro/content/upload' && !url.username && !url.password && !url.search && !url.hash)
}

function socialBrowseUrl(plugin: 'douyin-ops' | 'wechat-channels-ops' | 'xiaohongshu-ops', address: string): boolean {
  return plugin === 'xiaohongshu-ops' ? xhsBrowseUrl(address)
    : plugin === 'douyin-ops' && douyinCreatorBrowseUrl(address)
}

export const socialLoginRequest = z.object({
  plugin: z.enum(['douyin-ops', 'wechat-channels-ops', 'xiaohongshu-ops']),
  browserProfileId: z.uuid(),
  workspace: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(200),
  startAtQr: z.literal(true).optional(),
  keepOpen: z.literal(true).optional(),
  browseUrl: z.string().max(2000).optional(),
}).strict().refine(value => value.browseUrl === undefined || socialBrowseUrl(value.plugin, value.browseUrl))
export type SocialLoginRequest = z.infer<typeof socialLoginRequest>
export type SocialLoginObservation = Omit<SocialLoginRequest, 'startAtQr' | 'keepOpen' | 'browseUrl'> & {
  readonly url: string; readonly tree: string; readonly nativeChannels?: true; readonly channelsSidebar?: true
}
export type SocialLoginObservationResult = 'waiting' | 'connected' | 'mismatch' | 'duplicate'
export type SocialLoginResult = Exclude<SocialLoginObservationResult, 'waiting'> | 'closed' | 'expired' | 'unavailable' | 'external' | 'opened'
export type ObserveSocialLogin = (sample: SocialLoginObservation, signal: AbortSignal) => Promise<SocialLoginObservationResult>
type OpenNativeChannels = (owner: BrowserWindow, input: SocialLoginRequest, observe: ObserveSocialLogin) =>
  { focus(): void; result: Promise<SocialLoginResult> }

interface AXNode {
  nodeId?: string
  childIds?: string[]
  ignored?: boolean
  role?: { value?: unknown }
  name?: { value?: unknown }
  properties?: { name: string; value?: { value?: unknown } }[]
}

export const xiaohongshuAccountId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Keep the rendered identity and account-owner controls in the format the business observers expect. */
export function socialLoginTree(nodes: readonly AXNode[], plugin?: SocialLoginRequest['plugin']): string {
  const byId = new Map(nodes.map(node => [node.nodeId, node]))
  const children = new Set(nodes.flatMap(node => node.childIds ?? []))
  const pending = nodes.filter(node => node.nodeId === undefined || !children.has(node.nodeId)).reverse()
  const seen = new Set<AXNode>()
  const entries: { role: string; text: string; level: unknown }[] = []
  while (pending.length > 0) {
    const node = pending.pop()!
    if (seen.has(node)) continue
    seen.add(node)
    const { ignored, role, name, properties, childIds } = node
    for (const id of [...(childIds ?? [])].reverse()) {
      const child = byId.get(id)
      if (child) pending.push(child)
    }
    if (ignored || typeof name?.value !== 'string' || !name.value.trim()
      || !['heading', 'StaticText', 'tab', 'button'].includes(String(role?.value))) continue
    entries.push({
      role: String(role?.value), text: name.value.trim().slice(0, 300),
      level: properties?.find(property => property.name === 'level')?.value?.value,
    })
  }
  // Forward the public account labels and their neighbors, not the full page.
  const wechat = plugin === 'wechat-channels-ops'
  const xiaohongshu = plugin === 'xiaohongshu-ops'
  const wechatId = /^视频号\s*ID/i
  const xiaohongshuId = /^小红书(?:账号|号)(?:\s*[:：]|$)/
  const wechatName = /^(?:视频号(?:名称|昵称)|账号名称|帐号名称|账户名称)(?:\s*[:：]|$)/
  const isText = (role: string): boolean => role === 'StaticText' || role === 'heading'
  const xiaohongshuField = (index: number) => {
    const entry = entries[index]
    if (!entry || !isText(entry.role) || !xiaohongshuId.test(entry.text)) return undefined
    const inline = entry.text.replace(xiaohongshuId, '').trim()
    const next = entries[index + (/^[:：]$/.test(entries[index + 1]?.text ?? '') ? 2 : 1)]
    const value = inline || (next && isText(next.role) ? next.text : '')
    return xiaohongshuAccountId.test(value) ? value : undefined
  }
  if (xiaohongshu && new Set(entries.flatMap((_entry, index) => xiaohongshuField(index) ?? [])).size !== 1) return ''
  const marker = entries.findIndex((entry, index) => {
    if (wechat) return isText(entry.role) && wechatId.test(entry.text)
    if (xiaohongshu) return xiaohongshuField(index) !== undefined
    return /^(?:抖音号\s*[:：]|视频号\s*ID|小红书(?:账号|号)\s*[:：])/i.test(entry.text)
  })
  if (marker < 0) return ''
  const relevant = new Set([marker])
  const addField = (index: number, pattern: RegExp): void => {
    const field = entries[index]
    if (!field) return
    relevant.add(index)
    if (field.text.replace(pattern, '').replace(/^[\s:：]+/, '')) return
    const next = entries[index + 1]
    if (next && isText(next.role)) {
      relevant.add(index + 1)
      if (/^[:：]$/.test(next.text) && entries[index + 2] && isText(entries[index + 2]!.role)) relevant.add(index + 2)
    }
  }
  if (wechat) {
    addField(marker, wechatId)
    const label = entries.findIndex((entry, index) => Math.abs(index - marker) <= 8
      && isText(entry.role) && wechatName.test(entry.text))
    addField(label, wechatName)
  } else if (xiaohongshu) addField(marker, xiaohongshuId)
  else relevant.add(marker + 1)
  const brand = entries.findIndex(entry => entry.text === '创作服务平台')
  if (brand >= 0) {
    relevant.add(brand)
    let nameIndex = brand + 1
    if (xiaohongshu) {
      while (entries[nameIndex]?.text === '创作服务平台') nameIndex++
    }
    relevant.add(nameIndex)
    const name = entries[nameIndex], nestedName = entries[nameIndex + 1]
    if (xiaohongshu && name?.role === 'button' && nestedName?.text === name.text && isText(nestedName.role)) relevant.add(nameIndex + 1)
  }
  const heading = entries.findLastIndex((entry, index) => entry.role === 'heading' && index < marker)
  if (heading >= 0) relevant.add(heading)
  const topHeading = entries.findLastIndex((entry, index) => entry.role === 'heading' && entry.level === 1 && index < marker)
  if (topHeading >= 0) relevant.add(topHeading)
  return entries.flatMap(({ role, text, level }, index) =>
    relevant.has(index) || (['button', 'tab'].includes(role) && ['编辑资料', '批量管理', '私密作品', '观看历史'].includes(text))
      ? [`${role} ${JSON.stringify(text)}${typeof level === 'number' ? ' level=' + String(level) : ''}`]
      : []).join('\n')
}

export type ElectronSocialPlatform = keyof typeof platforms

export function socialAccountPage(plugin: ElectronSocialPlatform, address: string): boolean {
  const url = URL.parse(address)
  return url !== null && platforms[plugin].origins.includes(url.origin) && !url.username && !url.password
}

const configuredAccountSessions = new WeakSet<Electron.Session>()

export function configureSocialAccountSession(browserSession: Electron.Session, plugin: ElectronSocialPlatform): void {
  if (configuredAccountSessions.has(browserSession)) return
  configuredAccountSessions.add(browserSession)
  browserSession.setPermissionCheckHandler(() => false)
  browserSession.setPermissionRequestHandler((_contents, _permission, done) => done(false))
  browserSession.setDevicePermissionHandler(() => false)
  browserSession.setDisplayMediaRequestHandler((_request, done) => done({}))
  browserSession.on('will-download', event => event.preventDefault())
  browserSession.webRequest.onBeforeRequest(({ url, resourceType }, done) => {
    const address = new URL(url)
    const network = ['https:', 'wss:'].includes(address.protocol)
    const remoteName = /[a-z]/i.test(address.hostname) && !address.hostname.includes(':')
      && address.hostname.includes('.') && !/\.(localhost|local|internal)\.?$/i.test(address.hostname)
    const inert = address.protocol === 'about:' && address.pathname === 'blank'
    done({ cancel: resourceType === 'mainFrame' ? !inert && !socialAccountPage(plugin, url)
      : network ? !remoteName || Boolean(address.username || address.password)
        : !['about:', 'data:', 'blob:'].includes(address.protocol) })
  })
}

/* The sidebar and the earlier account view report identity through the same trusted observer. */
export async function observeSocialSidebar(guest: WebContents, popup: () => WebContents | undefined,
  request: SocialLoginRequest, observe: ObserveSocialLogin, closed: AbortSignal): Promise<SocialLoginResult> {
  const { plugin, workspace, sessionId, browserProfileId, browseUrl } = request
  if (plugin === 'wechat-channels-ops') return 'unavailable'
  const platform = platforms[plugin]
  const identityOrigin = new URL(platform.url).origin
  const expiry = AbortSignal.timeout(5 * 60_000)
  const signal = AbortSignal.any([closed, expiry])
  const navigate = async (url: string) => {
    signal.throwIfAborted()
    try { await guest.loadURL(url) }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) throw error
    }
  }
  const lastObserved = new WeakMap<WebContents, string>()
  let fallbackAt = plugin === 'xiaohongshu-ops' ? Date.now() + 12_000 : Infinity
  try {
    await navigate(browseUrl ?? platform.url)
    if (browseUrl) return signal.aborted ? 'closed' : 'opened'
    while (!signal.aborted && !guest.isDestroyed()) {
      for (const page of [guest, popup()]) {
        if (!page || page.isDestroyed() || page.isLoadingMainFrame()) continue
        const address = URL.parse(page.getURL())
        if (address?.origin !== identityOrigin || !platform.page.test(address.pathname)) continue
        const debug = page.debugger
        let tree: string
        try {
          if (debug.isAttached()) continue
          debug.attach()
          try {
            const { nodes } = await debug.sendCommand('Accessibility.getFullAXTree') as { nodes: AXNode[] }
            tree = socialLoginTree(nodes, plugin)
          } finally { if (debug.isAttached()) debug.detach() }
        } catch { continue }
        if (signal.aborted || page.isDestroyed() || page.getURL() !== address.href || !tree) continue
        const key = address.origin + address.pathname + tree
        if (lastObserved.get(page) === key) continue
        const observed = await observe({ plugin, workspace, sessionId, browserProfileId,
          url: address.origin + address.pathname, tree }, signal).catch(() => undefined)
        if (!observed) continue
        lastObserved.set(page, key)
        if (observed === 'connected') {
          guest.session.flushStorageData()
          await guest.session.cookies.flushStore().catch(() => undefined)
          return observed
        }
        if (observed !== 'waiting') return observed
      }
      if (Date.now() >= fallbackAt && plugin === 'xiaohongshu-ops' && guest.getURL() === platform.url && !guest.isLoadingMainFrame()) {
        fallbackAt = Infinity
        const blank = await guest.executeJavaScriptInIsolatedWorld(1006, [{ code:
          '!(document.body?.innerText.trim() || document.querySelector("iframe,canvas,input,button"))' }]).catch(() => false)
        if (blank === true && guest.getURL() === platform.url) await navigate(platforms['xiaohongshu-ops'].loginEntry)
      }
      await delay(1000, undefined, { signal, ref: false })
    }
  } catch {
    if (!signal.aborted && !guest.isDestroyed()) return 'unavailable'
  }
  return expiry.aborted ? 'expired' : 'closed'
}

export class DesktopSocialLogin {
  private active: { focus(): void; key: string; result: Promise<SocialLoginResult> } | undefined
  constructor(private readonly nativeChannels?: OpenNativeChannels) {}

  open(
    owner: BrowserWindow, { startAtQr: _, keepOpen, browseUrl, ...input }: SocialLoginRequest,
    observe: ObserveSocialLogin,
  ): Promise<SocialLoginResult> {
    if (owner.isDestroyed()) return Promise.resolve('unavailable')
    const key = `${input.plugin}:${input.browserProfileId}`
    if (browseUrl !== undefined && !socialBrowseUrl(input.plugin, browseUrl)) return Promise.resolve('unavailable')
    const activeKey = browseUrl ? `${key}:${browseUrl}` : key
    if (this.active?.key === activeKey) {
      this.active.focus()
      return browseUrl ? Promise.resolve('opened') : this.active.result
    }
    if (this.active) return Promise.resolve('unavailable')
    if (input.plugin === 'wechat-channels-ops') {
      if (!this.nativeChannels) return shell.openExternal(wechatChannelsHome).then(() => 'external', () => 'unavailable')
      const native = this.nativeChannels(owner, { ...input, ...(keepOpen && { keepOpen }) }, observe)
      const result = native.result.finally(() => { this.active = undefined })
      this.active = { ...native, key, result }
      return result
    }
    const ownerContents = owner.webContents
    const plugin = input.plugin
    const platform = platforms[plugin]
    const approved = (address: string): boolean => socialAccountPage(plugin, address)
    const partition = socialBrowserPartition(plugin, input.browserProfileId)
    const browserSession = session.fromPartition(partition)
    configureSocialAccountSession(browserSession, plugin)
    const webPreferences = {
      session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, devTools: false, navigateOnDragDrop: false, disableDialogs: true,
    } satisfies WebPreferences
    const browser = new WebContentsView({ webPreferences })
    owner.contentView.addChildView(browser)
    const contents = browser.webContents
    const identityOrigin = new URL(platform.url).origin
    const identityHostname = new URL(platform.url).hostname
    let popup: WebContentsView | undefined
    const result = Promise.withResolvers<SocialLoginResult>()
    const lifetime = new AbortController()
    const remove = (view: WebContentsView): void => {
      if (!owner.isDestroyed()) owner.contentView.removeChildView(view)
      const page = view.webContents
      if (page && !page.isDestroyed()) page.close({ waitForBeforeUnload: false })
    }
    const finish = (phase: SocialLoginResult): void => {
      if (lifetime.signal.aborted) return
      lifetime.abort()
      clearTimeout(expiration)
      clearInterval(poll)
      clearTimeout(feedbackTimer)
      clearTimeout(returnTimer)
      owner.off('closed', ownerClosed)
      ownerContents.off('did-start-navigation', ownerNavigating)
      ownerContents.off('render-process-gone', ownerClosed)
      // Keep the current account partition usable even if the user leaves before identity is available.
      const saveSession = async (): Promise<void> => {
        browserSession.flushStorageData()
        await browserSession.cookies.flushStore()
      }
      const saved = saveSession()
      chrome.dispose()
      if (popup) remove(popup)
      remove(browser)
      if (!owner.isDestroyed() && owner.isFocused() && !ownerContents.isDestroyed()) ownerContents.focus()
      void saved.catch(() => console.warn('desktop: social login session flush failed')).then(() => {
        this.active = undefined
        result.resolve(phase)
      })
    }
    let recognition: Promise<void> | undefined
    const lastObserved = new WeakMap<WebContents, string>()
    const recognitionFailures = new WeakMap<WebContents, number>()
    let issue: 'mismatch' | 'duplicate' | undefined
    let navigation = 0
    let documentNavigation = 0
    const blockedNotice = '此授权页无法在软件内打开，请使用平台扫码登录'
    const fallbackEntry = !browseUrl && 'loginEntry' in platform ? platform.loginEntry : undefined
    let entry = browseUrl ?? platform.url
    let loadFailed = false
    let awaitingContent = false
    let attempt = 0
    let feedbackTimer: NodeJS.Timeout | undefined
    let returnTimer: NodeJS.Timeout | undefined
    const ownerClosed = (): void => { finish(issue ?? 'closed') }
    const ownerNavigating = (event: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (event.isMainFrame && !event.isSameDocument) ownerClosed()
    }
    const retry = (): void => {
      loadEntry(fallbackEntry && (awaitingContent || loadFailed) ? fallbackEntry : entry)
    }
    const returnToLogin = (notice?: string): void => {
      const child = popup
      if (!child || lifetime.signal.aborted) return
      popup = undefined
      navigation++
      clearTimeout(feedbackTimer)
      chrome.select(browser, URL.parse(contents.getURL())?.hostname || identityHostname, false)
      chrome.clear()
      chrome.notice(notice)
      remove(child)
    }
    const chrome = mountSocialLoginChrome(owner, {
      label: browseUrl ? (input.plugin === 'douyin-ops' ? '抖音创作者后台' : '小红书账号浏览器') : platform.label,
      hostname: new URL(entry).hostname,
    }, browser, {
      leave: () => {
        if (browseUrl) { finish('closed'); return }
        if (returnTimer !== undefined || lifetime.signal.aborted) return
        chrome.notice('正在核验账号登录状态…')
        returnTimer = setTimeout(() => {
          clearInterval(poll)
          returnTimer = setTimeout(ownerClosed, finalVerificationLimitMs)
          void inspect().then(ownerClosed, ownerClosed)
        }, returnVerificationWindowMs)
        void inspect()
      }, retry,
      back: () => returnToLogin(), failed: () => finish('unavailable'),
    })
    const reportLoadFailure = (): void => {
      loadFailed = true
      awaitingContent = false
      clearTimeout(feedbackTimer)
      chrome.show(browseUrl ? '暂时无法加载平台网页，请检查网络后重试。' : '暂时无法加载平台登录页，请检查网络后重试。', true)
    }
    const preparePage = (page: WebContents, rejected: () => void): void => {
      page.on('did-start-navigation', event => {
        if (!event.isMainFrame) return
        navigation++
        if (page === contents && !event.isSameDocument) documentNavigation++
      })
      page.on('will-frame-navigate', event => {
        if (event.isMainFrame && !approved(event.url)) { event.preventDefault(); rejected() }
      })
      page.on('will-redirect', event => {
        if (event.isMainFrame && !approved(event.url)) { event.preventDefault(); rejected() }
      })
      page.on('did-navigate', (_event, address) => {
        if (page === (popup ?? browser).webContents && approved(address)) chrome.hostname(new URL(address).hostname)
      })
      page.on('will-attach-webview', event => event.preventDefault())
      page.on('login', (event, _details, _auth, done) => { event.preventDefault(); done() })
    }
    preparePage(contents, () => chrome.notice(blockedNotice))
    const loadEntry = (url: string): void => {
      const current = ++attempt
      entry = url
      loadFailed = false
      awaitingContent = true
      clearTimeout(feedbackTimer)
      chrome.notice()
      chrome.show('正在加载' + platform.label + '页面…', false)
      feedbackTimer = setTimeout(() => {
        const stillOnHome = contents.getURL() === url && !contents.isLoadingMainFrame()
        if (fallbackEntry && url === platform.url && stillOnHome) {
          loadEntry(fallbackEntry)
          return
        }
        chrome.show(browseUrl ? '平台网页加载较慢。可以继续等待，或点击重试。' : '平台登录页加载较慢。可以继续等待，或点击重试。', true)
      }, 12_000)
      void contents.loadURL(url).catch((error: unknown) => {
        if (current === attempt && !lifetime.signal.aborted && !popup
          && !(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED'))
          reportLoadFailure()
      })
    }
    contents.on('did-navigate', (_event, url) => { if (approved(url)) loadFailed = false })
    contents.on('dom-ready', () => {
      if (popup || !awaitingContent || loadFailed || !approved(contents.getURL())) return
      // Platform routers can change history while the same document renders the sign-in form.
      const revision = documentNavigation
      const current = attempt
      void contents.mainFrame.executeJavaScript(WAIT_FOR_PLATFORM_CONTENT).then((ready: unknown) => {
        if (ready !== true || lifetime.signal.aborted || popup || loadFailed || documentNavigation !== revision || attempt !== current) return
        awaitingContent = false
        clearTimeout(feedbackTimer)
        chrome.clear()
      }).catch(() => {})
    })
    contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
      if (!popup && mainFrame && code !== -3) reportLoadFailure()
    })
    contents.on('before-input-event', (event, input) => {
      if (!isSocialLoginReload(input)) return
      event.preventDefault()
      retry()
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (lifetime.signal.aborted || !approved(contents.getURL())) return { action: 'deny' }
      if (url !== 'about:blank' && !approved(url)) {
        chrome.notice(blockedNotice)
        return { action: 'deny' }
      }
      if (popup) { chrome.focus(); return { action: 'deny' } }
      // Adopt Chromium's child contents to keep the opener, referrer and form POST.
      return {
        action: 'allow', overrideBrowserWindowOptions: { webPreferences },
        createWindow: (options) => {
          const child = new WebContentsView({ ...options, webPreferences })
          const page = child.webContents
          popup = child
          awaitingContent = false
          clearTimeout(feedbackTimer)
          owner.contentView.addChildView(child)
          chrome.notice()
          chrome.show('正在加载授权页…', false)
          chrome.select(child, URL.parse(url)?.hostname || identityHostname, true)
          feedbackTimer = setTimeout(() => {
            chrome.show('授权页加载较慢。可以继续等待，或返回登录页重试。', false)
          }, 12_000)
          const failed = (): void => {
            if (popup === child) returnToLogin('无法打开授权页，请重新点击登录或使用扫码登录')
          }
          preparePage(page, failed)
          page.setWindowOpenHandler(() => ({ action: 'deny' }))
          page.on('dom-ready', () => {
            if (popup !== child || !approved(page.getURL())) return
            clearTimeout(feedbackTimer)
            chrome.clear()
          })
          page.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
            if (mainFrame && code !== -3) failed()
          })
          page.on('before-input-event', (event, input) => {
            if (!isSocialLoginReload(input)) return
            event.preventDefault()
            if (popup === child) returnToLogin()
          })
          page.once('render-process-gone', failed)
          page.once('destroyed', () => { if (popup === child) returnToLogin() })
          return page
        },
      }
    })
    const addressFor = (page: WebContents | undefined): URL | undefined => {
      if (page === undefined || page.isDestroyed() || page.isLoadingMainFrame()) return
      const address = URL.parse(page.getURL())
      if (address?.origin === identityOrigin && platform.page.test(address.pathname)) return address
    }
    const inspectPages = async (): Promise<void> => {
      if (lifetime.signal.aborted) return
      for (const page of [contents, popup?.webContents]) {
        if (lifetime.signal.aborted || page === undefined) return
        const address = addressFor(page)
        if (!address) continue
        const revision = navigation
        try {
          if (!page.debugger.isAttached()) page.debugger.attach()
          const { nodes } = await page.debugger.sendCommand('Accessibility.getFullAXTree') as { nodes: AXNode[] }
          if (lifetime.signal.aborted || navigation !== revision) return
          const tree = socialLoginTree(nodes, input.plugin)
          const url = address.origin + address.pathname
          if (!tree || lastObserved.get(page) === url + tree) continue
          const observed = await observe({ ...input, url, tree }, lifetime.signal)
          if (lifetime.signal.aborted) return
          if (recognitionFailures.delete(page) && issue === undefined && returnTimer === undefined) chrome.notice()
          lastObserved.set(page, url + tree)
          if (observed === 'connected') { finish(observed); return }
          if (observed === 'mismatch' || observed === 'duplicate') {
            issue = observed
            chrome.notice(observed === 'duplicate' ? '账号已添加，请切换账号' : '账号不匹配，请切换账号')
          }
        } catch {
          if (lifetime.signal.aborted || navigation !== revision || page.isDestroyed() || page.isLoadingMainFrame()) continue
          const failures = (recognitionFailures.get(page) ?? 0) + 1
          if (failures === 3) { finish('unavailable'); return }
          recognitionFailures.set(page, failures)
          if (issue === undefined) chrome.notice('正在重试账号核验')
        }
      }
    }
    const inspect = (): Promise<void> => recognition ??= inspectPages().finally(() => { recognition = undefined })
    const expiration = browseUrl ? undefined : setTimeout(() => finish(issue ?? 'expired'), 5 * 60_000)
    const poll = browseUrl ? undefined : setInterval(() => { void inspect() }, 1500)
    owner.once('closed', ownerClosed)
    ownerContents.on('did-start-navigation', ownerNavigating)
    ownerContents.once('render-process-gone', ownerClosed)
    contents.once('render-process-gone', () => finish('unavailable'))
    contents.once('destroyed', () => finish('unavailable'))
    this.active = { focus: chrome.focus, key: activeKey, result: result.promise }
    loadEntry(entry)
    return browseUrl ? Promise.resolve('opened') : result.promise
  }
}
