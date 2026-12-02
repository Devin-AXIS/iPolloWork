import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { XiaohongshuBrowser } from '../src/xiaohongshu-browser.ts'

const native = vi.hoisted(() => ({ window: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: function () { return native.window() },
  session: { fromPartition: () => ({ setPermissionCheckHandler() {}, setPermissionRequestHandler() {} }) },
}))
vi.mock('node:timers/promises', () => ({
  setTimeout: async (_milliseconds: number, value?: unknown) => {
    if (value === null) await new Promise<void>(resolve => setImmediate(resolve))
    return value
  },
}))

const profile = '86586e4e-d7dc-461d-8cbb-fbd9f694aa61'
const jobId = '4a73ed03-2885-4990-9424-98d658bf2ef9'
const image = 'fixture-image.png'
const resultUrl = 'https://www.xiaohongshu.com/explore/fixture123'
const bodyText = '第一段文案\n\n第二段文案\n#图片话题'

async function publish(initialBody: string, initialTitle = image.slice(0, -4)) {
  const root = await mkdtemp(join(tmpdir(), 'xhs-publish-fixture-'))
  try {
    const media = join(root, 'xiaohongshu-ops', 'media', jobId)
    await mkdir(media, { recursive: true })
    await writeFile(join(media, image), 'fixture')
    let url = ''
    let focused: Input | Body | undefined
    let selected = false
    let submitted = 0

    class Element {
      constructor(public innerText: string) {}
      getClientRects() { return [{}] }
      getAttribute() { return null }
      closest() { return null }
    }
    class Input extends Element {
      value = initialTitle
      maxLength = 20
      focus() { [focused, selected] = [this, false] }
      select() { selected = true }
    }
    class Textarea extends Input {}
    class Body extends Element {
      isContentEditable = true
      focus() { [focused, selected] = [this, false] }
      querySelector() { return null }
      contains(node: unknown) { return node === this }
    }
    const title = new Input('')
    const body = new Body(initialBody)
    const controls = [Object.assign(new Element('上传图文'), { click() {} }),
      Object.assign(new Element('发布'), { click() { submitted++ } })]
    const receipt = () => Object.assign(new Element('发布成功'), { querySelectorAll() {
      return [Object.assign(new Element('查看笔记'), { href: resultUrl })]
    } })
    const globals = {
      URL,
      HTMLInputElement: Input,
      HTMLTextAreaElement: Textarea,
      getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
      getSelection: () => ({ focusNode: focused, removeAllRanges() {}, addRange() { selected = true } }),
      document: {
        body: { innerText: '' },
        createRange: () => ({ selectNodeContents() {} }),
        execCommand(command: string) {
          if (command !== 'insertLineBreak' || !(focused instanceof Body)) return false
          focused.innerText += '\n'
          return true
        },
        querySelectorAll(query: string) {
          if (query.startsWith('button,')) return controls
          if (query.startsWith('input[placeholder')) return [title]
          if (query.startsWith('#post-textarea')) return [body]
          if (query.startsWith('[role=status]') && submitted) return [receipt()]
          return []
        },
      },
    }
    const contents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
      getURL: () => url,
      async loadURL(value: string) { url = value },
      async executeJavaScriptInIsolatedWorld(_world: number, [{ code }]: [{ code: string }]) {
        return runInNewContext(code, { ...globals, location: new URL(url) })
      },
      async insertText(text: string) {
        if (focused instanceof Input) focused.value = (selected ? '' : focused.value) + text
        else if (focused) focused.innerText = (selected ? '' : focused.innerText) + text.replaceAll('\n', '\n\n')
        selected = false
      },
      debugger: {
        attach() {}, isAttached: () => true, detach() {},
        async sendCommand(method: string) {
          if (method === 'Accessibility.getFullAXTree') return { nodes: ['创作服务平台', '创作者', '小红书号：fixture'].map(value => ({
            role: { value: 'StaticText' }, name: { value },
          })) }
          if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
          if (method === 'DOM.querySelectorAll') return { nodeIds: [42] }
        },
      },
    })
    native.window.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
    const result = await new XiaohongshuBrowser(root).run('fixture-run', {
      action: 'publish', profile, name: '创作者', number: 'fixture', jobId, kind: 'image',
      files: [image], title: '已确认的标题', body: '第一段文案\n\n第二段文案', topics: ['图片话题'],
    })
    return { result, title: title.value, body: body.innerText, submitted }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

it('replaces the upload filename and empty editor markup with the approved multiline post', async () => {
  expect(await publish('\n\u200B')).toEqual({
    result: { state: 'complete', url: resultUrl }, title: '已确认的标题', body: bodyText, submitted: 1,
  })
})

it('blocks a publish when the platform restored unrelated title or body content', async () => {
  expect(await publish('', '平台已保存的标题')).toMatchObject({
    result: { state: 'blocked', message: '小红书标题输入框已有其他内容，请检查后重试' }, title: '平台已保存的标题', submitted: 0,
  })
  expect(await publish('平台已保存的正文')).toMatchObject({
    result: { state: 'blocked', message: '小红书正文输入框已有其他内容，请检查后重试' }, body: '平台已保存的正文', submitted: 0,
  })
})

async function readCommunitySearch(searchByProfile = false, publicNumber = 'fixture', returnedKeyword?: string) {
  const creatorUrl = 'https://creator.xiaohongshu.com/new/home'
  const communityUrl = 'https://www.xiaohongshu.com'
  const visits: string[] = []
  const inputEvents: string[] = []
  let activeUrl = creatorUrl
  let scrolled = false
  let focused = false
  const visible = { getClientRects: () => [{}], getAttribute: () => null }
  const link = (id: string, title: string) => ({
    ...visible, href: communityUrl + '/explore/' + id,
    closest: () => ({ ...visible, querySelector: (selector: string) => selector.startsWith('.title') ? { ...visible, innerText: title } : null }),
  })
  const profileLink = {
    ...visible, href: communityUrl + '/user/profile/fixture-owner',
    querySelector: (selector: string) => selector === '.channel' ? { ...visible, innerText: '我' } : null,
    click() { activeUrl = this.href; visits.push(new URL(this.href).pathname) },
  }
  const field = {
    ...visible, type: 'text', value: '', closest: () => null,
    focus() { focused = true }, select() {},
  }
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(),
    getURL: () => activeUrl,
    async loadURL(value: string) {
      visits.push(new URL(value).pathname)
      if (value.includes('/search_result') && searchByProfile) return
      activeUrl = value
    },
    async insertText(value: string) { expect(focused).toBe(true); field.value = value; inputEvents.push('text') },
    async executeJavaScriptInIsolatedWorld(_world: number, [{ code }]: [{ code: string }]) {
      return runInNewContext(code, {
        URL, URLSearchParams, location: new URL(activeUrl), innerHeight: 850,
        window: { scrollBy() { scrolled = true } },
        getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
        document: { body: { innerText: '' }, get activeElement() { return focused ? field : null }, querySelectorAll(query: string) {
          if (query === 'li.user.side-bar-component a.link-wrapper[href]' && activeUrl.endsWith('/explore')) return [profileLink]
          if (query === 'input#search-input.search-input' && activeUrl === profileLink.href) return [field]
          if (query !== 'a[href]') return []
          if (activeUrl.endsWith('/explore') || activeUrl === profileLink.href) return [link('notsearch', '社区推荐')]
          return scrolled ? [] : [link('fixture123', '关键词对应的帖子')]
        } },
      })
    },
    debugger: { attach() {}, isAttached: () => true, detach() {}, async sendCommand(method: string, key?: { key: string; type: string }) {
      if (method === 'Input.dispatchKeyEvent') {
        expect(key?.key).toBe('Enter')
        inputEvents.push(key!.type)
        if (key!.type === 'keyDown') {
          expect(activeUrl).toBe(profileLink.href)
          const search = new URL('/search_result', communityUrl)
          search.searchParams.set('keyword', returnedKeyword ?? field.value)
          activeUrl = search.href
        }
        return {}
      }
      const number = activeUrl === profileLink.href ? publicNumber : 'fixture'
      return { nodes: ['创作服务平台', '创作者', `小红书号：${number}`].map(value => ({
        role: { value: 'StaticText' }, name: { value },
      })) }
    } },
  })
  native.window.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
  const result = await new XiaohongshuBrowser(tmpdir()).run('search-fixture', {
    action: 'search', profile, name: '创作者', number: 'fixture', keyword: '关键词', sort: 'general',
  })
  return { result, visits, inputEvents }
}

it('verifies the community account before opening the results URL and retains proven candidates', async () => {
  const { result, visits, inputEvents } = await readCommunitySearch()
  expect(result).toMatchObject({ state: 'found', results: [{ url: resultUrl, title: '关键词对应的帖子' }] })
  expect(visits).toEqual(['/new/home', '/explore', '/user/profile/fixture-owner', '/search_result'])
  expect(inputEvents).toEqual([])
}, 10_000)

it('uses the verified own-profile search box when the direct search fails', async () => {
  const { result, visits, inputEvents } = await readCommunitySearch(true)
  expect(result).toMatchObject({ state: 'found', results: [{ url: resultUrl, title: '关键词对应的帖子' }] })
  expect(visits).toEqual(['/new/home', '/explore', '/user/profile/fixture-owner', '/search_result'])
  expect(inputEvents).toEqual(['text', 'keyDown', 'keyUp'])
}, 12_000)

it('does not search when the community account differs from the bound account', async () => {
  const { result, inputEvents, visits } = await readCommunitySearch(true, 'different-profile')
  expect(result).toEqual({ state: 'blocked', message: '小红书社区登录了其他账号，请在账号浏览器切换回所选账号后重试' })
  expect(visits).toEqual(['/new/home', '/explore', '/user/profile/fixture-owner'])
  expect(inputEvents).toEqual([])
}, 10_000)

it('does not read results that render a different keyword after the native search', async () => {
  const { result, inputEvents } = await readCommunitySearch(true, 'fixture', '其他搜索词')
  expect(result).toEqual({ state: 'blocked', message: '小红书社区未打开本次关键词的搜索页' })
  expect(inputEvents).toEqual(['text', 'keyDown', 'keyUp'])
}, 12_000)

async function readAnalytics(followers: string, showWorks = false) {
  let url = ''
  let expanded = false
  let published = false
  const navigation: string[] = []
  const creator = 'https://creator.xiaohongshu.com'
  const home = creator + '/new/home'
  const manager = creator + '/new/note-manager'
  const node = (innerText: string, onClick?: () => void) => ({
    tagName: 'SPAN', innerText, getClientRects: () => [{}], getAttribute: () => null, closest: () => null, click: onClick,
  })
  const header = node('数据看板', () => { expanded = true; navigation.push('数据看板') })
  const content = node('内容分析', () => { url = creator + '/statistics/content'; navigation.push('内容分析') })
  const workMenu = node('笔记管理', () => { url = manager; navigation.push('笔记管理') })
  const publishedTab = node('已发布', () => { published = true; navigation.push('已发布') })
  const stat = (path: string, count: string) => ({ ...node(count), querySelector(selector: string) {
    if (selector === ':scope > span') return node(count)
    if (selector === ':scope > svg[viewBox="0 0 16 16"] path') return { getAttribute: (name: string) => name === 'd' ? path : null }
    return null
  } })
  const work = { ...node(''),
    querySelector: (selector: string) => selector === '.note-card__title-group > span.note-card__title' ? node('测试笔记') : null,
    querySelectorAll: (selector: string) => selector === '.note-card__row--stats > div.note-card__stat' ? [
      stat('M8.28672 5.15797C8.28672 5.34633', '121'),
      stat('M3.18233 10.985C3.35772 11.2674', '3'),
      stat('M3.25611 3.91336L3.256 3.91346', '25'),
      stat('M7.99902 3.83398C9.66303 3.8341', '0'),
      stat('M10.8848 14.2322C11.2798 14.4046', '1.2万'),
    ] : [],
  }
  const profileTotals = [
    { ...node(''), children: [node(followers), node('粉丝数')] },
    { ...node(''), children: [node('888'), node('获赞与收藏')] },
  ]
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(), getURL: () => url,
    async loadURL(value: string) { url = value },
    async executeJavaScriptInIsolatedWorld(_world: number, [{ code }]: [{ code: string }]) {
      return runInNewContext(code, {
        URL, location: new URL(url), getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
        document: { body: { innerText: url === home ? '近7日\n粉丝数\n99' : '笔记数据\n近30日\n粉丝数\n102' },
          querySelectorAll(selector: string) {
            if (selector === '.description-text > div' && url === home) return profileTotals
            if (selector === '.d-sub-menu__header') return [header]
            if (selector === '.d-sub-menu__content .d-menu-item .d-menu-item__title' && expanded) return [content]
            if (selector === '.menu-title-wrapper' && showWorks) return [workMenu]
            if (selector === '.tab-list > .tab-item' && url === manager) return [publishedTab]
            if (selector === '.tab-list > .tab-item.tab-item--active' && url === manager && published) return [publishedTab]
            if (selector === '.notes-container .note-card' && url === manager) return [work]
            return []
          },
        },
      })
    },
    debugger: {
      attach() {}, isAttached: () => true, detach() {},
      async sendCommand() {
        return { nodes: ['创作服务平台', '创作者', '小红书号：fixture'].map(value => ({ role: { value: 'StaticText' }, name: { value } })) }
      },
    },
  })
  native.window.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
  const result = await new XiaohongshuBrowser('').run('fixture-analytics', { action: 'analytics', profile, name: '创作者', number: 'fixture' })
  return { result, navigation }
}

it('opens the analytics submenu page and reports only a verified account total when works are unavailable', async () => {
  expect(await readAnalytics('1,234')).toEqual({
    result: { state: 'analytics', actualAccount: '创作者', actualProfileId: 'fixture',
      followers: 1234, likes: null, collections: null, articles: [], worksObserved: false },
    navigation: ['数据看板', '内容分析'],
  })
})

it('does not reinterpret abbreviated or malformed counts or period changes as an account total', async () => {
  for (const count of ['1.2万', '1,2']) {
    expect((await readAnalytics(count)).result).toMatchObject({ state: 'blocked' })
  }
})

it('recognizes published work cards, maps metrics by icon, and preserves absent links and unknown counters', async () => {
  expect(await readAnalytics('0', true)).toEqual({
    result: { state: 'analytics', actualAccount: '创作者', actualProfileId: 'fixture',
      followers: 0, likes: null, collections: null, worksObserved: true,
      articles: [{ title: '测试笔记', url: '', views: 0, likes: 25, collections: null, comments: 3 }] },
    navigation: ['笔记管理', '已发布'],
  })
})

async function inboxBrowser(action: 'sync-comments' | 'reply', requestedAuthor = '读者') {
  const community = 'https://www.xiaohongshu.com'
  const profileHref = community + '/user/profile/fixture-account'
  const notification = community + '/notification'
  const payloadUrl = resultUrl + '?source=notification'
  const remoteCommentId = 'comment-abcdef123456'
  const originalText = '请问这个怎么操作？'
  const replyText = '请看正文里的第一步。'
  let url = ''
  let replying = false
  let draft = ''
  let sent = 0
  const node = (innerText: string) => ({ innerText, getClientRects: () => [{}], getAttribute: () => null, closest: () => null })
  const anchor = (name: string, href: string) => ({ ...node(name), href, querySelector: () => node(name), click: () => { url = href } })
  const tab = { ...node('评论和@'), querySelectorAll: () => [node('评论和@')] }
  const inbox = (hint: string, body: string) => ({ ...node(''), querySelector(selector: string) {
    if (selector === ':scope > .interaction-hint > span') return node(hint)
    if (selector === ':scope > .user-info > a') return node(requestedAuthor)
    if (selector === ':scope > .interaction-content') return { ...node(body), click: () => { url = payloadUrl } }
    return null
  } })
  const replyOpen = { ...node('回复'), querySelector: () => node('回复'), click: () => { replying = true } }
  const submit = { ...node('发送'), disabled: false, click: () => { sent++ } }
  const authorWrapper = (author: string) => ({ ...node(author), querySelectorAll: () => [node(author)] })
  const child = { ...node(''), querySelector: (selector: string) => selector.endsWith(' > .content') ? node(replyText) : authorWrapper('创作者') }
  const parent = { querySelectorAll: () => sent ? [child] : [] }
  const noteRow = { ...node(''), id: remoteCommentId, closest: () => parent, querySelector(selector: string) {
    if (selector.endsWith(' > .content')) return node(originalText)
    if (selector.endsWith(' > .author-wrapper')) return authorWrapper('读者')
    if (selector.endsWith('.reply.icon-container')) return replyOpen
    return null
  } }
  const field = { ...node(''), get innerText() { return draft }, focus() {},
    getAttribute: (name: string) => name === 'data-placeholder' ? '回复 @读者…' : null,
    closest: () => ({ querySelector: () => submit }),
  }
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(), getURL: () => url,
    async loadURL(next: string) { url = next },
    async insertText(text: string) { draft = text },
    async executeJavaScriptInIsolatedWorld(_world: number, [{ code }]: [{ code: string }]) {
      return runInNewContext(code, {
        URL, location: new URL(url), getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
        window: { history: { back() { url = notification } } },
        document: { body: { innerText: '' }, querySelectorAll(selector: string) {
          if (selector === 'li.user.side-bar-component a.link-wrapper[href]') return [anchor('我', profileHref)]
          if (selector === 'a.link-wrapper.bottom-channel[href]') return [anchor('通知', notification)]
          if (selector === '.notification-page .reds-tab-item.active.tab-item') return [tab]
          if (selector === '.notification-page .main > .info') return [inbox('评论了你的笔记', originalText), inbox('回复了你的评论', '别人的作品')]
          if (selector === '.comments-container > .list-container > .parent-comment > .comment-item[id]') return [noteRow]
          if (selector === '.bottom .content-input[contenteditable=true]' && replying) return [field]
          return []
        } },
      })
    },
    debugger: { attach() {}, isAttached: () => true, detach() {}, async sendCommand() {
      return { nodes: ['创作服务平台', '创作者', '小红书号：fixture'].map(value => ({ role: { value: 'StaticText' }, name: { value } })) }
    } },
  })
  native.window.mockReturnValue({ webContents: contents, isDestroyed: () => false, destroy() {} })
  const accountArgs = { profile, name: '创作者', number: 'fixture' }
  const result = await new XiaohongshuBrowser('').run('fixture-inbox', action === 'sync-comments' ? { ...accountArgs, action }
    : { ...accountArgs, action, url: payloadUrl, body: replyText, targetCommentId: remoteCommentId, targetAuthor: requestedAuthor, targetCommentText: originalText })
  return { result, sent }
}

it('reads received comments only after tying an owned notification to the actual note and stable comment', async () => {
  expect(await inboxBrowser('sync-comments')).toEqual({
    result: { state: 'comments', actualAccount: '创作者', actualProfileId: 'fixture', comments: [{
      remoteCommentId: 'comment-abcdef123456', remoteAuthor: '读者', body: '请问这个怎么操作？', targetUrl: resultUrl + '?source=notification',
    }] }, sent: 0,
  })
})

it('replies once to the exact saved comment and stops before sending when the author differs', async () => {
  expect(await inboxBrowser('reply')).toEqual({ result: { state: 'complete', url: resultUrl + '?source=notification' }, sent: 1 })
  expect(await inboxBrowser('reply', '其他作者')).toMatchObject({ result: { state: 'blocked' }, sent: 0 })
})
