import { EventEmitter } from 'node:events'
import type { BrowserWindow, HandlerDetails, WebContents, WebContentsViewConstructorOptions, WindowOpenHandlerResponse } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DesktopSocialLogin, observeSocialSidebar, socialAccountPage, socialBrowserPartition, socialLoginRequest, socialLoginTree, type SocialLoginRequest } from '../src/social-login.ts'

const native = vi.hoisted(() => ({
  window: vi.fn(),
  partition: vi.fn(),
  openExternal: vi.fn<(url: string) => Promise<void>>(),
  view: vi.fn<(options: WebContentsViewConstructorOptions) => object>(),
}))
vi.mock('electron', () => ({
  BrowserWindow: function () { return native.window() },
  WebContentsView: function (options: WebContentsViewConstructorOptions) { return native.view(options) },
  session: { fromPartition: native.partition },
  shell: { openExternal: native.openExternal },
}))

function makeContents() {
  let url = 'about:blank'
  let destroyed = false
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn<(handler: (details: HandlerDetails) => WindowOpenHandlerResponse) => void>(),
    isDestroyed: () => destroyed,
    isLoadingMainFrame: () => false,
    getURL: () => url,
    loadURL: vi.fn(async (next: string) => { url = next }),
    loadFile: vi.fn(async (_path: string) => {}),
    executeJavaScript: vi.fn(async (_code: string) => {}),
    mainFrame: { executeJavaScript: vi.fn().mockResolvedValue(true) },
    debugger: { isAttached: () => true, sendCommand: vi.fn().mockResolvedValue({ nodes: [] }) },
    focus: vi.fn(),
    close: vi.fn(() => {
      if (destroyed) return
      destroyed = true
      contents.emit('destroyed')
    }),
  })
  return contents
}

function makeView() {
  return { webContents: makeContents(), setBounds: vi.fn(), setVisible: vi.fn() }
}

function makeOwner() {
  return Object.assign(new EventEmitter(), {
    webContents: makeContents(), contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    getContentBounds: () => ({ width: 980, height: 740 }), isFullScreen: () => false,
    isDestroyed: () => false, isFocused: () => true,
  })
}

function openDetails(url: string, withForm = false): HandlerDetails {
  return {
    url, frameName: '_blank', features: '', disposition: 'foreground-tab',
    referrer: { url: 'https://www.douyin.com/user/self', policy: 'strict-origin-when-cross-origin' },
    ...(withForm ? { postBody: { data: [], contentType: 'application/x-www-form-urlencoded' } } : {}),
  }
}

const source = { browserProfileId: '11111111-1111-4111-8111-111111111111', workspace: 'workspace', sessionId: 'session' }
let owner: ReturnType<typeof makeOwner>
let browser: ReturnType<typeof makeView>
let toolbar: ReturnType<typeof makeView>
let social: DesktopSocialLogin

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  native.openExternal.mockReset().mockResolvedValue(undefined)
  native.partition.mockReturnValue(Object.assign(new EventEmitter(), {
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
    flushStorageData: vi.fn(), cookies: { flushStore: vi.fn().mockResolvedValue(undefined) },
  }))
  owner = makeOwner()
  browser = makeView()
  toolbar = makeView()
  native.view.mockReset()
  native.view.mockReturnValueOnce(browser).mockReturnValueOnce(toolbar)
  social = new DesktopSocialLogin()
})
afterEach(() => { owner.emit('closed'); vi.useRealTimers() })

const start = (plugin: SocialLoginRequest['plugin']) =>
  social.open(owner as unknown as BrowserWindow, { ...source, plugin }, async () => 'waiting')

function action(name: 'retry' | 'back' | 'leave') {
  toolbar.webContents.emit('did-navigate-in-page', {}, 'file:///test/renderer/social-login-loading.html#' + name, true)
}

async function leave() {
  action('leave')
  await vi.advanceTimersByTimeAsync(4500)
}

function openAuthorization(url: string, withForm = false) {
  const handler = browser.webContents.setWindowOpenHandler.mock.calls[0]![0]
  return handler(openDetails(url, withForm))
}

function createAuthorization(url: string) {
  const options = openAuthorization(url, true)
  const child = makeView()
  native.view.mockReturnValueOnce(child)
  expect(options.createWindow?.({})).toBe(child.webContents)
  return child
}

function chromeUpdate() { return toolbar.webContents.executeJavaScript.mock.lastCall?.[0] }

const platforms: ReadonlyArray<[SocialLoginRequest['plugin'], string, string]> = [
  ['douyin-ops', 'https://www.douyin.com/user/self', 'https://login.douyin.com/authorize'],
  ['xiaohongshu-ops', 'https://creator.xiaohongshu.com/new/home', 'https://creator.xiaohongshu.com/login'],
]

it.each([
  ['douyin-ops', 'https://www.douyin.com/user/self', '抖音号：fixture'],
  ['xiaohongshu-ops', 'https://creator.xiaohongshu.com/new/home', '小红书号：fixture'],
] as const)('verifies the visible %s sidebar using its original account partition', async (plugin, url, marker) => {
  const old = start(plugin)
  const partition = socialBrowserPartition(plugin, source.browserProfileId)
  expect(native.partition).toHaveBeenCalledWith(partition)
  const accountSession = native.partition.mock.results.at(-1)!.value
  await leave()
  await old
  const contents = makeContents()
  const attach = vi.fn()
  const detach = vi.fn()
  contents.debugger.isAttached = () => attach.mock.calls.length > detach.mock.calls.length
  contents.debugger.sendCommand.mockResolvedValue({ nodes: [{ role: { value: 'StaticText' }, name: { value: marker } }] })
  const guest = Object.assign(contents, { session: accountSession, debugger: { ...contents.debugger, attach, detach } })
  const observe = vi.fn().mockResolvedValue('connected')
  expect(await observeSocialSidebar(guest as unknown as WebContents, () => undefined,
    { ...source, plugin }, observe, new AbortController().signal)).toBe('connected')
  expect(observe).toHaveBeenCalledExactlyOnceWith({ ...source, plugin, url, tree: expect.stringContaining(marker) }, expect.any(AbortSignal))
  expect(detach).toHaveBeenCalledOnce()
  expect(socialAccountPage(plugin, 'http://127.0.0.1:8100')).toBe(false)
  expect(socialAccountPage(plugin, 'https://example.com')).toBe(false)
})

it('opens a Xiaohongshu search with the saved login partition and leaves the page under user control', async () => {
  const login = start('xiaohongshu-ops')
  const expectedPartition = native.partition.mock.lastCall?.[0]
  await leave()
  await login
  browser = makeView()
  toolbar = makeView()
  native.view.mockReturnValueOnce(browser).mockReturnValueOnce(toolbar)
  const browseUrl = 'https://www.xiaohongshu.com/search_result?keyword=fixture'
  const parsed = socialLoginRequest.parse({ ...source, plugin: 'xiaohongshu-ops', browseUrl })
  const observe = vi.fn(async () => 'waiting' as const)
  expect(await social.open(owner as unknown as BrowserWindow, parsed, observe)).toBe('opened')
  expect(native.partition.mock.lastCall?.[0]).toBe(expectedPartition)
  expect(browser.webContents.loadURL).toHaveBeenCalledWith(browseUrl)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(browser.webContents.isDestroyed()).toBe(false)
  expect(observe).not.toHaveBeenCalled()
  action('leave')
  expect(browser.webContents.isDestroyed()).toBe(true)
  expect(socialLoginRequest.safeParse({ ...parsed, browseUrl: 'https://example.com/search_result?keyword=fixture' }).success).toBe(false)
  expect(socialLoginRequest.safeParse({ ...parsed, browseUrl: 'https://www.xiaohongshu.com/explore' }).success).toBe(true)
  expect(socialLoginRequest.safeParse({ ...parsed, browseUrl: 'https://www.xiaohongshu.com/explore?redirect=https://example.com' }).success).toBe(false)
  expect(socialLoginRequest.safeParse({ ...parsed, plugin: 'douyin-ops' }).success).toBe(false)
})

it('opens the Douyin creator backend in the same browser profile without changing the binding', async () => {
  const base = { ...source, plugin: 'douyin-ops' as const }
  const login = start(base.plugin)
  const savedPartition = native.partition.mock.lastCall?.[0]
  await leave()
  await login
  browser = makeView()
  toolbar = makeView()
  native.view.mockReturnValueOnce(browser).mockReturnValueOnce(toolbar)
  const browseUrl = 'https://creator.douyin.com/creator-micro/content/upload'
  const request = socialLoginRequest.parse({ ...base, browseUrl })
  const observe = vi.fn(async () => 'waiting' as const)
  expect(await social.open(owner as unknown as BrowserWindow, request, observe)).toBe('opened')
  expect(native.partition).toHaveBeenLastCalledWith(savedPartition)
  expect(browser.webContents.loadURL).toHaveBeenCalledWith(browseUrl)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(observe).not.toHaveBeenCalled()
  expect(browser.webContents.isDestroyed()).toBe(false)
  action('leave')
  expect(browser.webContents.isDestroyed()).toBe(true)
  expect(socialLoginRequest.safeParse({ ...base, browseUrl: browseUrl + '?redirect=https://example.com' }).success).toBe(false)
  expect(socialLoginRequest.safeParse({ ...base, browseUrl: 'https://example.com/creator-micro/content/upload' }).success).toBe(false)
  expect(socialLoginRequest.safeParse({ ...base, plugin: 'wechat-channels-ops', browseUrl }).success).toBe(false)
})

it('forwards a visible Xiaohongshu creator identity with a separately rendered ID', () => {
  const nodes = [
    { role: { value: 'heading' }, name: { value: '创作服务平台' } },
    { role: { value: 'StaticText' }, name: { value: '创作服务平台' } },
    { role: { value: 'button' }, name: { value: '示例创作者' } },
    { role: { value: 'StaticText' }, name: { value: '示例创作者' } },
    { role: { value: 'StaticText' }, name: { value: '小红书号' } },
    { role: { value: 'StaticText' }, name: { value: '：' } },
    { role: { value: 'StaticText' }, name: { value: 'creator-1' } },
    { role: { value: 'StaticText' }, name: { value: '粉丝数' } },
  ]
  const tree = socialLoginTree(nodes, 'xiaohongshu-ops')
  expect(tree).toContain('StaticText "示例创作者"')
  expect(tree).toContain('StaticText "小红书号"\nStaticText "："\nStaticText "creator-1"')
  expect(tree).not.toContain('粉丝数')
  const milestone = { role: { value: 'StaticText' }, name: { value: '你已达成' } }
  const incomplete = [...nodes.slice(0, 6), milestone]
  expect(socialLoginTree(incomplete, 'xiaohongshu-ops')).toBe('')
  const withRealId = [...incomplete, { role: { value: 'StaticText' }, name: { value: '小红书号：creator-1' } }]
  expect(socialLoginTree(withRealId, 'xiaohongshu-ops')).toContain('小红书号：creator-1')
})

it.each(platforms)('opens %s and its authorization inside the owner with one account partition', async (plugin, entry, authorization) => {
  const pending = start(plugin)
  const options = native.view.mock.calls[0]![0]
  expect(options.webPreferences).toMatchObject({
    sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false,
  })
  expect(openAuthorization('about:blank').action).toBe('allow')
  expect(openAuthorization('https://example.com/authorize').action).toBe('deny')
  const child = createAuthorization(authorization)
  expect(native.view.mock.calls[2]![0].webPreferences?.session).toBe(options.webPreferences?.session)
  expect(owner.contentView.addChildView).toHaveBeenCalledWith(child)
  expect(native.window).not.toHaveBeenCalled()
  expect(browser.webContents.loadURL.mock.calls).toEqual([[entry]])
  await leave()
  expect(await pending).toBe('closed')
  expect(owner.contentView.removeChildView).toHaveBeenCalledWith(child)
})

it('reuses the active authorization and restores the login page after a blocked redirect', async () => {
  const pending = start('douyin-ops')
  const child = createAuthorization('https://login.douyin.com/authorize')
  await child.webContents.loadURL('https://login.douyin.com/authorize')
  child.webContents.emit('dom-ready')
  await Promise.resolve()
  const nested = child.webContents.setWindowOpenHandler.mock.calls[0]![0]
  expect(nested(openDetails('https://login.douyin.com/authorize')).action).toBe('deny')
  expect(start('douyin-ops')).toBe(pending)
  expect(native.view).toHaveBeenCalledTimes(3)
  const preventDefault = vi.fn()
  child.webContents.emit('will-redirect', { isMainFrame: true, url: 'https://example.com/', preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(child.webContents.isDestroyed()).toBe(true)
  expect(browser.setVisible).toHaveBeenLastCalledWith(true)
  expect(chromeUpdate()).toContain('重新点击登录')
  await leave()
  expect(await pending).toBe('closed')
})

it('restores the same login page when the user returns from platform authorization', async () => {
  const pending = start('douyin-ops')
  const child = createAuthorization('https://login.douyin.com/authorize')
  action('back')
  expect(child.webContents.isDestroyed()).toBe(true)
  expect(browser.setVisible).toHaveBeenLastCalledWith(true)
  expect(browser.webContents.loadURL).toHaveBeenCalledOnce()
  await leave()
  expect(await pending).toBe('closed')
})

it('checks completed authorization even while the opener has no identity', async () => {
  const observe = vi.fn().mockResolvedValue('connected')
  const pending = social.open(owner as unknown as BrowserWindow, { ...source, plugin: 'douyin-ops' }, observe)
  const child = createAuthorization('https://login.douyin.com/authorize')
  await child.webContents.loadURL('https://www.douyin.com/user/test?discarded=1')
  child.webContents.debugger.sendCommand.mockResolvedValue({ nodes: [
    { role: { value: 'StaticText' }, name: { value: '抖音号：fixture' } },
  ] })
  await vi.advanceTimersByTimeAsync(1500)
  expect(observe).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://www.douyin.com/user/test' }), expect.any(AbortSignal))
  expect(await pending).toBe('connected')
  expect(child.webContents.isDestroyed()).toBe(true)
  expect(browser.webContents.isDestroyed()).toBe(true)
  expect(owner.webContents.focus).toHaveBeenCalled()
})

it.each([
  ['douyin-ops', 'https://www.douyin.com/user/test', '抖音号：fixture'],
  ['xiaohongshu-ops', 'https://creator.xiaohongshu.com/new/home', '小红书号：fixture'],
] satisfies [SocialLoginRequest['plugin'], string, string][])('waits for %s to finish redirecting after Return to Workbench', async (plugin, url, marker) => {
  const profile = native.partition.getMockImplementation()!()
  const flush = Promise.withResolvers<void>()
  profile.cookies.flushStore.mockReturnValue(flush.promise)
  const observe = vi.fn().mockResolvedValue('connected')
  const pending = social.open(owner as unknown as BrowserWindow, { ...source, plugin }, observe)
  const returned = vi.fn()
  void pending.then(returned)
  const loading = vi.spyOn(browser.webContents, 'isLoadingMainFrame').mockReturnValue(true)
  action('leave')
  await vi.advanceTimersByTimeAsync(1500)
  expect(browser.webContents.isDestroyed()).toBe(false)
  expect(observe).not.toHaveBeenCalled()
  await browser.webContents.loadURL(url)
  loading.mockReturnValue(false)
  browser.webContents.debugger.sendCommand.mockResolvedValue({ nodes: [
    { role: { value: 'StaticText' }, name: { value: marker } },
  ] })
  await vi.advanceTimersByTimeAsync(1500)
  expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url }), expect.any(AbortSignal))
  expect(profile.flushStorageData).toHaveBeenCalledOnce()
  expect(profile.cookies.flushStore).toHaveBeenCalledOnce()
  expect(returned).not.toHaveBeenCalled()
  flush.resolve()
  expect(await pending).toBe('connected')
})

it('closes a cancelled login after the final verification window', async () => {
  const pending = start('douyin-ops')
  action('leave')
  await vi.advanceTimersByTimeAsync(4499)
  expect(browser.webContents.isDestroyed()).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(await pending).toBe('closed')
  expect(vi.getTimerCount()).toBe(0)
})

it('reports a document failure and retries in the same login view', async () => {
  const pending = start('douyin-ops')
  browser.webContents.emit('did-fail-load', {}, -105, '', 'https://www.douyin.com/user/self', true)
  await Promise.resolve()
  expect(chromeUpdate()).toContain('暂时无法加载')
  expect(chromeUpdate()).toContain('"retry":true')
  const preventDefault = vi.fn()
  browser.webContents.emit('before-input-event', { preventDefault }, { type: 'keyDown', key: 'r', control: true, meta: true })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(browser.webContents.loadURL).toHaveBeenCalledTimes(2)
  expect(native.view).toHaveBeenCalledTimes(2)
  await leave()
  expect(await pending).toBe('closed')
})

it('preserves the authorized page when the first account confirmation fails', async () => {
  const observe = vi.fn().mockRejectedValueOnce(new Error('Host timed out')).mockResolvedValueOnce('connected')
  const pending = social.open(owner as unknown as BrowserWindow, { ...source, plugin: 'douyin-ops' }, observe)
  await browser.webContents.loadURL('https://www.douyin.com/user/test/')
  browser.webContents.debugger.sendCommand.mockResolvedValue({ nodes: [
    { role: { value: 'StaticText' }, name: { value: '抖音号：fixture' } },
  ] })
  await vi.advanceTimersByTimeAsync(1500)
  expect(browser.webContents.isDestroyed()).toBe(false)
  expect(chromeUpdate()).toContain('重试账号核验')
  await vi.advanceTimersByTimeAsync(1500)
  expect(observe).toHaveBeenCalledTimes(2)
  expect(browser.webContents.loadURL).toHaveBeenCalledTimes(2)
  expect(await pending).toBe('connected')
})

it('shows retry after twelve seconds and keeps the toolbar when platform content arrives', async () => {
  const paint = Promise.withResolvers<boolean>()
  browser.webContents.mainFrame.executeJavaScript.mockReturnValue(paint.promise)
  const pending = start('douyin-ops')
  browser.webContents.emit('dom-ready')
  await Promise.resolve()
  expect(chromeUpdate()).toContain('正在加载抖音账号登录页面')
  await vi.advanceTimersByTimeAsync(12_000)
  expect(chromeUpdate()).toContain('加载较慢')
  action('retry')
  expect(browser.webContents.loadURL).toHaveBeenCalledTimes(2)
  paint.resolve(true)
  await Promise.resolve()
  expect(chromeUpdate()).toContain('正在加载抖音账号登录页面')
  browser.webContents.mainFrame.executeJavaScript.mockResolvedValue(true)
  browser.webContents.emit('dom-ready')
  await Promise.resolve()
  expect(toolbar.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ height: 52 }))
  expect(owner.contentView.removeChildView).not.toHaveBeenCalled()
  await leave()
  expect(await pending).toBe('closed')
})

it('tries the official Xiaohongshu login route if the creator home stays blank', async () => {
  browser.webContents.mainFrame.executeJavaScript.mockReturnValue(new Promise(() => {}))
  const pending = start('xiaohongshu-ops')
  browser.webContents.emit('dom-ready')
  await vi.advanceTimersByTimeAsync(12_000)
  expect(browser.webContents.loadURL.mock.calls).toEqual([
    ['https://creator.xiaohongshu.com/new/home'], ['https://creator.xiaohongshu.com/login'],
  ])
  expect(native.view).toHaveBeenCalledTimes(2)
  await leave()
  expect(await pending).toBe('closed')
})

it.each([true, false])('tracks Xiaohongshu content across navigation (same document: %s)', async isSameDocument => {
  const content = Promise.withResolvers<boolean>()
  browser.webContents.mainFrame.executeJavaScript.mockReturnValueOnce(content.promise)
  const pending = start('xiaohongshu-ops')
  browser.webContents.emit('dom-ready')
  browser.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument })
  content.resolve(true)
  await Promise.resolve()

  if (!isSameDocument) {
    expect(chromeUpdate()).toContain('正在加载小红书账号登录页面')
    browser.webContents.emit('dom-ready')
    await Promise.resolve()
  }
  expect(toolbar.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ height: 52 }))
  await vi.advanceTimersByTimeAsync(12_000)
  expect(browser.webContents.loadURL).toHaveBeenCalledOnce()
  await leave()
  expect(await pending).toBe('closed')
})

it.each([undefined, true] as const)('opens WeChat Channels in the system browser with legacy QR flag %s', async (startAtQr) => {
  const observe = vi.fn()
  const result = await social.open(owner as unknown as BrowserWindow, {
    ...source, plugin: 'wechat-channels-ops', ...(startAtQr && { startAtQr }),
  }, observe)
  expect(result).toBe('external')
  expect(native.openExternal).toHaveBeenCalledExactlyOnceWith('https://channels.weixin.qq.com/platform/')
  expect(native.view).not.toHaveBeenCalled()
  expect(native.partition).not.toHaveBeenCalled()
  expect(observe).not.toHaveBeenCalled()
})

it('reports unavailable when the system browser fails to open', async () => {
  native.openExternal.mockRejectedValueOnce(new Error('browser unavailable'))
  expect(await start('wechat-channels-ops')).toBe('unavailable')
  expect(native.view).not.toHaveBeenCalled()
})

it('releases the embedded views when the application reloads', async () => {
  const pending = start('douyin-ops')
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  expect(browser.webContents.isDestroyed()).toBe(false)
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(await pending).toBe('closed')
  expect(toolbar.webContents.isDestroyed()).toBe(true)
  expect(browser.webContents.isDestroyed()).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})
