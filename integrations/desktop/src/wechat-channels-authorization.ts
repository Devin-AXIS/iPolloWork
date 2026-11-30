import { randomUUID } from 'node:crypto'
import { BrowserWindow, session } from 'electron'
import { z } from 'zod'

const entry = /^\/api\/integrations\/wechat-channels\/launch\/[A-Za-z\d_-]{43}$/
const pages = new Set(['https://mp.weixin.qq.com', 'https://open.weixin.qq.com'])
const assets = new Set([...pages, 'https://weixin.qq.com', 'https://res.wx.qq.com', 'https://mmbiz.qpic.cn',
  'https://mmbiz.qlogo.cn', 'https://weixin110.qq.com', 'https://mp.weixinbridge.com'])
const request = z.object({ attemptId: z.uuid(), url: z.string().max(2048), accountOrigin: z.string().max(2048) }).strict()
const closeRequest = z.object({ attemptId: z.uuid() }).strict()

/** An ephemeral official consent window. Only the account service can mark an attempt connected. */
export class DesktopWechatChannelsAuthorization {
  private active: { id: string; window: BrowserWindow } | undefined

  open(owner: BrowserWindow, input: unknown): void {
    const { attemptId, url, accountOrigin } = request.parse(input)
    const start = new URL(url)
    if (start.protocol !== 'https:' || start.origin !== accountOrigin || start.username || start.password
      || start.search || start.hash || !entry.test(start.pathname)) throw new Error('Invalid WeChat Channels authorization entry')
    if (owner.isDestroyed()) throw new Error('The workbench window is unavailable')
    if (this.active?.id === attemptId) { this.active.window.focus(); return }
    this.close()
    const callback = start.pathname.replace('/launch/', '/callback/')
    const permitted = (address: string, mainFrame: boolean): boolean => {
      const target = URL.parse(address)
      if (!target || target.username || target.password) return false
      if (target.origin === start.origin) {
        return target.pathname === start.pathname || target.pathname === callback
          || (!mainFrame && target.pathname === '/api/integrations/wechat-channels/launch.js')
      }
      if (mainFrame) return pages.has(target.origin)
      return assets.has(target.origin) || ['about:', 'data:', 'blob:'].includes(target.protocol)
    }
    const profile = session.fromPartition('ipollo-wechat-consent-' + randomUUID(), { cache: false })
    profile.setPermissionCheckHandler(() => false)
    profile.setPermissionRequestHandler((_contents, _permission, done) => done(false))
    profile.setDevicePermissionHandler(() => false)
    const blockDownload = (event: Electron.Event) => event.preventDefault()
    profile.on('will-download', blockDownload)
    profile.webRequest.onBeforeRequest(({ url, resourceType }, done) => done({ cancel: !permitted(url, resourceType === 'mainFrame') }))
    const window = new BrowserWindow({
      parent: owner, modal: true, show: false, title: '微信视频号授权',
      autoHideMenuBar: true, width: 920, height: 720,
      webPreferences: { session: profile, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, webviewTag: false, devTools: false, navigateOnDragDrop: false, disableDialogs: true },
    })
    this.active = { id: attemptId, window }
    const contents = window.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-frame-navigate', event => { if (!permitted(event.url, event.isMainFrame)) event.preventDefault() })
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.on('login', (event, _details, _auth, done) => { event.preventDefault(); done() })
    contents.on('did-finish-load', () => {
      const address = URL.parse(contents.getURL())
      if (address?.origin === start.origin && address.pathname === callback) this.close({ attemptId })
    })
    contents.once('render-process-gone', () => this.close({ attemptId }))
    window.on('page-title-updated', event => event.preventDefault())
    window.once('ready-to-show', () => { if (!window.isDestroyed()) window.show() })
    const timer = setTimeout(() => this.close({ attemptId }), 10 * 60_000)
    window.once('closed', () => {
      clearTimeout(timer)
      if (this.active?.window === window) this.active = undefined
      profile.removeListener('will-download', blockDownload)
      profile.webRequest.onBeforeRequest(null)
      profile.setPermissionRequestHandler(null)
      profile.setPermissionCheckHandler(null)
      profile.setDevicePermissionHandler(null)
      void profile.clearStorageData().catch(() => undefined)
    })
    void contents.loadURL(start.href).catch((error: unknown) => {
      // Normal client redirects abort the preceding document load.
      if (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED') return
      this.close({ attemptId })
    })
  }

  close(input?: unknown): void {
    const attemptId = input === undefined ? undefined : closeRequest.parse(input).attemptId
    if (this.active && (attemptId === undefined || this.active.id === attemptId)) this.active.window.destroy()
  }
}
