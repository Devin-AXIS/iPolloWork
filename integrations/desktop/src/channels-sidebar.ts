import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow, type Session, type WebContents } from 'electron'
import { z } from 'zod'
import type { SocialLoginObservation, SocialLoginObservationResult, SocialLoginRequest, SocialLoginResult } from './social-login.ts'

export const channelsOrigin = 'https://channels.weixin.qq.com'
export const channelsHome = channelsOrigin + '/platform/'
export type ChannelsObserver = (sample: SocialLoginObservation, signal: AbortSignal) => Promise<SocialLoginObservationResult>

const identity = z.object({
  kind: z.literal('identity'), id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), name: z.string().trim().min(1).max(100),
}).strict()

export function isChannelsPage(address: string): boolean {
  const url = URL.parse(address)
  return url?.protocol === 'https:' && !url.username && !url.password && !url.port &&
    (url.hostname === 'weixin.qq.com' || url.hostname.endsWith('.weixin.qq.com'))
}

/** Keep the actual Chromium version without desktop product tokens. */
export function chromiumSiteUserAgent(userAgent: string): string {
  const parts = /^(Mozilla\/5\.0 \([^)]*\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\)).*?\b(Chrome\/[\d.]+).*?\b(Safari\/[\d.]+)$/.exec(userAgent)
  return parts ? [parts[1], parts[2], parts[3]].join(' ') : userAgent
}

const readOnlyExecutors = new WeakMap<Session, Set<number>>()
const commentReadMarker = '/micro/interaction/cgi-bin/mmfinderassistant-bin/comment/update_feed_comment'

export function configureChannelsSession(browserSession: Session): Set<number> {
  const configured = readOnlyExecutors.get(browserSession)
  if (configured) return configured
  const readers = new Set<number>()
  readOnlyExecutors.set(browserSession, readers)
  // Channels uses the Electron application token to route the official site back to login.
  browserSession.setUserAgent(chromiumSiteUserAgent(browserSession.getUserAgent()))
  browserSession.setPermissionCheckHandler(() => false)
  browserSession.setPermissionRequestHandler((_contents, _permission, done) => done(false))
  browserSession.setDevicePermissionHandler(() => false)
  browserSession.setDisplayMediaRequestHandler((_request, done) => done({}))
  browserSession.on('will-download', event => event.preventDefault())
  browserSession.webRequest.onBeforeRequest((details, done) => {
    const url = new URL(details.url)
    const mainFrame = details.resourceType === 'mainFrame'
    const protectedRead = details.webContentsId !== undefined && readers.has(details.webContentsId) &&
      url.origin === channelsOrigin && url.pathname === commentReadMarker
    done({ cancel: protectedRead || (mainFrame && !(url.protocol === 'about:' && url.pathname === 'blank') && !isChannelsPage(url.href)) })
  })
  return readers
}

/** Keep OAuth opener and form POST in the same account partition. */
export function bindSocialSidebarPopup(guest: WebContents, parent: BrowserWindow,
  allowed: (address: string) => boolean): () => WebContents | undefined {
  let popup: BrowserWindow | undefined
  guest.once('destroyed', () => { if (popup && !popup.isDestroyed()) popup.destroy() })
  guest.setWindowOpenHandler(({ url }) => {
    if (popup || !allowed(guest.getURL()) || (url !== 'about:blank' && !allowed(url))) return { action: 'deny' }
    return {
      action: 'allow',
      createWindow(options) {
        popup = new BrowserWindow({
          ...options, parent, width: 620, height: 730, autoHideMenuBar: true,
          webPreferences: { session: guest.session, sandbox: true, contextIsolation: true, nodeIntegration: false,
            webSecurity: true, webviewTag: false, navigateOnDragDrop: false, disableDialogs: true, devTools: false },
        })
        popup.once('closed', () => { popup = undefined })
        const page = popup.webContents
        page.setWindowOpenHandler(() => ({ action: 'deny' }))
        page.on('will-frame-navigate', event => { if (event.isMainFrame && !allowed(event.url)) event.preventDefault() })
        page.on('will-redirect', event => { if (event.isMainFrame && !allowed(event.url)) event.preventDefault() })
        page.on('login', (event, _details, _auth, done) => { event.preventDefault(); done() })
        return page
      },
    }
  })
  return () => popup?.webContents
}

export function parseChannelsIdentity(value: unknown): { id: string; name: string } | undefined {
  const parsed = identity.safeParse(value)
  return parsed.success ? { id: parsed.data.id, name: parsed.data.name } : undefined
}

export async function observeChannelsSidebar(guest: WebContents, request: SocialLoginRequest, identityFile: string,
  observe: ChannelsObserver, closed: AbortSignal): Promise<SocialLoginResult> {
  const code = await readFile(identityFile, 'utf8')
  const expiry = AbortSignal.timeout(10 * 60_000)
  const signal = AbortSignal.any([closed, expiry])
  const { plugin, workspace, sessionId, browserProfileId } = request
  const sample = { plugin, workspace, sessionId, browserProfileId, nativeChannels: true, channelsSidebar: true } as const
  let seenQr = false
  let qrVisibleSince = 0
  try {
    signal.throwIfAborted()
    // Entry uses the platform's real login redirect and preserves already signed-in accounts.
    try {
      await guest.loadURL(channelsHome)
    } catch (error) {
      // The login page may replace the initial load while establishing the QR session.
      if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) throw error
    }
    while (!signal.aborted && !guest.isDestroyed()) {
      const url = URL.parse(guest.getURL())
      if (url?.origin === channelsOrigin) {
        const value: unknown = await guest.executeJavaScriptInIsolatedWorld(1006, [{ code }]).catch(() => null)
        const observed = parseChannelsIdentity(value)
        if (observed) {
          const tree = ['StaticText ' + JSON.stringify('视频号名称：' + observed.name),
            'StaticText ' + JSON.stringify('视频号ID：' + observed.id)].join('\n')
          const result = await observe({ ...sample, url: url.href, tree }, signal).catch(() => 'waiting' as const)
          if (result !== 'waiting') return result
        } else if (value && typeof value === 'object' && 'kind' in value && value.kind === 'qr' && !seenQr) {
          qrVisibleSince ||= Date.now()
          if (Date.now() - qrVisibleSince >= 1500) {
            seenQr = true
            await observe({ ...sample, url: url.href, tree: 'heading "微信扫码登录"' }, signal).catch(() => undefined)
          }
        } else qrVisibleSince = 0
      }
      await delay(700, undefined, { signal, ref: false })
    }
  } catch {
    if (!signal.aborted && !guest.isDestroyed()) {
      const page = URL.parse(guest.getURL())
      console.warn('Video account sidebar could not finish opening', page?.hostname, page?.pathname)
      return 'unavailable'
    }
  }
  return expiry.aborted ? 'expired' : 'closed'
}
