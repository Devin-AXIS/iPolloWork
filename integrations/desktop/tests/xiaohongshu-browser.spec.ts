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

async function publish(initialBody: string, initialTitle = image.slice(0, -4), component: 'absent' | 'ready' | 'disabled' = 'absent',
  confirmation: 'toast' | 'new-card' | 'old-card' | 'two-cards' | 'review-card' | 'old-review-card' = 'toast',
  editor: 'plain' | 'paragraphs' | 'creator' | 'cleared' | 'truncated' | 'changed' = 'plain') {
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
    class Break extends Element {
      nodeType = 1
      classList = { contains: (name: string) => name === 'ProseMirror-trailingBreak' }
    }
    class Text {
      nodeType = 3
      constructor(public textContent: string) {}
    }
    class Suggestion extends Element {
      tagName = 'SPAN'
      readonly nodeType = 1
      classList = { contains: (name: string) => name === 'suggestion' }
      get textContent() { return this.innerText }
      get childNodes() { return [new Text(this.innerText)] }
    }
    class Paragraph extends Element {
      nodeType = 1
      tagName = 'P'
      childNodes: Array<Text | Break | Suggestion>
      constructor(line: string, decorateTopic = false) {
        super(line)
        const topic = decorateTopic && /#[^#\s]+$/.exec(line)
        this.childNodes = topic ? [new Text(line.slice(0, topic.index)), new Suggestion(topic[0])]
          : line ? [new Text(line), new Break('')] : [new Break('')]
      }
    }
    class Input extends Element {
      value = initialTitle
      maxLength = 20
      focus() { [focused, selected] = [this, false] }
      select() { selected = true }
    }
    class Textarea extends Input {}
    class Body extends Element {
      classList = { contains: (name: string) => editor === 'creator' && name === 'tiptap' }
      isContentEditable = true
      children: Paragraph[] = []
      get childNodes() { return this.children }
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
    const confirmedTitle = '已确认的标题'
    const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000)
    const twoDigits = (n: number) => String(n).padStart(2, '0')
    const timestamp = [minute.getFullYear(), twoDigits(minute.getMonth() + 1), twoDigits(minute.getDate())].join('-') +
      ' ' + [twoDigits(minute.getHours()), twoDigits(minute.getMinutes())].join(':')
    let activeTab = '已发布'
    const publishedTab = Object.assign(new Element('已发布'), { click() { activeTab = '已发布' } })
    const reviewTab = Object.assign(new Element('审核中'), { click() { activeTab = '审核中' } })
    const card = (text: string) => Object.assign(new Element(''), { querySelector(selector: string) {
      return new Element(selector === '.note-card__time' ? timestamp : selector === '.note-card__tag' ? activeTab : text)
    } })
    const globals = {
      URL,
      HTMLInputElement: Input,
      HTMLTextAreaElement: Textarea,
      HTMLElement: Element,
      HTMLBRElement: Break,
      getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
      getSelection: () => ({ focusNode: focused, removeAllRanges() {}, addRange() { selected = true } }),
      document: {
        body: { innerText: '' },
        createRange: () => ({ selectNodeContents() {} }),
        createTextNode: (value: string) => new Text(value),
        createElement(tag: string) {
          const makeNode = () => ({ className: '', outerHTML: '', innerHTML: '' })
          if (tag === 'br') return Object.assign(new Break(''), {
            className: '', get outerHTML() { return '<br>' },
          })
          const nodes: Array<Text | ReturnType<typeof makeNode>> = []
          return { className: '', append: (node: Text | ReturnType<typeof makeNode>) => nodes.push(node),
            get outerHTML() { return '<' + tag + ' class="' + this.className + '">' + this.innerHTML + '</' + tag + '>' },
            get innerHTML() {
              return nodes.map(node => node instanceof Text ? node.textContent.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
                : node instanceof Break && node.className ? '<br class="' + node.className + '">' : node.outerHTML).join('')
            } }
        },
        execCommand(command: string, _showUI?: boolean, html?: string) {
          if (command === 'insertHTML' && focused instanceof Body && html !== undefined) {
            const decode = (value: string) => value.replaceAll('&lt;', '<').replaceAll('&amp;', '&')
            if (editor === 'creator') {
              const paragraphs = Array.from(html.matchAll(/<p class="">([^]*?)<\/p>/g))
              focused.children = paragraphs.map((p, index) => new Paragraph(decode(p[1]!.replace(/^<br>$/, '')), index === paragraphs.length - 1))
              focused.innerText = focused.children.map(p => p.innerText).join('\n\n')
              return true
            }
            const text = decode(html.replaceAll('<br>', '\n'))
            if (editor === 'paragraphs') {
              focused.children = text.split('\n').map(line => new Paragraph(line.replaceAll(' ', '\u00A0')))
              focused.innerText = focused.children.map(paragraph => paragraph.innerText).join('\n\n')
            } else focused.innerText = editor === 'truncated' ? text.slice(0, -2) : editor === 'cleared' ? '' : text
            return true
          }
          if (command !== 'insertLineBreak' || !(focused instanceof Body)) return false
          focused.innerText += '\n'
          return true
        },
        querySelectorAll(query: string) {
          if (query.startsWith('button,')) return controls
          if (query.startsWith('input[placeholder')) return [title]
          if (query.startsWith('#post-textarea')) return [body]
          if (query.startsWith('[role=status]')) {
            if (!submitted && editor === 'changed') body.innerText = body.innerText.slice(0, -2)
            if (submitted && confirmation === 'toast') return [receipt()]
          }
          if (new URL(url).pathname === '/new/note-manager') {
            if (query === '.tab-list > .tab-item') return [publishedTab, reviewTab]
            if (query === '.tab-list > .tab-item.tab-item--active') return [activeTab === '审核中' ? reviewTab : publishedTab]
            if (query.startsWith('[data-empty]')) return [new Element('没有找到相关笔记')]
            if (query === '.notes-container .note-card') {
              if (activeTab === '审核中') return confirmation === 'old-review-card' || (submitted && confirmation === 'review-card')
                ? [card(confirmedTitle)] : []
              if (confirmation === 'old-card') return [card(confirmedTitle)]
              if (submitted && confirmation === 'new-card') return [card(confirmedTitle)]
              if (submitted && confirmation === 'two-cards') return [card(confirmedTitle), card(confirmedTitle)]
              return [card('另一条已发布的笔记')]
            }
          }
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
        async sendCommand(method: string, arguments_: { selector?: string } = {}) {
          if (method === 'Accessibility.getFullAXTree') return { nodes: ['创作服务平台', '创作者', '小红书号：fixture'].map(value => ({
            role: { value: 'StaticText' }, name: { value },
          })) }
          if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
          if (method === 'DOM.querySelectorAll') {
            return { nodeIds: arguments_.selector === 'input[type=file]' ? [42] : component === 'absent' ? [] : [43] }
          }
          if (method === 'Accessibility.queryAXTree') return { nodes: [{ name: { value: '发布' }, backendDOMNodeId: 56,
            properties: component === 'disabled' ? [{ name: 'disabled', value: { value: true } }] : [] }] }
          if (method === 'DOM.resolveNode') return { object: { objectId: 'visible-platform-publish' } }
          if (method === 'Runtime.callFunctionOn') {
            submitted++
            return { result: { value: true } }
          }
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

it('verifies paragraphs, native trailing caret breaks and browser spacing without losing the approved text', async () => {
  expect(await publish('', undefined, 'ready', 'toast', 'paragraphs')).toMatchObject({
    result: { state: 'complete', url: resultUrl }, submitted: 1,
  })
})

it('preserves creator paragraphs and an inline topic suggestion when checking the exact text', async () => {
  expect(await publish('', undefined, 'ready', 'toast', 'creator')).toMatchObject({
    result: { state: 'complete', url: resultUrl }, submitted: 1,
  })
})

it('keeps the publish control untouched when the editor clears, truncates or changes the confirmed body', async () => {
  expect(await publish('', undefined, 'ready', 'toast', 'cleared')).toMatchObject({
    result: { state: 'blocked', message: '小红书创作页清空了刚写入的正文' }, submitted: 0,
  })
  expect(await publish('', undefined, 'ready', 'toast', 'truncated')).toMatchObject({
    result: { state: 'blocked', message: '小红书正文输入框未保留完整的任务内容' }, submitted: 0,
  })
  expect(await publish('', undefined, 'ready', 'toast', 'changed')).toMatchObject({
    result: { state: 'blocked', message: '提交前小红书正文与确认内容不一致' }, submitted: 0,
  })
})

it('submits once through the official component and waits when its publish button is disabled', async () => {
  expect(await publish('', undefined, 'ready')).toMatchObject({ result: { state: 'complete', url: resultUrl }, submitted: 1 })
  expect(await publish('', undefined, 'disabled')).toMatchObject({ result: { state: 'blocked' }, submitted: 0 })
})

it('verifies a new unique published card when the editor does not show a receipt', async () => {
  expect(await publish('', undefined, 'ready', 'new-card')).toMatchObject({
    result: { state: 'complete', url: 'https://creator.xiaohongshu.com/new/note-manager' }, submitted: 1,
  })
  for (const kind of ['old-card', 'two-cards'] as const) {
    expect(await publish('', undefined, 'ready', kind)).toMatchObject({ result: { state: 'unknown' }, submitted: 1 })
  }
})

it('recognizes a new official review card and excludes a pre-existing same-title card', async () => {
  expect(await publish('', undefined, 'ready', 'review-card')).toMatchObject({ result: { state: 'reviewing' }, submitted: 1 })
  expect(await publish('', undefined, 'ready', 'old-review-card')).toMatchObject({ result: { state: 'unknown' }, submitted: 1 })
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

it('accepts the same profile-search keyword when the website percent-encodes it twice', async () => {
  const { result, inputEvents } = await readCommunitySearch(true, 'fixture', encodeURIComponent('关键词'))
  expect(result).toMatchObject({ state: 'found', results: [{ url: resultUrl, title: '关键词对应的帖子' }] })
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
        document: { body: { innerText: url === home ? '近7日\n粉丝数\n99'
          : url.endsWith('/statistics/content') && showWorks ? '累计获赞\n425\n累计收藏\n67'
          : '笔记数据\n近30日\n粉丝数\n102' },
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

it('reads cumulative dashboard metrics even when published works were already observed', async () => {
  expect(await readAnalytics('0', true)).toEqual({
    result: { state: 'analytics', actualAccount: '创作者', actualProfileId: 'fixture',
      followers: 0, likes: 425, collections: 67, worksObserved: true,
      articles: [{ title: '测试笔记', url: '', views: 0, likes: 25, collections: null, comments: 3 }] },
    navigation: ['笔记管理', '已发布', '数据看板', '内容分析'],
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
