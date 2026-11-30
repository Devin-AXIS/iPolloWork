import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { BrowserWindow } from 'electron'
import { z } from 'zod'
import type { SocialLoginObservation, SocialLoginObservationResult, SocialLoginRequest, SocialLoginResult } from './social-login.ts'

const origin = 'https://channels.weixin.qq.com'
const report = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('qr') }).strict(),
  z.object({ kind: z.literal('unavailable') }).strict(),
  z.object({ kind: z.literal('identity'), id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
    name: z.string().trim().min(1).max(100) }).strict(),
])

/** Run the app's native consent view without exposing cookies or a web-to-host bridge. */
export function openNativeWechatChannels(
  directory: string, profiles: string, owner: BrowserWindow, input: SocialLoginRequest,
  observe: (sample: SocialLoginObservation, signal: AbortSignal) => Promise<SocialLoginObservationResult>,
): { focus: () => void; result: Promise<SocialLoginResult> } {
  const executable = process.platform === 'win32' ? join(directory, 'ChannelsBrowser.exe')
    : process.platform === 'darwin' ? join(directory, 'ChannelsBrowser.app', 'Contents', 'MacOS', 'ChannelsBrowser') : undefined
  if (!executable || !existsSync(executable)) return { focus: () => {}, result: Promise.resolve('unavailable') }
  const { startAtQr: _qr, keepOpen, ...source } = input
  const profile = process.platform === 'win32' ? join(profiles, source.browserProfileId) : source.browserProfileId
  const storage = process.platform === 'win32' && existsSync(profile) ? realpathSync.native(profile) : profile
  const child = spawn(executable, [storage], { windowsHide: false, stdio: ['pipe', 'pipe', 'ignore'] })
  const lifetime = new AbortController()
  const lines = createInterface({ input: child.stdout })
  const finished = Promise.withResolvers<SocialLoginResult>()
  let phase: SocialLoginResult | undefined
  let closeTimer: NodeJS.Timeout | undefined
  let closing = false
  let lineOrder = Promise.resolve()
  const send = (command: 'raise' | 'close') => {
    if (!child.stdin.destroyed) child.stdin.write(command + '\n', () => {})
  }
  child.stdin.on('error', () => {})
  const ownerClosed = () => close('closed')
  const expiry = setTimeout(() => { if (!keepOpen) close('expired') }, 10 * 60_000)
  function cleanup(result: SocialLoginResult) {
    clearTimeout(expiry)
    clearTimeout(closeTimer)
    lines.close()
    child.stdin.destroy()
    owner.off('closed', ownerClosed)
    lifetime.abort()
    if (!keepOpen && result === 'connected' && !owner.isDestroyed()) owner.focus()
    finished.resolve(result)
  }
  function close(result: SocialLoginResult) {
    if (closing) return
    closing = true
    phase = result
    lifetime.abort()
    send('close')
    closeTimer = setTimeout(() => child.kill(), 5000)
  }
  owner.once('closed', ownerClosed)
  child.once('error', () => cleanup('unavailable'))
  child.once('close', code => {
    // Close can arrive while the host is persisting an identity that was already reported.
    void lineOrder.finally(() => cleanup(phase ?? (code === 0 ? 'closed' : 'unavailable')))
  })
  lines.on('line', line => {
    if (line.length > 2048 || lifetime.signal.aborted) return
    lineOrder = lineOrder.then(async () => {
      if (lifetime.signal.aborted) return
      const value = report.safeParse(JSON.parse(line))
      if (!value.success) return
      if (value.data.kind === 'unavailable') { close('unavailable'); return }
      const sample = value.data
      const url = origin + (sample.kind === 'qr' ? '/login.html' : '/platform/')
      const tree = sample.kind === 'qr' ? 'heading "微信扫码登录"' : [
        'StaticText ' + JSON.stringify('视频号名称：' + sample.name),
        'StaticText ' + JSON.stringify('视频号ID：' + sample.id),
      ].join('\n')
      const status = await observe({ ...source, url, tree, nativeChannels: true }, lifetime.signal)
      if (lifetime.signal.aborted) return
      if (status === 'connected') {
        phase = status
        if (!keepOpen) close(status)
      } else if (status === 'mismatch' || status === 'duplicate') close(status)
      else if (sample.kind === 'qr' && keepOpen) phase = 'expired'
    }).catch(() => undefined)
  })
  return { focus: () => send('raise'), result: finished.promise }
}
