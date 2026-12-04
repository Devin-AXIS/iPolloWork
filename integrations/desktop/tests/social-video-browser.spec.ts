import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { SocialVideoBrowser } from '../src/social-video-browser.ts'

const browser = vi.hoisted(() => ({ create: vi.fn(), setUserAgent: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: function () { return browser.create() },
  session: { fromPartition: () => ({
    getUserAgent: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) iPolloWork/1.0 Chrome/152.0.0.0 Electron/43.0.0 Safari/537.36',
    setUserAgent: browser.setUserAgent,
    setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {}, on() {}, webRequest: { onBeforeRequest() {} },
  }) },
}))

it('reads Douyin comments and waits for creator metrics after the selected account settles', async () => {
  let creatorReads = 0
  let metricReads = 0
  const page = {
    defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) },
    querySelectorAll: (selector: string): unknown[] => {
      if (selector === '[data-e2e="user-info"]') return [profile]
      if (selector === '[data-e2e="user-post-list"], .user-post-list') return [worksList]
      if (selector === 'a[href]') return [searchLink]
      if (selector === '[data-e2e="comment-list"]') return [list]
      if (selector.includes('[role="menuitemradio"]')) {
        creatorReads += 1
        return creatorReads <= 2 ? [unselected, staleSelection] : [selected, other]
      }
      if (selector.includes('creator-work-card__title-')) return [visible('测试视频')]
      if (selector.includes('metric-picker-')) return ++metricReads === 1 ? metricsRows.slice(1) : metricsRows
      if (selector === '.comment-title') return [visible('全部评论（12）')]
      if (selector === '[data-e2e="video-share-icon-container"]') return [visible('分享')]
      if (selector === '[data-e2e="video-desc"], h1') return [visible('测试视频')]
      return []
    },
  }
  const visible = (innerText: string) => ({
    innerText, ownerDocument: page, getAttribute: () => null, getClientRects: () => [{}],
    childNodes: [{ nodeType: 3, textContent: innerText }],
  })
  const profile = { ...visible('抖音号：fixture'), querySelectorAll(selector: string) {
    if (selector === 'p > span') return [visible('抖音号：fixture')]
    if (selector === 'h1') return [{ ...visible('测试创作者'),
      childNodes: [{nodeType: 3, textContent: '测试创作者'}, {nodeType: 1, tagName: 'IMG', alt: '🙂'}] }]
    return []
  } }
  const searchLink = { ...visible('关键词作品'), href: 'https://www.douyin.com/video/67890',
    closest: () => null, querySelectorAll: () => [],
  }
  const ownLink = { ...searchLink, innerText: '本人作品', href: 'https://www.douyin.com/video/12345' }
  const worksList = { ...visible('作品'), querySelectorAll: (selector: string) => selector === 'a[href]' ? [ownLink] : [] }
  const accountRow = (name: string, checked: boolean) => ({ ...visible(name),
    getAttribute: (key: string) => key === 'aria-checked' ? String(checked) : null,
    querySelector: (selector: string) => selector.includes('account-name-') ? visible(name) : null,
  })
  const selected = accountRow('测试创作者🙂', true)
  const other = accountRow('另一个创作者', false)
  const unselected = accountRow('测试创作者🙂', false)
  const staleSelection = accountRow('另一个创作者', true)
  const metricsRows = [['播放量', '21'], ['点赞量', '5'], ['评论量', '0'], ['分享量', '--']].map(([label, value]) => ({
    ...visible(''), querySelectorAll: (selector: string) => selector.includes('__title-') ? [visible(label!)] : [visible(value!)],
  }))
  const author = visible('测试用户')
  const badge = visible('作者标识')
  const body = visible('测试评论正文')
  const identity = { ...visible('测试用户 作者标识'), nextElementSibling: body,
    querySelectorAll: (selector: string) => selector === 'a' ? [author] : [],
  }
  const row = { ...visible('测试用户 作者标识 测试评论正文 昨天 回复'),
    matches: (selector: string) => selector === '[data-e2e="comment-item"]',
    querySelector: (selector: string) => selector === '.comment-item-info-wrap' ? identity : null,
    querySelectorAll: (selector: string) => selector.includes('content') ? [badge] : [],
  }
  const list = { ...visible('评论列表'), querySelectorAll: (selector: string) => row.matches(selector) ? [row] : [] }
  let url = ''
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {},
    getURL: () => url,
    async loadURL(value: string) {
      const target = new URL(value)
      if (target.pathname.startsWith('/search/')) expect(target.searchParams.get('type')).toBe('video')
      url = value.replace('/user/self', '/user/fixture')
    },
    async executeJavaScriptInIsolatedWorld(_world: number, [script]: [{ code: string }]) {
      return runInNewContext(script.code, { document: page, location: new URL(url), URL })
    },
    debugger: {
      attach() {}, isAttached: () => true, detach() {},
      async sendCommand(method: string) {
        if (method === 'Input.dispatchKeyEvent') return {}
        return { nodes: [
          { role: { value: 'tab' }, name: { value: '私密作品' } },
          { role: { value: 'tab' }, name: { value: '观看历史' } },
          { role: { value: 'heading' }, name: { value: '测试创作者' }, properties: [{name: 'level', value: { value: 1 }}] },
          { role: { value: 'StaticText' }, name: { value: '抖音号：fixture' } },
        ] }
      },
    },
  })
  browser.create.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
  const driver = new SocialVideoBrowser('', '', '')
  const account = { platform: 'douyin-ops', profile: '86586e4e-d7dc-461d-8cbb-fbd9f694aa61', account: 'fixture' }
  const result = await driver.run('comment-regression', {
    ...account,
    action: 'list-comments', itemId: '12345', count: 1,
  })
  expect(result).toEqual({
    state: 'synced',
    items: [{ title: '测试评论正文', nickname: '测试用户', content: '测试评论正文' }],
  })
  expect(await driver.run('search-regression', { ...account, action: 'search-videos', keyword: '桌面收纳', count: 1 }))
    .toMatchObject({ state: 'synced', items: [{ title: '关键词作品', item_id: '67890' }] })
  expect(await driver.run('own-works-regression', { ...account, action: 'list-videos', count: 1 }))
    .toMatchObject({ state: 'synced', items: [{ title: '本人作品', item_id: '12345' }] })
  const metrics = await driver.run('metrics-regression', {
    ...account, action: 'video-data', itemIds: ['12345'],
  })
  expect(creatorReads).toBe(4)
  expect(metricReads).toBe(2)
  expect(metrics).toEqual({
    state: 'synced',
    items: [{ title: '测试视频', item_id: '12345', link: 'https://www.douyin.com/video/12345',
      statistics: { play_count: '21', digg_count: '5', comment_count: '0' } }],
  })
})


it.each(['retained', 'truncated', 'changed-before-submit', 'creator-menu-redirect', 'upload-in-progress'] as const)(
  'checks Douyin rich captions before submission (%s)',
  async mode => {
    const directory = await mkdtemp(join(tmpdir(), 'ipw-douyin-caption-'))
    const filename = '86586e4e-d7dc-461d-8cbb-fbd9f694aa61.mp4'
    const assetDir = join(directory, 'douyin-ops', 'assets')
    let url = ''
    let uploaded = false
    let submitted = 0
    let checkedCreator = 0
    let uploadVisits = 0
    let previewPolls = 0
    let lines = ['']
    let activeElement: object | null = null
    const caption = '开头 🚗\n\n第二段  保留空格与 <符号>\n收尾 #话题'
    const firstLine = {}
    const insertCaption = vi.fn((command: string, _showUI: boolean, supplied: string) => {
      expect(command).toBe('insertText')
      expect(supplied).toBe(caption.replaceAll('\n', '\u2028'))
      const paragraphs = supplied.split('\u2028')
      if (mode === 'truncated') paragraphs.pop()
      lines = [paragraphs.join('\u2028')]
      return true
    })
    const editor = {
      tagName: 'DIV', isContentEditable: true,
      get children() { return lines },
      get innerText() { return lines.map(line => line + '\u200B').join('\n') },
      get ownerDocument() { return document },
      getClientRects: () => [{}],
      matches: (selector: string) => selector === '.editor-comp-publish[contenteditable=true]',
      focus() { activeElement = editor },
      blur() { activeElement = null },
      querySelector: () => firstLine,
      contains: (node: object | null) => node === editor,
      querySelectorAll(selector: string) {
        return selector === ':scope > .ace-line' ? lines.map(line => ({ innerText: line + '\u200B' })) : []
      },
    }
    const visible = (innerText: string) => ({
      innerText, get ownerDocument() { return document }, getClientRects: () => [{}],
      getAttribute: () => null, querySelectorAll: () => [],
    })
    const submit = Object.assign(visible('发布'), {
      click() { throw new Error('publication must use the browser input event') },
      closest: (selector: string) => selector.includes('disabled') ? null : submit,
      scrollIntoView() {},
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 40 }),
      contains: (node: object) => node === submit,
    })
    const document = {
      get activeElement() { return activeElement },
      getSelection: () => ({ collapse: (node: object, offset: number) => { expect(node).toBe(firstLine); expect(offset).toBe(0) } }),
      execCommand: insertCaption,
      elementFromPoint: (x: number, y: number) => x === 60 && y === 40 ? submit : null,
      defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) },
      querySelectorAll(selector: string): unknown[] {
        if (selector === '[data-creator-account]') return [visible('抖音号：fixture')]
        if (selector.includes('#publish-editor') && uploaded) return [editor]
        if (selector === 'video' && uploaded) {
          previewPolls++
          if (mode === 'upload-in-progress' && previewPolls === 1) {
            expect(submitted).toBe(0)
            return []
          }
          return [Object.assign(visible(''), { readyState: 4, currentSrc: 'blob:fixture' })]
        }
        if (selector.includes('preview-button-') && uploaded) return [visible('重新上传')]
        if (selector === 'button, [role=button]') return [submit]
        if (selector.startsWith('[role=status], [role=alert]')) {
          if (submitted) return [visible('发布成功')]
          if (mode === 'changed-before-submit') lines.pop()
        }
        return []
      },
    }
    const insertText = vi.fn()
    const contents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {}, getURL: () => url, insertText,
      async loadURL(address: string) {
        url = address.replace('/user/self', '/user/fixture')
        if (url.endsWith('/creator-micro/content/upload')) uploadVisits++
      },
      async executeJavaScript(code: string) {
        return runInNewContext(code, { document, location: new URL(url), URL })
      },
      async executeJavaScriptInIsolatedWorld(_world: number, [script]: [{ code: string }]) {
        const result = runInNewContext(script.code, {
          document, location: new URL(url), URL,
        })
        if (mode === 'creator-menu-redirect' && script.code.includes(')("creatorIdentity",') && ++checkedCreator === 2)
          url = 'https://creator.douyin.com/creator-micro/message'
        return result
      },
      debugger: {
        attach() {}, isAttached: () => true, detach() {},
        async sendCommand(method: string, args?: { type?: string; x?: number; y?: number }) {
          if (method === 'Emulation.setFocusEmulationEnabled') return {}
          if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
          if (method === 'DOM.querySelectorAll') return { nodeIds: [2] }
          if (method === 'Input.dispatchMouseEvent') {
            expect(args).toMatchObject({ x: 60, y: 40 })
            if (args?.type === 'mouseReleased') submitted++
            return {}
          }
          if (method === 'DOM.setFileInputFiles') {
            uploaded = true
            url = 'https://creator.douyin.com/creator-micro/content/post/video'
            return {}
          }
          expect(method).toBe('Accessibility.getFullAXTree')
          return { nodes: [
            { role: { value: 'tab' }, name: { value: '私密作品' } },
            { role: { value: 'tab' }, name: { value: '观看历史' } },
            { role: { value: 'StaticText' }, name: { value: '抖音号：fixture' } },
          ] }
        },
      },
    })
    browser.create.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
    try {
      await mkdir(assetDir, { recursive: true })
      await writeFile(join(assetDir, filename), '')
      const result = await new SocialVideoBrowser(directory, '', '').run('publish-' + mode, {
        action: 'publish', platform: 'douyin-ops', profile: '86586e4e-d7dc-461d-8cbb-fbd9f694aa61',
        account: 'fixture', text: caption.replaceAll('\n', '\r\n'), video: filename,
      })
      expect(insertCaption).toHaveBeenCalledOnce()
      expect(insertText).not.toHaveBeenCalled()
      if (mode === 'retained' || mode === 'creator-menu-redirect' || mode === 'upload-in-progress') {
        expect(result).toMatchObject({ state: 'complete', phase: 'published' })
        expect(submitted).toBe(1)
        if (mode === 'creator-menu-redirect') expect(uploadVisits).toBe(2)
        if (mode === 'upload-in-progress') expect(previewPolls).toBeGreaterThanOrEqual(3)
      } else {
        expect(result).toMatchObject({ state: 'blocked', message: expect.stringContaining('尚未点击发布') })
        expect(submitted).toBe(0)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
)

it('opens the official account homepage with the Chromium browser identity before verifying a Channels sidebar profile', async () => {
  let url = 'about:blank'
  const loadURL = vi.fn(async (address: string) => { url = address })
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {},
    loadURL,
    async executeJavaScriptInIsolatedWorld() {
      expect(url).toBe('https://channels.weixin.qq.com/platform/')
      return { kind: 'identity', id: 'sph_fixture', name: '视频号验收' }
    },
  })
  browser.create.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
  const directory = fileURLToPath(new URL('../native/wechat-channels-browser/', import.meta.url))
  const driver = new SocialVideoBrowser('', directory, '')
  const result = await driver.run('channels-sidebar-identity', {
    platform: 'wechat-channels-ops', profile: '86586e4e-d7dc-461d-8cbb-fbd9f694aa61',
    channelsSidebar: true, account: 'sph_fixture', action: 'probe',
  })
  expect(result).toMatchObject({ state: 'verified', account: 'sph_fixture' })
  expect(loadURL).toHaveBeenCalledOnce()
  expect(browser.setUserAgent).toHaveBeenCalledWith(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
  )
})


it.each(['frame', 'projected shadow', 'login redirect', 'upload prefill', 'existing caption', 'changed caption'] as const)('opens the Channels editor directly in the verified profile (%s)', async mode => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-channels-composer-'))
  const identityDir = fileURLToPath(new URL('../native/wechat-channels-browser/', import.meta.url))
  const origin = 'https://channels.weixin.qq.com'
  const filename = '86586e4e-d7dc-461d-8cbb-fbd9f694aa61.mp4'
  const assets = join(directory, 'wechat-channels-ops', 'assets')
  let url = 'about:blank', uploaded = false, presses = 0, disabledChecks = 0
  const visits: string[] = []
  const caption = ['upload prefill', 'existing caption', 'changed caption'].includes(mode) ? '已确认的文案\n#视频号' : ''
  const prefill = '平台添加的文字'
  let currentCaption = mode === 'existing caption' ? '之前的草稿内容' : ''
  let focused: object | null = null
  const selectNodeContents = vi.fn()
  const editor = {
    get ownerDocument() { return child },
    tagName: 'DIV', isContentEditable: true,
    get innerText() { return currentCaption },
    getClientRects: () => [{}], matches: () => false,
    focus() { focused = editor }, blur() { focused = null },
    contains: (node: object | null) => node === editor,
  }
  const window = { getComputedStyle: () => ({ visibility: 'visible' }) }
  const node = (label: string, ownerDocument: object) => ({
    ownerDocument, innerText: label, getClientRects: () => [{}], getAttribute: () => null, closest: () => null,
  })
  const posted = {
    get ownerDocument() { return document },
    getClientRects: () => [{}],
    querySelector: (selector: string) => selector === '.tip-icon.success' ? {} : node('已发表', document),
  }
  const document = {
    defaultView: window,
    elementFromPoint: () => mode === 'frame' ? frame : shell,
    querySelectorAll(selector: string): object[] {
      if (selector === 'iframe') return url.endsWith('/post/create') ? [frame] : []
      if (selector === 'button, [role=button]') return [home]
      if (selector === '.common-toptip' && presses) return [posted]
      return []
    },
  }
  const home = {
    ...node('发表视频', document),
    click() { throw new Error('Homepage card document detached while entering the composer') },
  }
  const child = {
    get defaultView() { return { ...window, frameElement: frame } },
    get activeElement() { return focused },
    createRange: () => ({ selectNodeContents }),
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    execCommand(command: string, _ui: boolean, text: string) {
      expect(command).toBe('insertText')
      expect(focused).toBe(editor)
      currentCaption = text
      return true
    },
    location: new URL(origin + '/micro/content/post/create'),
    elementFromPoint: () => publish,
    querySelectorAll(selector: string): object[] {
      if (selector === 'button, [role=button]') return [publish]
      if (selector.includes('.post-desc-box')) return [editor]
      if (selector === 'video' && uploaded) return [{ currentSrc: origin + '/test.mp4', readyState: 4, videoWidth: 640, duration: 8 }]
      return []
    },
  }
  const frame = { contentDocument: child, ownerDocument: document, clientLeft: 1, clientTop: 2, getBoundingClientRect: () => ({ left: 40, top: 30 }) }
  const shell = { shadowRoot: { elementFromPoint: () => publish } }
  const publish = {
    ...node('发表', child),
    closest(selector: string) {
      if (selector === '.weui-desktop-btn_disabled' && ++disabledChecks === 1) {
        expect(presses).toBe(0)
        return this
      }
      return null
    },
    contains: (hit: object) => hit === publish,
    scrollIntoView() {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 80, height: 60 }),
    click() { throw new Error('Expected a browser pointer event inside the composer frame') },
  }
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {}, getURL: () => url, isDestroyed: () => false,
    async loadURL(address: string) {
      visits.push(address)
      url = mode === 'login redirect' && address.endsWith('/post/create') ? origin + '/login.html' : address
      throw Object.assign(new Error('Navigation replaced'), { code: 'ERR_ABORTED' })
    },
    async executeJavaScriptInIsolatedWorld() { return { kind: 'identity', id: 'sph_fixture', name: '视频号验收' } },
    async executeJavaScript(code: string) {
      if (mode === 'changed caption' && code.includes(')("submit",')) currentCaption = '被替换的文案'
      return runInNewContext(code, { document, URL, location: new URL(url) })
    },
    debugger: {
      attach() {}, isAttached: () => true, detach() {},
      async sendCommand(method: string, args?: { type?: string; x?: number; y?: number }) {
        if (method === 'Runtime.evaluate') return { result: { objectId: 'video-input' } }
        if (method === 'DOM.setFileInputFiles') {
          uploaded = true
          if (mode === 'upload prefill' || mode === 'changed caption') currentCaption = prefill
        }
        if (method === 'Input.dispatchMouseEvent') {
          expect(args).toMatchObject(mode === 'frame' ? { x: 91, y: 82 } : { x: 50, y: 50 })
          if (args?.type === 'mouseReleased') presses++
        }
        return {}
      },
    },
  })
  browser.create.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
  try {
    await mkdir(assets, { recursive: true })
    await writeFile(join(assets, filename), '')
    const result = await new SocialVideoBrowser(directory, identityDir, '').run('channels-frame-publish', {
      platform: 'wechat-channels-ops', profile: '86586e4e-d7dc-461d-8cbb-fbd9f694aa61', account: 'sph_fixture',
      channelsSidebar: true, action: 'publish', text: caption, video: filename,
    })
    expect(visits).toEqual([origin + '/platform/', origin + '/platform/post/create'])
    if (mode === 'login redirect') {
      expect(result).toEqual({ state: 'blocked', message: '视频号登录已失效，请在账号管理对所选账号重新扫码登录' })
      expect(uploaded).toBe(false)
      expect(presses).toBe(0)
      return
    }
    if (mode === 'existing caption') {
      expect(result).toEqual({ state: 'blocked', message: '平台输入框已有其他文本' })
      expect(currentCaption).toBe('之前的草稿内容')
      expect(selectNodeContents).not.toHaveBeenCalled()
      expect(presses).toBe(0)
      return
    }
    if (mode === 'changed caption') {
      expect(result).toEqual({ state: 'blocked', message: '视频号文案在提交前发生变化，尚未点击发表' })
      expect(presses).toBe(0)
      return
    }
    if (mode === 'upload prefill') {
      expect(currentCaption).toBe(caption)
      expect(selectNodeContents).toHaveBeenCalledExactlyOnceWith(editor)
    }
    expect(result, JSON.stringify(result)).toMatchObject({ state: 'complete', phase: 'published', url: origin + '/platform/post/list' })
    expect(presses).toBe(1)
    expect(disabledChecks).toBeGreaterThanOrEqual(2)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
