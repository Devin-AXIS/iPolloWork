import { BrowserWindow, session, type WebContents } from 'electron'
import { readdir, realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { socialBrowserPartition, socialLoginTree } from './social-login.ts'

const creator = 'https://creator.xiaohongshu.com'
const community = 'https://www.xiaohongshu.com'
const notePath = /^\/(?:explore|discovery\/item|search_result)\/[a-zA-Z0-9_-]{6,100}\/?$/
const account = { profile: z.uuid(), name: z.string().min(1).max(100), number: z.string().min(1).max(200) }
const request = z.discriminatedUnion('action', [
  z.object({ ...account, action: z.literal('probe') }).strict(),
  z.object({ ...account, action: z.literal('analytics') }).strict(),
  z.object({ ...account, action: z.literal('search'), keyword: z.string().trim().min(1).max(100),
    sort: z.enum(['general', 'newest', 'likes', 'comments', 'collections']) }).strict(),
  z.object({ ...account, action: z.literal('publish'), jobId: z.uuid(), kind: z.enum(['image', 'video']),
    title: z.string().min(1).max(100), body: z.string().min(1).max(10000), topics: z.array(z.string().max(50)).max(10),
    files: z.array(z.string().max(300)).min(1).max(9) }).strict(),
  z.object({ ...account, action: z.literal('comment'), url: z.string().url().max(2000),
    body: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ ...account, action: z.literal('sync-comments') }).strict(),
  z.object({ ...account, action: z.literal('reply'), url: z.string().url().max(2000),
    body: z.string().trim().min(1).max(1000), targetCommentId: z.string().regex(/^(?:comment-)?[a-f0-9]{10,100}$/i),
    targetAuthor: z.string().trim().min(1).max(200), targetCommentText: z.string().trim().min(1).max(2000) }).strict(),
])

interface InboxCandidate { remoteAuthor: string; body: string }
interface InboxComment extends InboxCandidate { remoteCommentId: string; targetUrl: string }

function platformUrl(raw: string): URL | undefined {
  const url = URL.parse(raw)
  if (url && !url.username && !url.password && [creator, community].includes(url.origin)) return url
}

/** Runs in an isolated world on the platform page. It reads visible controls and never sees host storage. */
function visiblePage(command: string, expected: string = '', currentText?: string) {
  const visible = (element: Element) => {
    const style = getComputedStyle(element)
    return element.getClientRects().length > 0 && style.visibility === 'visible' && style.display !== 'none'
  }
  const label = (element: Element) => element.getAttribute('aria-label') || (element as HTMLElement).innerText?.trim() || ''
  const control = (text: string) => Array.from(document.querySelectorAll('button, a, [role=button], [role=tab], [role=option], span'))
    .find(element => visible(element) && label(element) === text && !element.closest('[disabled], [aria-disabled=true]')) as HTMLElement | undefined
  const text = document.body?.innerText ?? ''
  const challenge = /(?:请完成安全验证|请完成验证|拖动滑块|访问异常|请扫码登录|扫码登录小红书)/.test(text) ||
    /\/(?:login|verify|captcha)(?:\/|$)/.test(location.pathname)
  if (challenge) return { blocked: true }
  if (command === 'community-comment-link') {
    if (location.origin !== 'https://www.xiaohongshu.com' || !/^\/explore\/?$/.test(location.pathname)) return null
    const profile = expected === 'profile' || expected === 'profile-click'
    const selector = profile ? 'li.user.side-bar-component a.link-wrapper[href]' : 'a.link-wrapper.bottom-channel[href]'
    const links = [...document.querySelectorAll<HTMLAnchorElement>(selector)].flatMap(link => {
      if (!visible(link)) return []
      const name = link.querySelector('.channel')
      const url = URL.parse(link.href)
      if (!name || !visible(name) || !url || url.origin !== location.origin || url.username || url.password) return []
      const matched = profile ? label(name) === '我' && /^\/user\/profile\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
        : label(name) === '通知' && /^\/notification\/?$/.test(url.pathname)
      return matched ? [{ href: url.href, link }] : []
    })
    if (links.length !== 1) return null
    if (expected.endsWith('-click')) { links[0]!.link.click(); return true }
    return links[0]!.href
  }
  if (command.startsWith('inbox-')) {
    if (location.origin !== 'https://www.xiaohongshu.com') return null
    if (command === 'inbox-candidates' || command === 'inbox-open') {
      if (!/^\/notification\/?$/.test(location.pathname)) return null
      const tab = [...document.querySelectorAll('.notification-page .reds-tab-item.active.tab-item')]
        .find(node => visible(node) && [...node.querySelectorAll('.badge-container span')].some(span => visible(span) && label(span) === '评论和@'))
      if (!tab) return null
      const entries = [...document.querySelectorAll('.notification-page .main > .info')].flatMap(info => {
        const hint = info.querySelector(':scope > .interaction-hint > span')
        const author = info.querySelector(':scope > .user-info > a')
        const body = info.querySelector<HTMLElement>(':scope > .interaction-content')
        if (!visible(info) || !hint || !author || !body || ![hint, author, body].every(visible) || label(hint) !== '评论了你的笔记') return []
        const remoteAuthor = label(author).trim(), content = label(body).trim()
        return remoteAuthor && remoteAuthor.length <= 200 && content && content.length <= 2000 ? [{ remoteAuthor, body: content, element: body }] : []
      })
      if (command === 'inbox-candidates') return entries.length ? entries.map(({ remoteAuthor, body }) => ({ remoteAuthor, body })) : null
      const target: InboxCandidate = JSON.parse(expected)
      const matched = entries.filter(item => item.remoteAuthor === target.remoteAuthor && item.body === target.body)
      if (matched.length !== 1) return null
      matched[0]!.element.click()
      return true
    }
    if (!/^\/(?:explore|discovery\/item|search_result)\/[a-zA-Z0-9_-]{6,100}\/?$/.test(location.pathname)) return null
    if (command === 'inbox-back') { window.history.back(); return true }
    const target: InboxCandidate & { remoteCommentId?: string; actualAccount?: string } = JSON.parse(expected)
    const bodyNode = (row: Element) => row.querySelector(':scope > .comment-inner-container > .right > .content')
    const matchesAuthor = (row: Element, author: string) => {
      const wrapper = row.querySelector(':scope > .comment-inner-container > .right > .author-wrapper')
      return wrapper && [wrapper, ...wrapper.querySelectorAll('a, span')].some(node => visible(node) && label(node).trim() === author)
    }
    const rows = [...document.querySelectorAll('.comments-container > .list-container > .parent-comment > .comment-item[id]')].filter(row => {
      const body = bodyNode(row)
      return visible(row) && /^(?:comment-)?[a-f0-9]{10,100}$/i.test(row.id) && (!target.remoteCommentId || row.id === target.remoteCommentId)
        && !!body && visible(body) && label(body).trim() === target.body && matchesAuthor(row, target.remoteAuthor)
    })
    const highlighted = rows.filter(row => row.querySelector(':scope > .top-comment-background'))
    const row = rows.length === 1 ? rows[0] : highlighted.length === 1 && command === 'inbox-read' ? highlighted[0] : undefined
    if (!row) return null
    if (command === 'inbox-read') return { remoteCommentId: row.id, remoteAuthor: target.remoteAuthor, body: target.body, targetUrl: location.href }
    if (command === 'inbox-reply-present') {
      const parent = row.closest('.parent-comment')
      return [...(parent?.querySelectorAll('.comment-item.comment-item-sub') ?? [])].some(reply => {
        const body = bodyNode(reply)
        return visible(reply) && !!body && visible(body) && label(body).trim() === currentText && !!target.actualAccount && matchesAuthor(reply, target.actualAccount)
      })
    }
    if (command === 'inbox-reply-open') {
      const reply = row.querySelector<HTMLElement>(':scope > .comment-inner-container > .right > .info .interactions .reply.icon-container')
      const count = reply?.querySelector('.count')
      if (!reply || !count || !visible(reply) || !visible(count) || label(count) !== '回复' || reply.closest('[disabled], [aria-disabled=true]')) return null
      reply.click()
      return true
    }
    const fields = [...document.querySelectorAll<HTMLElement>('.bottom .content-input[contenteditable=true]')].filter(visible)
    if (fields.length !== 1) return null
    const field = fields[0]!
    const placeholder = field.getAttribute('data-placeholder') || field.getAttribute('placeholder') || field.getAttribute('aria-label') || ''
    const receiver = /^回复(?:给)?\s*[:：]?\s*@?(.+?)\s*(?:…|\.\.\.)?$/.exec(placeholder)?.[1]?.trim()
    if (receiver !== target.remoteAuthor) return null
    if (command === 'inbox-reply-editor') { field.focus(); return { value: field.innerText.trim() } }
    if (command === 'inbox-reply-send') {
      const submit = field.closest('.bottom')?.querySelector<HTMLButtonElement>('.right-btn-area button.submit')
      if (!submit || !visible(submit) || submit.disabled || submit.getAttribute('aria-disabled') === 'true' || label(submit) !== '发送'
        || field.innerText.trim() !== currentText) return null
      submit.click()
      return true
    }
    return null
  }
  if (command === 'search-profile-focus' || command === 'search-profile-value') {
    if (location.origin !== 'https://www.xiaohongshu.com' || !/^\/user\/profile\/[a-zA-Z0-9_-]+\/?$/.test(location.pathname) ||
      location.pathname.replace(/\/$/, '') !== currentText) return null
    const inputs = [...document.querySelectorAll<HTMLInputElement>('input#search-input.search-input')]
      .filter(field => field.type === 'text' && visible(field) && !field.readOnly && !field.closest('[disabled], [aria-disabled=true]'))
    if (inputs.length !== 1) return null
    const field = inputs[0]!
    if (command === 'search-profile-focus') {
      field.focus()
      field.select()
      return document.activeElement === field
    }
    return document.activeElement === field && field.value === expected
  }
  if (command === 'search-page' || command === 'search-control' || command === 'search-scroll' || command === 'search') {
    const [keyword, duplicate] = new URLSearchParams(location.search).getAll('keyword')
    if (location.origin !== 'https://www.xiaohongshu.com' || !/^\/search_result\/?$/.test(location.pathname) ||
        keyword !== expected || duplicate !== undefined) return null
    if (command === 'search-page') return true
    if (command === 'search-control') {
      const target = currentText && control(currentText)
      if (!target) return null
      target.click()
      return true
    }
    if (command === 'search-scroll') { window.scrollBy(0, Math.max(300, innerHeight - 110)); return true }
  }
  if (command === 'click') {
    const target = control(expected)
    if (!target) return null
    target.click()
    return true
  }
  if (command === 'analytics-navigation') {
    if (location.origin !== 'https://creator.xiaohongshu.com') return null
    if (expected === '已发布' && !/^\/new\/note-manager\/?$/.test(location.pathname)) return null
    const selector = expected === '数据看板' ? '.d-sub-menu__header'
      : expected === '笔记管理' ? '.menu-title-wrapper'
        : expected === '已发布' ? '.tab-list > .tab-item'
          : '.d-sub-menu__content .d-menu-item .d-menu-item__title'
    const targets = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(node => visible(node) && label(node) === expected)
    if (targets.length !== 1 || targets[0]!.closest('[disabled], [aria-disabled=true]')) return null
    targets[0]!.click()
    return true
  }
  if (command === 'analytics') {
    if (location.origin !== 'https://creator.xiaohongshu.com') return null
    const exact = (value: string | undefined) => {
      const clean = value?.trim()
      if (!clean || !/^(?:\d+|\d{1,3}(?:[,，]\d{3})+)$/.test(clean)) return null
      const count = Number(clean.replace(/[,，]/g, ''))
      return Number.isSafeInteger(count) ? count : null
    }
    if (expected === 'home') {
      if (!/^\/new\/home\/?$/.test(location.pathname)) return null
      const totals = [...new Set(Array.from(document.querySelectorAll('.description-text > div')).flatMap(group => {
        if (!visible(group)) return []
        const spans = Array.from(group.children).filter(node => node.tagName === 'SPAN' && visible(node))
        if (spans.length !== 2 || label(spans[1]!) !== '粉丝数') return []
        const followers = exact(label(spans[0]!))
        return followers === null ? [] : [followers]
      }))]
      return totals.length === 1 ? { followers: totals[0]! } : null
    }
    if (expected === 'works') {
      if (!/^\/new\/note-manager\/?$/.test(location.pathname)) return null
      const published = [...document.querySelectorAll('.tab-list > .tab-item.tab-item--active')]
        .some(tab => visible(tab) && label(tab) === '已发布')
      if (!published) return null
      const articles = [...document.querySelectorAll('.notes-container .note-card')].filter(visible).slice(0, 200).flatMap(card => {
        const heading = card.querySelector('.note-card__title-group > span.note-card__title')
        if (!heading || !visible(heading)) return []
        const title = label(heading).slice(0, 200)
        if (!title) return []
        const stats = [...card.querySelectorAll('.note-card__row--stats > div.note-card__stat')].filter(visible)
        const statValue = (pathPrefix: string) => {
          const matching = stats.filter(stat => stat.querySelector(':scope > svg[viewBox="0 0 16 16"] path')?.getAttribute('d')?.startsWith(pathPrefix))
          const count = matching.length === 1 ? matching[0]!.querySelector(':scope > span') : null
          return count && visible(count) ? exact(label(count)) : null
        }
        // This surface's icons have no accessible label. Match their observed geometry instead of the counter order.
        return [{ title, url: '',
          views: statValue('M7.99902 3.83398C9.66303 3.8341'),
          likes: statValue('M3.25611 3.91336L3.256 3.91346'),
          collections: statValue('M10.8848 14.2322C11.2798 14.4046'),
          comments: statValue('M3.18233 10.985C3.35772 11.2674'),
        }]
      })
      return articles.length ? { articles, worksObserved: true } : null
    }
    const lines = text.split('\n').map(line => line.trim())
    const lookup = (names: string[]) => {
      const values = [...new Set(lines.flatMap((line, index) => {
        if (!names.includes(line)) return []
        const value = exact(lines[index + 1])
        return value === null ? [] : [value]
      }))]
      return values.length === 1 ? values[0]! : null
    }
    // Only explicitly cumulative labels qualify. Combined likes/collections and period deltas do not.
    const followers = lookup(['累计粉丝', '累计粉丝数', '总粉丝数'])
    const likes = lookup(['累计获赞', '累计获赞数', '总获赞数'])
    const collections = lookup(['累计收藏', '累计收藏数', '总收藏数'])
    const articles = [...document.querySelectorAll('table tbody tr, [data-note-id]')].filter(visible).slice(0, 200).flatMap(row => {
      const link = row.querySelector<HTMLAnchorElement>('a[href]')
      const address = URL.parse(link?.href ?? '')
      const url = address?.origin === 'https://www.xiaohongshu.com' && /^\/(?:explore|discovery\/item)\/[\w-]+\/?$/.test(address.pathname)
        ? address.origin + address.pathname : ''
      const title = row.querySelector('[data-note-title], [class*="note-title"]') ?? (url ? link : null)
      if (!title || !visible(title) || !label(title)) return []
      const value = (key: string) => {
        const field = row.querySelector(`[data-metric="${key}"]`)
        return field && visible(field) ? exact(label(field)) : null
      }
      const views = value('views'), likes = value('likes'), collections = value('collections'), comments = value('comments')
      return [views, likes, collections, comments].every(value => value === null) ? []
        : [{ title: label(title).slice(0, 200), url, views, likes, collections, comments }]
    })
    const urls = new Set<string>()
    const distinct = articles.filter(row => !row.url || (!urls.has(row.url) && Boolean(urls.add(row.url))))
    return followers !== null || likes !== null || collections !== null || distinct.length
      ? { followers, likes, collections, articles: distinct } : null
  }
  if (command === 'search') {
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
    const results = links.flatMap(link => {
      const url = URL.parse(link.href)
      if (!url || url.origin !== 'https://www.xiaohongshu.com' ||
        !/^\/(?:explore|discovery\/item|search_result)\/[a-zA-Z0-9_-]{6,100}\/?$/.test(url.pathname)) return []
      const card = link.closest('section.note-item, .note-item, article, [data-note-id]')
      if (!card || !visible(card)) return []
      const title = label(card.querySelector('.title, [class*="note-title"], h2, h3') ?? link)
      if (!title) return []
      const author = card.querySelector('.author .name, .author, [class*="author-name"]')
      return [{ url: url.href, title: title.slice(0, 300), author: author ? label(author).slice(0, 200) : '',
        excerpt: '', publishedAt: null, likes: null, comments: null, collections: null }]
    })
    return { results, empty: /(?:未找到相关笔记|没有找到相关内容|暂无搜索结果)/.test(text) }
  }
  if (command === 'editable' || command === 'selectEditable' || command === 'breakEditable') {
    const query = expected === 'title' ? 'input[placeholder*="标题"], textarea[placeholder*="标题"]'
      : expected === 'body' ? '#post-textarea, [contenteditable=true][data-placeholder*="正文"], [contenteditable=true].tiptap, textarea[placeholder*="正文"]'
        : '#content-textarea, div[contenteditable=true][placeholder*="评论"], textarea[placeholder*="评论"], [contenteditable=true][data-placeholder*="说点"]'
    const field = Array.from(document.querySelectorAll<HTMLElement>(query)).find(element => visible(element) &&
      (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element.isContentEditable))
    if (!field) return null
    field.focus()
    const textField = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    const content = textField ? field.value : field.innerText
    const hasEmbeddedContent = !textField && Boolean(field.querySelector('[contenteditable=false], img, video, audio, iframe'))
    if (command === 'breakEditable') {
      if (textField || !field.contains(getSelection()?.focusNode ?? null)) return null
      return document.execCommand('insertLineBreak')
    }
    if (command === 'selectEditable') {
      if (content !== currentText || hasEmbeddedContent) return null
      if (textField) field.select()
      else {
        const selection = getSelection()
        if (!selection) return null
        const range = document.createRange()
        range.selectNodeContents(field)
        selection.removeAllRanges()
        selection.addRange(range)
      }
      return true
    }
    return { content, hasEmbeddedContent, richText: !textField, maxLength: textField ? field.maxLength : -1 }
  }
  if (command === 'commentCount') {
    return Array.from(document.querySelectorAll('.comment-item, [data-comment-id]')).filter(element =>
      visible(element) && Array.from(element.querySelectorAll('.note-text, .content, [class*="comment-content"]')).some(node => label(node) === expected)).length
  }
  if (command === 'published') {
    const confirmation = Array.from(document.querySelectorAll('[role=status], [role=alert], [role=dialog], [class*="publish-success"], [class*="message-success"]'))
      .find(element => visible(element) && /(?:发布成功|笔记已发布)/.test(label(element)))
    if (!confirmation) return null
    const link = Array.from(confirmation.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .find(item => visible(item) && ['查看笔记', '查看作品'].includes(label(item)))
    return { link: link?.href || null, page: location.href }
  }
  return null
}

function observedIdentity(tree: string) {
  const rows = [...tree.matchAll(/(?:StaticText|heading) ("(?:[^"\\]|\\.)*")/g)].map(item => JSON.parse(item[1]!) as string)
  const label = /^小红书(?:账号|号)\s*[:：]?\s*/
  const index = rows.findIndex(text => label.test(text))
  if (index < 0) return null
  const number = rows[index]!.replace(label, '') || rows[index + (/^[:：]$/.test(rows[index + 1] ?? '') ? 2 : 1)]
  const brand = rows.indexOf('创作服务平台')
  return number ? { number, name: brand >= 0 ? rows[brand + 1] : undefined } : null
}

class BrowserBlocked extends Error {}

/** Owns only the XHS account partition. Input is sent by the authenticated child Host, never a web page. */
export class XiaohongshuBrowser {
  private readonly active = new Map<string, AbortController>()
  private readonly profiles = new Set<string>()

  constructor(private readonly pluginData: string) {}

  cancel(id?: string): void {
    if (id) this.active.get(id)?.abort()
    else for (const run of this.active.values()) run.abort()
  }

  async run(id: string, value: unknown): Promise<unknown> {
    const input = request.parse(value)
    if (this.profiles.has(input.profile) || this.active.size >= 2) return { state: 'blocked', message: '这个账号正在处理另一个网页操作' }
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(75_000)])
    this.active.set(id, lifetime)
    this.profiles.add(input.profile)
    let window: BrowserWindow | undefined
    let submitted = false
    try {
      const partition = session.fromPartition(socialBrowserPartition('xiaohongshu-ops', input.profile))
      partition.setPermissionCheckHandler(() => false)
      partition.setPermissionRequestHandler((_page, _permission, done) => done(false))
      window = new BrowserWindow({ show: false, width: 1240, height: 860, webPreferences: {
        session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, webviewTag: false, devTools: false, backgroundThrottling: false,
        navigateOnDragDrop: false, disableDialogs: true,
      } })
      const contents = window.webContents
      signal.addEventListener('abort', () => { if (window && !window.isDestroyed()) window.destroy() }, { once: true })
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-frame-navigate', event => {
        if (event.isMainFrame && !platformUrl(event.url)) event.preventDefault()
      })
      contents.on('will-redirect', event => {
        if (event.isMainFrame && !platformUrl(event.url)) event.preventDefault()
      })
      contents.on('will-attach-webview', event => event.preventDefault())
      contents.on('login', (event, _details, _auth, done) => { event.preventDefault(); done() })

      const load = async (url: string) => {
        signal.throwIfAborted()
        if (!platformUrl(url)) throw new BrowserBlocked('目标地址不属于小红书')
        await contents.loadURL(url)
        if (!platformUrl(contents.getURL())) throw new BrowserBlocked('页面跳转到了小红书之外')
      }
      const page = async (command: string, argument?: string, currentText?: string) => {
        signal.throwIfAborted()
        if (!platformUrl(contents.getURL())) throw new BrowserBlocked('小红书页面不可用')
        const code = '(' + visiblePage.toString() + ')(' + JSON.stringify(command) + ',' + JSON.stringify(argument ?? '') + ',' + JSON.stringify(currentText ?? null) + ')'
        const value = await contents.executeJavaScriptInIsolatedWorld(1004, [{ code }], true)
        if (value?.blocked) throw new BrowserBlocked('小红书要求登录或完成页面验证，请在插件账号浏览器中处理')
        return value
      }
      const poll = async <T>(read: () => Promise<T | null | false | undefined>, attempts = 22): Promise<T | null> => {
        for (let attempt = 0; attempt < attempts; attempt++) {
          signal.throwIfAborted()
          const value = await read()
          if (value) return value
          await delay(350, undefined, { signal })
        }
        return null
      }
      const wait = async <T>(read: () => Promise<T | null | false | undefined>, message: string, attempts = 22): Promise<T> => {
        const value = await poll(read, attempts)
        if (value !== null) return value
        throw new BrowserBlocked(message)
      }
      await load(creator + '/new/home')
      const identity = await wait(async () => {
        await page('check')
        const tree = await this.identityTree(contents)
        return observedIdentity(tree)
      }, '无法从创作平台读取已登录的小红书号')
      if (identity.number !== input.number || identity.name?.trim().toLocaleLowerCase() !== input.name.trim().toLocaleLowerCase())
        throw new BrowserBlocked('创作平台显示的身份与所选小红书账号不一致')
      if (input.action === 'probe') return { state: 'verified', actualAccount: identity.name, actualProfileId: identity.number }

      if (input.action === 'analytics') {
        const home = await page('analytics', 'home')
        const openedWorks = await page('analytics-navigation', '笔记管理')
        const published = openedWorks ? await poll(() => page('analytics-navigation', '已发布')) : null
        let metrics = published ? await poll(() => page('analytics', 'works'), 35) : null
        if (!metrics) {
          const openContentAnalysis = () => page('analytics-navigation', '内容分析')
          const opened = await openContentAnalysis() || (await poll(() => page('analytics-navigation', '数据看板')) && await poll(openContentAnalysis))
          if (opened) metrics = await poll(async () => {
            const snapshot = await page('analytics')
            return snapshot?.worksObserved === true || snapshot?.articles?.length ? snapshot : null
          }, 35) ?? await page('analytics')
        }
        const followers = home?.followers ?? metrics?.followers ?? null
        const likes = metrics?.likes ?? null
        const collections = metrics?.collections ?? null
        const articles = metrics?.articles ?? []
        const worksObserved = metrics?.worksObserved === true || articles.length > 0
        if (followers === null && likes === null && collections === null && !worksObserved)
          throw new BrowserBlocked('数据页未显示可核对的账号或笔记数据')
        return { state: 'analytics', followers, likes, collections, articles, worksObserved,
          actualAccount: identity.name, actualProfileId: identity.number }
      }

      if (input.action === 'search') {
        const search = new URL('/search_result', community)
        search.searchParams.set('keyword', input.keyword)
        search.searchParams.set('source', 'web_explore_feed')
        // Some community requests keep loading resources well after the main frame commits.
        const open = (target: string) => { void load(target).catch(() => {}) }
        const readPage = (...args: Parameters<typeof page>) => Promise.race([page(...args), delay(700, null, { signal })])
        const readSearch = (command: string, value?: string) => readPage(command, input.keyword, value)
        const current = () => platformUrl(contents.getURL())
        const onCommunityPath = (path: string) => {
          const address = current()
          return address?.origin === community && address.pathname.replace(/\/$/, '') === path
        }
        const onSearchPage = () => {
          const address = current()
          const [keyword, duplicate] = address?.searchParams.getAll('keyword') ?? []
          return address?.origin === community && /^\/search_result\/?$/.test(address.pathname) &&
            keyword === input.keyword && duplicate === undefined ? readSearch('search-page') : null
        }
        const verifyCommunity = async () => {
          if (!onCommunityPath('/explore')) open(community + '/explore')
          const profileUrl: string = await wait(async () => onCommunityPath('/explore') ? readPage('community-comment-link', 'profile') : null,
            '小红书社区没有显示当前登录账号，请在账号浏览器检查登录')
          const profilePath = new URL(profileUrl).pathname.replace(/\/$/, '')
          await wait(() => readPage('community-comment-link', 'profile-click'), '无法打开小红书社区的本人主页')
          const publicIdentity = await wait(async () => {
            if (!onCommunityPath(profilePath)) return null
            await readPage('check')
            const tree = await this.identityTree(contents)
            return onCommunityPath(profilePath) ? observedIdentity(tree) : null
          }, '无法核对小红书社区的实际账号，请在账号浏览器检查登录')
          if (publicIdentity.number !== input.number)
            throw new BrowserBlocked('小红书社区登录了其他账号，请在账号浏览器切换回所选账号后重试')
          return profilePath
        }
        let profilePath = await verifyCommunity()
        open(search.href)
        if (!await poll(async () => onSearchPage(), 7)) {
          if (!onCommunityPath(profilePath)) profilePath = await verifyCommunity()
          await wait(() => readSearch('search-profile-focus', profilePath), '小红书本人主页没有显示可用的搜索框')
          if (!onCommunityPath(profilePath)) throw new BrowserBlocked('小红书搜索输入前页面已发生变化')
          await contents.insertText(input.keyword)
          if (!await readSearch('search-profile-value', profilePath) || !onCommunityPath(profilePath))
            throw new BrowserBlocked('小红书搜索框未保留本次关键词')
          signal.throwIfAborted()
          const debug = contents.debugger
          debug.attach('1.3')
          try {
            const enterKey = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
            await debug.sendCommand('Input.dispatchKeyEvent', { ...enterKey, type: 'keyDown', text: '\r', unmodifiedText: '\r' })
            await debug.sendCommand('Input.dispatchKeyEvent', { ...enterKey, type: 'keyUp' })
          } finally { if (debug.isAttached()) debug.detach() }
          await wait(async () => onSearchPage(), '小红书社区未打开本次关键词的搜索页')
        }
        if (input.sort !== 'general') {
          const labels = { newest: '最新', likes: '最多点赞', comments: '最多评论', collections: '最多收藏' }
          await wait(() => readSearch('search-control', '筛选'), '搜索页没有显示筛选菜单')
          await wait(() => readSearch('search-control', labels[input.sort as keyof typeof labels]), '搜索页没有显示所选排序')
          await delay(1200, undefined, { signal })
        }
        const results = new Map<string, unknown>()
        const searchPage = () => readSearch('search').then(value => value?.results?.length || value?.empty ? value : null)
        for (let index = 0; index < 5; index++) {
          const found = index ? await searchPage()
            : await wait(searchPage, '搜索页未显示可识别的帖子或无结果提示', 27)
          if (!found) break
          for (const item of found.results) results.set(new URL(item.url).pathname.split('/').filter(Boolean).at(-1)!, item)
          if (found.empty || results.size >= 100) break
          if (index < 4) { await readSearch('search-scroll'); await delay(1000, undefined, { signal }) }
        }
        return { state: 'found', results: [...results.values()].slice(0, 100) }
      }

      if (input.action === 'sync-comments' || input.action === 'reply') {
        const enter = (url: string) => { void load(url).catch(() => {}) }
        const readPage = (...args: Parameters<typeof page>) => Promise.race([page(...args), delay(850, null, { signal })])
        const address = () => platformUrl(contents.getURL())
        const onCommunityPath = (path: string) => {
          const url = address()
          return url?.origin === community && url.pathname.replace(/\/$/, '') === path.replace(/\/$/, '')
        }
        enter(community + '/explore')
        const publicProfile: string = await wait(() => readPage('community-comment-link', 'profile'), '小红书社区没有显示当前登录账号')
        await wait(() => readPage('community-comment-link', 'profile-click'), '无法打开小红书社区的本人主页')
        const publicPath = new URL(publicProfile).pathname
        const publicIdentity = await wait(async () => {
          if (!onCommunityPath(publicPath)) return null
          await readPage('check')
          return onCommunityPath(publicPath) ? observedIdentity(await this.identityTree(contents)) : null
        }, '无法核对小红书社区的实际账号')
        if (publicIdentity.number !== input.number) throw new BrowserBlocked('小红书社区账号与所选账号不一致')

        enter(community + '/explore')
        await wait(() => readPage('community-comment-link', 'notification-click'), '小红书社区没有显示通知入口')
        const candidates: InboxCandidate[] = await wait(() => readPage('inbox-candidates'), '通知没有显示可核对的作品评论')
        if (input.action === 'sync-comments') {
          const comments = new Map<string, InboxComment>()
          const deadline = Date.now() + 38_000
          for (const candidate of candidates.slice(0, 12)) {
            if (Date.now() >= deadline || !onCommunityPath('/notification')) break
            const target = JSON.stringify(candidate)
            if (!await readPage('inbox-open', target)) continue
            const observed: InboxComment | null = await poll(() => readPage('inbox-read', target), 10)
            if (observed) comments.set(observed.remoteCommentId, observed)
            const current = address()
            if (current?.origin === community && notePath.test(current.pathname)) {
              if (!await readPage('inbox-back') || !await poll(async () => onCommunityPath('/notification'), 10)) break
            }
          }
          if (!comments.size) throw new BrowserBlocked('通知中没有找到可核实到具体笔记和评论的记录')
          return { state: 'comments', actualAccount: identity.name, actualProfileId: identity.number, comments: [...comments.values()] }
        }

        const note = platformUrl(input.url)
        if (note?.origin !== community || !notePath.test(note.pathname)) throw new BrowserBlocked('回复目标不是已保存的小红书帖子')
        const target = JSON.stringify({ remoteCommentId: input.targetCommentId, remoteAuthor: input.targetAuthor,
          body: input.targetCommentText, actualAccount: identity.name })
        if (!await readPage('inbox-open', target)) enter(note.href)
        await wait(() => onCommunityPath(note.pathname) ? readPage('inbox-read', target) : Promise.resolve(null), '原评论不在当前可见的笔记评论中')
        if ((await readPage('inbox-reply-present', target, input.body)) !== false) throw new BrowserBlocked('无法排除这条回复已发送，请先核对原评论')
        if (!await readPage('inbox-reply-open', target)) throw new BrowserBlocked('无法打开原评论的回复入口')
        const editor = await wait(() => readPage('inbox-reply-editor', target), '回复输入框未显示原评论作者')
        if (editor.value !== '' && editor.value !== input.body) throw new BrowserBlocked('回复输入框已有其他内容')
        if (!editor.value) await contents.insertText(input.body)
        const filled = await readPage('inbox-reply-editor', target)
        if (!onCommunityPath(note.pathname) || filled?.value !== input.body) throw new BrowserBlocked('回复输入框未保留确认的内容')
        submitted = true
        const clicked = await page('inbox-reply-send', target, input.body)
        if (!clicked) { submitted = false; throw new BrowserBlocked('没有找到原评论可用的发送按钮') }
        await wait(() => onCommunityPath(note.pathname) ? readPage('inbox-reply-present', target, input.body) : Promise.resolve(null), '提交后未看到目标评论下的新回复')
        return { state: 'complete', url: contents.getURL() }
      }

      const fill = async (selector: 'title' | 'body' | 'comment', text: string, uploadedNames: string[] = []) => {
        const label = { title: '标题', body: '正文', comment: '评论' }[selector]
        const approvedText = text.replace(/\r\n?/g, '\n')
        const field = await wait(() => page('editable', selector), '没有找到小红书' + label + '输入框')
        if (field.content === approvedText && !field.hasEmbeddedContent) return
        // Rich-text editors may display an empty paragraph or caret marker as text, and the creator can prefill the title from the upload name.
        const empty = selector === 'comment' ? !field.content : !field.content.replace(/\u200B/g, '').trim()
        const uploadTitle = uploadedNames.some(name => [name, name.slice(0, -extname(name).length)].some(value =>
          field.content === value || (field.maxLength > 0 && field.content === value.slice(0, field.maxLength))))
        if (field.hasEmbeddedContent || (!empty && !uploadTitle))
          throw new BrowserBlocked('小红书' + label + '输入框已有其他内容，请检查后重试')
        if (!await page('selectEditable', selector, field.content))
          throw new BrowserBlocked('小红书' + label + '输入框内容发生变化，请检查后重试')
        // Chromium inserts multiline strings as paragraphs in rich editors, changing their visible line spacing.
        const lines = field.richText ? approvedText.split('\n') : [approvedText]
        for (const [index, line] of lines.entries()) {
          if (index && !await page('breakEditable', selector)) throw new BrowserBlocked('无法在小红书' + label + '输入框保留换行')
          if (line) await contents.insertText(line)
        }
        const updated = await page('editable', selector)
        if (updated?.content !== approvedText || updated.hasEmbeddedContent) throw new BrowserBlocked('小红书' + label + '输入框未保留完整的任务内容')
      }
      if (input.action === 'comment') {
        const url = platformUrl(input.url)
        if (url?.origin !== community || !notePath.test(url.pathname)) throw new BrowserBlocked('评论目标不是已保存的小红书帖子')
        await load(community + '/explore')
        await wait(() => page('click', '我'), '小红书网页账号未登录，或无法打开本人主页')
        const user = await wait(async () => {
          await page('check')
          const address = platformUrl(contents.getURL())
          if (address?.origin !== community || !address.pathname.startsWith('/user/profile/')) return null
          return observedIdentity(await this.identityTree(contents))
        }, '无法核对小红书网页的实际账号')
        if (user.number !== input.number) throw new BrowserBlocked('小红书网页账号与所选账号不一致')
        await load(url.href)
        if (new URL(contents.getURL()).pathname !== url.pathname) throw new BrowserBlocked('小红书未打开指定的帖子')
        const before = await page('commentCount', input.body)
        if (before !== 0) throw new BrowserBlocked('已看到相同内容的评论，请先核对，避免重复发送')
        if (!await page('editable', 'comment')) await page('click', '说点什么…')
        await fill('comment', input.body)
        if (new URL(contents.getURL()).pathname !== url.pathname) throw new BrowserBlocked('发送前帖子地址发生变化')
        submitted = true
        if (!await page('click', '发送')) { submitted = false; throw new BrowserBlocked('没有找到可用的评论发送按钮') }
        await wait(async () => (await page('commentCount', input.body)) > before, '提交后没有看到刚发送的评论')
        return { state: 'complete', url: contents.getURL() }
      }

      const paths = await this.mediaPaths(input.jobId, input.files, input.kind)
      await load(creator + '/publish/publish?source=official')
      await wait(() => page('click', input.kind === 'image' ? '上传图文' : '上传视频'), '创作平台没有显示相应的发布入口')
      await wait(() => this.upload(contents, paths), '创作平台没有显示素材上传控件')
      await fill('title', input.title, input.files)
      const body = input.topics.length ? input.body + '\n' + input.topics.map(topic => '#' + topic.replace(/^#/, '')).join(' ') : input.body
      await fill('body', body)
      const priorReceipt = await page('published')
      if (priorReceipt) throw new BrowserBlocked('发布页面已有成功回执，请先核对原操作')
      await wait(async () => {
        signal.throwIfAborted()
        const address = platformUrl(contents.getURL())
        if (address?.origin !== creator || !/^\/(?:new\/)?publish(?:\/|$)/.test(address.pathname))
          throw new BrowserBlocked('创作平台发布页面已发生变化')
        submitted = true
        const clicked = await page('click', '发布')
        if (!clicked) submitted = false
        return clicked
      }, '素材未就绪或找不到发布按钮', 70)
      const receipt = await wait(() => page('published'), '提交后没有看到小红书的发布回执', 35)
      const result = platformUrl(receipt.link || receipt.page)
      if (!result) throw new BrowserBlocked('小红书未提供可核对的回执地址')
      return { state: 'complete', url: result.href }
    } catch (error) {
      return { state: submitted ? 'unknown' : 'blocked',
        message: error instanceof BrowserBlocked ? error.message : signal.aborted ? '网页操作已停止或超时' : '小红书页面暂时不可用' }
    } finally {
      if (window && !window.isDestroyed()) window.destroy()
      this.profiles.delete(input.profile)
      this.active.delete(id)
    }
  }

  private async identityTree(contents: WebContents): Promise<string> {
    const debug = contents.debugger
    debug.attach('1.3')
    try {
      const tree = await debug.sendCommand('Accessibility.getFullAXTree')
      return socialLoginTree(tree.nodes, 'xiaohongshu-ops')
    } finally { if (debug.isAttached()) debug.detach() }
  }

  private async upload(contents: WebContents, files: string[]): Promise<boolean> {
    const debug = contents.debugger
    debug.attach('1.3')
    try {
      const document = await debug.sendCommand('DOM.getDocument')
      const { nodeIds } = await debug.sendCommand('DOM.querySelectorAll', { nodeId: document.root.nodeId, selector: 'input[type=file]' })
      if (nodeIds.length !== 1) return false
      await debug.sendCommand('DOM.setFileInputFiles', { nodeId: nodeIds[0], files })
      return true
    } finally { if (debug.isAttached()) debug.detach() }
  }

  private async mediaPaths(job: string, files: string[], kind: 'image' | 'video'): Promise<string[]> {
    const root = await realpath(join(this.pluginData, 'xiaohongshu-ops', 'media'))
    const dir = await realpath(join(root, job))
    const path = relative(root, dir)
    if (path !== job || isAbsolute(path) || (kind === 'video' && files.length !== 1)) throw new BrowserBlocked('任务素材目录不匹配')
    const names = new Set(await readdir(dir))
    return Promise.all(files.map(async file => {
      if (!names.has(file) || !(kind === 'video' ? /^\.mp4$/i : /^\.(png|jpe?g|webp)$/i).test(extname(file)))
        throw new BrowserBlocked('任务包含无效的素材')
      const selected = await realpath(join(dir, file))
      if (dirname(selected) !== dir || !(await stat(selected)).isFile()) throw new BrowserBlocked('素材未保存在任务目录中')
      return selected
    }))
  }
}
