import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'

const sidebarPlatforms = {
  'wechat-channels-ops': { kind: 'ipollo-wechat-channels', title: ['视频号助手', 'WeChat Channels'] },
  'douyin-ops': { kind: 'ipollo-douyin-account', title: ['抖音账号浏览器', 'Douyin account browser'] },
  'xiaohongshu-ops': { kind: 'ipollo-xiaohongshu-account', title: ['小红书账号浏览器', 'Xiaohongshu account browser'] },
} as const

type SidebarPlatform = keyof typeof sidebarPlatforms
export function isSocialSidebarPlatform(plugin: string): plugin is SidebarPlatform {
  return Object.hasOwn(sidebarPlatforms, plugin)
}

export interface ChannelsScope {
  plugin: SidebarPlatform
  workspace: string
  sessionId: string
  browserProfileId: string
  browseUrl?: string
}
interface Reservation { lease: string; partition: string }
export interface ChannelsSidebarBridge {
  acquire(request: ChannelsScope): Promise<Reservation>
  result(lease: string): Promise<string>
  release(lease: string): Promise<void>
}
interface TabProps {
  useTabInfo(): { tab: { navigation: { params?: Partial<Reservation> }; signal: AbortSignal } }
}

export interface ChannelsSidebarClient {
  effect(install: () => void | (() => void), label: string): unknown
  locale: { getSnapshot(): { active: string }; subscribe(listener: () => void): () => void }
  sidebarRightTabs?: { register(definition: { id: string; kind: string; title: () => string; keepMounted: boolean }): () => void }
  sidebarRight?: {
    mounted: { getSnapshot(): string | undefined; subscribe(listener: () => void): () => void }
    openContent(kind: string, reservation: Reservation, options: { key: string }): void
  }
  uiWorkspace: { openSession(sessionId: string): void }
  slots: {
    inject(name: string, install: () => () => void): unknown
    register(options: { name: string; key: string }, body: React.ComponentType<TabProps>): () => void
  }
}

function waitForSession(sidebar: NonNullable<ChannelsSidebarClient['sidebarRight']>, sessionId: string, show: () => void) {
  if (sidebar.mounted.getSnapshot() === sessionId) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe()
      reject(new Error('无法打开会话右侧的账号浏览器，请重试'))
    }, 15_000)
    const unsubscribe = sidebar.mounted.subscribe(() => {
      if (sidebar.mounted.getSnapshot() !== sessionId) return
      clearTimeout(timer)
      unsubscribe()
      resolve()
    })
    show()
  })
}

export async function openChannelsSidebar(ctx: ChannelsSidebarClient, bridge: ChannelsSidebarBridge, input: ChannelsScope): Promise<Reservation> {
  const sidebar = ctx.sidebarRight
  if (!sidebar) throw new Error('无法打开会话右侧的账号浏览器')
  await waitForSession(sidebar, input.sessionId, () => ctx.uiWorkspace.openSession(input.sessionId))
  const reservation = await bridge.acquire(input)
  try {
    if (sidebar.mounted.getSnapshot() !== input.sessionId) throw new Error('请在当前会话重新打开账号浏览器')
    sidebar.openContent(sidebarPlatforms[input.plugin].kind, reservation, {
      key: input.browserProfileId + (input.browseUrl ? ':browse' : ''),
    })
    return reservation
  } catch (error) {
    await bridge.release(reservation.lease)
    throw error
  }
}

const statusText: Record<string, [string, string]> = {
  waiting: ['请按平台页面提示登录。', 'Follow the sign-in instructions on the platform page.'],
  opened: ['已打开账号浏览器。', 'Account browser opened.'],
  connected: ['账号已核对，登录状态已保存。', 'Account verified. Sign-in saved.'],
  expired: ['等待登录超时。请从运营台重新打开。', 'Sign-in timed out. Reopen from the workbench.'],
  mismatch: ['登录的账号与运营台所选账号不同。', 'The signed-in account does not match the workbench selection.'],
  duplicate: ['这个账号已绑定，请在运营台选择对应账号。', 'This account is already linked. Select it in the workbench.'],
  unavailable: ['暂时无法打开账号浏览器，请从运营台重试。', 'Could not open the account browser. Retry from the workbench.'],
}

export function mountChannelsSidebar(ctx: ChannelsSidebarClient, bridge: ChannelsSidebarBridge, plugin: SidebarPlatform): void {
  const { kind, title } = sidebarPlatforms[plugin]
  const id = '@ipollo/dsh-' + plugin + '/sidebar-browser'
  const registry = ctx.sidebarRightTabs
  if (!registry || !ctx.sidebarRight) return
  const isChinese = () => ctx.locale.getSnapshot().active.startsWith('zh')
  ctx.effect(() => registry.register({ id, kind, title: () => title[isChinese() ? 0 : 1], keepMounted: true }), 'video account sidebar tab')
  function BrowserTab({ useTabInfo }: TabProps) {
    const { tab } = useTabInfo()
    const { lease, partition } = tab.navigation.params ?? {}
    const zh = useSyncExternalStore(cb => ctx.locale.subscribe(cb), isChinese)
    const [observed, setObserved] = useState<{ lease: string; status: string }>()
    const current = observed?.lease === lease ? observed?.status : undefined
    const status = current ?? (lease && partition ? 'waiting' : 'unavailable')
    const host = useRef<HTMLDivElement>(null)
    useEffect(() => {
      if (!lease || !partition || !host.current || tab.signal.aborted) return
      const webview = document.createElement('webview')
      webview.setAttribute('partition', partition)
      webview.setAttribute('allowpopups', '')
      webview.setAttribute('src', 'about:blank#' + lease)
      webview.style.cssText = 'display:flex;flex:1;min-width:0;min-height:0;width:100%;height:100%;border:0'
      host.current.append(webview)
      let active = true
      const release = () => {
        if (!active) return
        active = false
        webview.remove()
        void bridge.release(lease).catch(() => undefined)
      }
      tab.signal.addEventListener('abort', release, { once: true })
      const show = (result: string) => {
        if (!active) return
        setObserved({ lease, status: result })
        if (result !== 'connected' && result !== 'opened') release()
      }
      void bridge.result(lease).then(show, () => show('unavailable'))
      return () => { tab.signal.removeEventListener('abort', release); release() }
    }, [lease, partition, tab.signal])
    const message = status === 'waiting' && plugin === 'wechat-channels-ops'
      ? zh ? '如页面显示二维码，请用微信扫码并在手机上确认。' : 'If a QR code appears, scan it and confirm in WeChat.'
      : (statusText[status] ?? statusText.unavailable)![zh ? 0 : 1]
    return <section style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column',
      background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)' }}>
      <div role="status" style={{ padding: '8px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)', overflowWrap: 'anywhere' }}>{message}</div>
      <div ref={host} style={{ flex: 1, minHeight: 0, display: 'flex' }} />
    </section>
  }
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: id }, BrowserTab)) as () => void,
    'video account sidebar body')
}
