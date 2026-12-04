import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow, session } from 'electron'
import { z } from 'zod'
import { socialBrowserPartition, socialLoginTree } from './social-login.ts'
import { channelsHome, configureChannelsSession, parseChannelsIdentity } from './channels-sidebar.ts'

const channels = 'https://channels.weixin.qq.com'
const channelsPublishPath = '/platform/post/create'
const channelsLoginPath = (path?: string) => path === '/login.html' || path?.startsWith('/platform/login')
const douyin = 'https://www.douyin.com'
const creator = 'https://creator.douyin.com'
const common = {
  platform: z.enum(['douyin-ops', 'wechat-channels-ops']),
  profile: z.uuid(),
  account: z.string().min(1).max(200),
  channelsSidebar: z.literal(true).optional(),
}
const mediaName = z.string().regex(/^[0-9a-f-]{36}\.(?:mp4|png|jpe?g|webp)$/i)
const commands = z.discriminatedUnion('action', [
  z.object({ ...common, action: z.literal('probe') }).strict(),
  z.object({ ...common, action: z.literal('publish'), text: z.string().max(4500),
    video: mediaName, cover: mediaName.optional() }).strict(),
  z.object({ ...common, action: z.enum(['comment', 'reply']), text: z.string().min(1).max(1000),
    url: z.url().max(2000).optional(), remoteId: z.string().max(300).optional(), videoTitle: z.string().max(300).optional(),
    remoteCommentId: z.string().min(1).max(200).optional(),
    author: z.string().max(200).optional(), original: z.string().max(4000).optional() }).strict(),
  z.object({ ...common, platform: z.literal('wechat-channels-ops'), action: z.literal('sync-videos') }).strict(),
  z.object({ ...common, platform: z.literal('wechat-channels-ops'), action: z.literal('sync-comments'),
    remoteId: z.string().min(1).max(300), videoTitle: z.string().min(1).max(300) }).strict(),
  z.object({ ...common, platform: z.literal('wechat-channels-ops'), action: z.literal('reconcile-publish'),
    platformWorkId: z.string().min(1).max(200).optional(), text: z.string().max(4500).optional(),
    earliest: z.number().int().positive().optional(), latest: z.number().int().positive().optional() }).strict(),
  z.object({ ...common, platform: z.literal('douyin-ops'), action: z.enum(['list-videos', 'search-videos', 'video-data', 'list-comments']),
    url: z.url().max(2000).optional(), itemId: z.string().max(2000).optional(), itemIds: z.array(z.string().max(2000)).max(20).optional(),
    keyword: z.string().trim().min(1).max(100).optional(), count: z.number().int().min(1).max(20).optional() }).strict(),
])
type Platform = z.infer<typeof commands>['platform']
type PageRecord = { remoteId: string; title: string; status: string; url?: string; publishedAt?: string; metrics?: Record<string, number> }
  | { remoteId: string; author: string; body: string }
type DouyinItem = { title: string; link?: string; item_id?: string; comment_id?: string; nickname?: string; content?: string; statistics?: Record<string, string> }
type PagePoint = { x: number; y: number }
type PageResult = { path?: string; address?: string; value?: string; phase?: string; message?: string; url?: string;
  point?: PagePoint; creatorMenu?: boolean; found?: boolean; platformWorkId?: string; records?: PageRecord[]; items?: DouyinItem[];
  douyinRichCaption?: boolean; workTotal?: number }
interface Driver {
  navigate(url: string): Promise<void>
  evaluate(command: string, input?: object): Promise<PageResult | null>
  identity(): Promise<{ id: string; name?: string } | undefined>
  pointerInput?(input: PagePoint | 'dismiss'): Promise<void>
  upload(file: string, kind: 'video' | 'image'): Promise<boolean>
  type(text: string): Promise<void>
  close(): void | Promise<void>
}
class PageBlocked extends Error {}

/** The Channels shell hosts its composer in a separate same-origin document. */
function channelsComposer(): Document | null {
  if (location.origin !== 'https://channels.weixin.qq.com' || !/^\/platform\/post\/create\/?$/.test(location.pathname)) return null
  const editors = [...document.querySelectorAll('iframe')].flatMap(frame => {
    const page = frame.contentDocument
    return page?.location?.origin === location.origin && /^\/micro\/content\/post\/create\/?$/.test(page.location.pathname) ? [page] : []
  })
  return editors.length === 1 ? editors[0]! : null
}

/** Fixed script evaluated only on the official page. Parameters are data from the claimed record. */
function operatePage(
  command: string,
  input: { labels?: string[]; text?: string; author?: string; original?: string; videoTitle?: string; remoteId?: string; remoteCommentId?: string; count?: number;
    platformWorkId?: string; earliest?: number; latest?: number;
    origins?: string[]; path?: string; account?: string; accountName?: string; channelsPublish?: boolean; expectedCaption?: string; ownWorks?: boolean; pointerClick?: boolean } = {},
  getChannelsComposer?: () => Document | null,
): PageResult | null {
  if (!input.origins?.includes(location.origin) || (input.path && input.path !== location.pathname)) return null
  const visible = (element: Element) => element.getClientRects().length > 0 && element.ownerDocument.defaultView?.getComputedStyle(element).visibility === 'visible'
  const text = (element: Element) => element.getAttribute('aria-label') || (element as HTMLElement).innerText?.trim() || ''
  const nicknameText = (element: Element): string => {
    const part = (node: ChildNode): string => {
      if (node.nodeType === 3) return node.textContent ?? ''
      if (node.nodeType === 1 && (node as Element).tagName === 'IMG') return (node as HTMLImageElement).alt
      return Array.from(node.childNodes, part).join('')
    }
    return Array.from(element.childNodes, part).join('').trim()
  }
  const hasLabel = (element: Element) => visible(element) && input.labels?.includes(text(element)) &&
    !element.closest('[disabled], [aria-disabled=true]') &&
    // Channels gives the publish button a disabled class while the video is still processing.
    !(input.channelsPublish && element.closest('.weui-desktop-btn_disabled'))
  const click = (root: ParentNode, selector = 'button, [role=button], [role=tab], a, span') => {
    const controls = [...root.querySelectorAll<HTMLElement>(selector)].filter(hasLabel)
    // A text span inside a button is the same control, and should only be clicked once.
    const unique = new Set(controls.map(element => element.closest<HTMLElement>('button, [role=button], [role=tab], a') || element))
    if (unique.size !== 1) return null
    unique.values().next().value!.click()
    return { found: true }
  }
  const douyinCommentRow = '[data-e2e="comment-item"]'
  const commentRows = `${douyinCommentRow}, .comment-item, [data-comment-id], [class*="comment-item"], [class*="commentItem"]`
  const commentName = '[class*="nickname"], [class*="name"], [data-comment-author]'
  const commentBody = '[class*="content"], [class*="comment-text"], [data-comment-text]'
  const videoTitle = '[class*="title"], [data-video-title]'
  const currentText = (root: ParentNode, selector: string) => {
    const node = [...root.querySelectorAll(selector)].find(visible)
    return node ? text(node) : ''
  }
  const douyinCommentText = (row: Element): { nickname: string; content: string } => {
    if (row.matches(douyinCommentRow)) {
      // In the video detail list the author is the link in the identity row.
      // The visible body is its following sibling, before the time and action controls.
      const header = row.querySelector('.comment-item-info-wrap')
      const content = header?.nextElementSibling
      return {
        nickname: header ? currentText(header, 'a') : '',
        content: content && visible(content) ? text(content) : '',
      }
    }
    return { nickname: currentText(row, commentName), content: currentText(row, commentBody) }
  }
  const worksPage = () => {
    const documents = [...document.querySelectorAll('iframe')].map(frame => frame.contentDocument).filter(page =>
      page?.location.origin === location.origin && /^\/micro\/content\/post\/list\/?$/.test(page.location.pathname))
    return documents.length > 1 ? null : documents[0] ?? document
  }
  type ChannelsWork = { objectId?: unknown; createTime?: unknown; desc?: { description?: unknown } } & Record<string, unknown>
  const work = (row: Element) => (row as Element & { __vue__?: { $props?: { post?: ChannelsWork } } }).__vue__?.$props?.post
  const platformId = (value: unknown) => typeof value === 'string' && value.length <= 200 &&
    value.trim() && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined
  const worksRows = (page: ParentNode) => [...page.querySelectorAll('.post-list-body .post-feed-item')].filter(visible)
  const platformCount = (value: unknown) => {
    const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
    return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : undefined
  }
  const field = '[contenteditable=true], textarea'
  const commentField = '#comment-editor, [contenteditable=true][data-placeholder*="评论"], [contenteditable=true][data-placeholder*="回复"], textarea[placeholder*="评论"], textarea[placeholder*="回复"], textarea[placeholder*="说点"], [contenteditable=true][aria-label*="评论"]'
  const channelsCaptionField = '.post-desc-box .input-editor[contenteditable], #publish-editor'
  const captionField = '#publish-editor, [contenteditable=true][data-placeholder*="描述"], textarea[placeholder*="描述"], [contenteditable=true][data-placeholder*="作品"], textarea[placeholder*="文案"], [contenteditable=true][placeholder*="描述"], [contenteditable=true][class*="editor"], [contenteditable=true][data-placeholder*="标题"]'
  const canEdit = (node: HTMLElement) => node.tagName === 'TEXTAREA'
    ? !(node as HTMLTextAreaElement).disabled && !(node as HTMLTextAreaElement).readOnly : node.isContentEditable
  const douyinUploadReady = () => {
    if (![...document.querySelectorAll('video')].some(video => visible(video) && video.readyState >= 2 && Boolean(video.currentSrc))) return false
    if ([...document.querySelectorAll('[class*="uploading-container-"], [class*="upload-progress-detail-loading-"]')].some(visible)) return false
    return [...document.querySelectorAll('[class*="preview-button-"]')].some(control => visible(control) && text(control) === '重新上传')
  }
  const isDouyinCaption = (node: HTMLElement) => location.origin === 'https://creator.douyin.com' &&
    node.matches('.editor-comp-publish[contenteditable=true]')
  const captionTargets = (root: ParentNode | null | undefined, selector: string) => {
    const fields = [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])].filter(node => visible(node) && canEdit(node))
    const douyinFields = fields.filter(isDouyinCaption)
    return douyinFields.length ? douyinFields : fields
  }
  const readEditor = (node: HTMLElement, douyinCaption: boolean): string => {
    if (node.tagName === 'TEXTAREA') return (node as HTMLTextAreaElement).value
    if (!douyinCaption) return node.innerText
    const lines = node.querySelectorAll<HTMLElement>(':scope > .ace-line')
    // The Douyin editor appends a zero-width caret marker to every line, including blank lines.
    const value = lines.length && lines.length === node.children.length
      ? [...lines].map(line => line.innerText.replace(/\u200B$/, '')).join('\n')
      : node.innerText.replace(/^\u200B+|\u200B+$/g, '')
    return value.replaceAll('\u2028', '\n')
  }
  const douyinProfile = () => location.origin === 'https://www.douyin.com' && /^\/user\/[\w-]+\/?$/.test(location.pathname)
  const douyinWorksList = () => {
    if (!douyinProfile()) return null
    const lists = [...document.querySelectorAll('[data-e2e="user-post-list"], .user-post-list')].filter(visible)
    return lists.length === 1 ? lists[0]! : null
  }
  const composer = input.channelsPublish ? getChannelsComposer?.() : document
  const replyRoot = () => {
    if (!input.author || !input.original) return null
    const rows = [...document.querySelectorAll(commentRows)].filter(row => {
      if (!visible(row)) return false
      const author = [...row.querySelectorAll(commentName)].some(node => visible(node) && text(node) === input.author)
      const comment = [...row.querySelectorAll(commentBody)].some(node => visible(node) && text(node) === input.original)
      const authorAndComment = author && comment
      if (!input.videoTitle && !input.remoteId) return authorAndComment
      const group = row.closest('[data-video-id], [class*="comment-group"], [class*="commentGroup"]') || row
      return authorAndComment && ((input.remoteId && group.getAttribute('data-video-id') === input.remoteId) ||
        (input.videoTitle && [...group.querySelectorAll(videoTitle)].some(node => visible(node) && text(node) === input.videoTitle)))
    })
    return rows.length === 1 ? rows[0]! : null
  }
  if (command === 'address') return { path: location.pathname, address: location.href }
  if (/\/(?:login(?:\.html)?|captcha)(?:\/|$)/.test(location.pathname) || [...document.querySelectorAll('[role=dialog], [class*="captcha"]')]
    .some(item => visible(item) && /扫码登录|请先登录|安全验证|拖动滑块/.test(text(item)))) return { phase: 'login' }
  if (command === 'douyin-publish-editor') {
    if (location.origin !== 'https://creator.douyin.com' || !/^\/creator-micro\/content\/(?:upload|post|publish)(?:\/|$)/.test(location.pathname)) return null
    return captionTargets(document, captionField).length && douyinUploadReady() ? { path: location.pathname, address: location.href } : null
  }
  if (command === 'next-read-page') {
    const channelWorks = location.origin === 'https://channels.weixin.qq.com' && location.pathname === '/platform/post/list'
    if (!channelWorks && location.origin !== 'https://www.douyin.com') return null
    const page = channelWorks ? worksPage() : input.ownWorks ? douyinWorksList() : document
    if (!page) return null
    const next = [...page.querySelectorAll<HTMLElement>('button, [role=button], a[rel=next]')].filter(node =>
      visible(node) && (node.getAttribute('rel') === 'next' ||
        /^(?:下一页|加载更多|查看更多作品)$/.test(node.getAttribute('aria-label') || node.getAttribute('title') || text(node))))
    if (next.length === 1 && !next[0]!.closest('[disabled], [aria-disabled=true]')) {
      next[0]!.click()
      return { found: true }
    }
    const items = channelWorks ? worksRows(page) : [...page.querySelectorAll(input.path ? commentRows
      : 'a[href*="/video/"], [data-e2e="user-post-item"], [data-e2e="search-result-item"]')].filter(visible)
    const last = items.at(-1)
    if (next.length || !last?.scrollIntoView) return null
    last.scrollIntoView({ block: 'end' })
    return { found: true }
  }
  if (command === 'click') return composer ? click(composer) : null
  if (command === 'channels-open-publisher') {
    const channelPages = [document, ...[...document.querySelectorAll('iframe')].flatMap(frame => {
      const child = frame.contentDocument
      if (child?.location?.origin !== location.origin) return []
      // The Channels dashboard loads this card before giving its frame a layout box.
      const homeCard = /^\/platform(?:\/home)?\/?$/.test(location.pathname)
        && child.location.pathname === '/micro/content/iframe/post-card.html'
      return visible(frame) || homeCard ? [child] : []
    })]
    const buttons = channelPages.flatMap(page => [...page.querySelectorAll<HTMLElement>('button, [role=button]')].filter(hasLabel))
    if (buttons.length > 1 && new Set(buttons.map(text)).size !== 1) return null
    if (!buttons.length) {
      for (const page of channelPages) {
        const opened = click(page)
        if (opened) return opened
      }
      return null
    }
    buttons[0]!.click()
    return { found: true }
  }
  const metricNames: Record<string, string> = { '播放': 'play_count', '点赞': 'digg_count', '评论': 'comment_count', '分享': 'share_count' }
  const statistics = (root: ParentNode) => Object.fromEntries(Object.entries(metricNames).flatMap(([label, key]) => {
    const values = [...root.querySelectorAll(`[aria-label^="${label}"], [data-metric="${key}"]`)].filter(visible)
      .map(node => text(node).replace(new RegExp('^' + label + '\\s*[：:]?\\s*'), '').trim())
      .filter(value => /^\d[\d,.万亿kK]*$/.test(value))
    const unique = [...new Set(values)]
    return unique.length === 1 ? [[key, unique[0]!]] : []
  }))
  if (command === 'douyin-videos') {
    const root = input.ownWorks ? douyinWorksList() : document
    if (!root) {
      const emptyWorks = input.ownWorks && douyinProfile() &&
        [...document.querySelectorAll<HTMLElement>('[role=tab][aria-selected=true]')].some(tab =>
          visible(tab) && /^作品\s*[（(]?0[）)]?$/.test(tab.innerText.trim())) &&
        /^暂无作品[。！!]?$/.test(currentText(document, '[data-empty], [class*="empty"]'))
      return emptyWorks ? { items: [] } : null
    }
    const links = [...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(visible)
    const entries = links.flatMap(link => {
      const address = URL.parse(link.href)
      const id = address?.origin === location.origin ? /^\/video\/(\d+)\/?$/.exec(address.pathname)?.[1] : undefined
      if (!id) return []
      const root = link.closest('li, article, [data-e2e="user-post-item"], [data-e2e="search-result-item"]') ?? link
      const title = currentText(root, '[data-e2e="video-desc"], [class*="title"], h2, h3') || text(link)
      return title ? [{ title: title.slice(0, 2000), link: location.origin + '/video/' + id, item_id: id, statistics: statistics(root) }] : []
    })
    const items = [...new Map(entries.map(entry => [entry.item_id, entry])).values()].slice(0, input.count ?? 20)
    if (items.length) return { items }
    return /^(暂无作品|暂无相关视频|没有找到相关结果)$/.test(currentText(root, '[data-empty], [class*="empty"]')) ? { items: [] } : null
  }
  if (command === 'douyin-creator-video-data') {
    if (location.origin !== 'https://creator.douyin.com') return null
    const id = /^\/creator-micro\/work-management\/work-detail\/(\d+)$/.exec(location.pathname)?.[1]
    const title = currentText(document, 'article[class*="creator-work-card-"] button[class*="creator-work-card__title-"]')
    if (!id || !title) return null
    const items = [...document.querySelectorAll('[class*="metric-picker-"] [class*="metric-item-"]')].filter(visible)
    const metrics = Object.fromEntries(Object.entries(metricNames).flatMap(([name, key]) => {
      const values = items.filter(item => currentText(item, '[class*="metric-item__title-"]') === name + '量')
        .map(item => currentText(item, '[class*="metric-item__value-wrapper-"]'))
        .filter(value => /^\d[\d,.万亿kK]*$/.test(value))
      const unique = [...new Set(values)]
      return unique.length === 1 ? [[key, unique[0]!]] : []
    }))
    return Object.keys(metrics).length ? { items: [{ title: title.slice(0, 2000), item_id: id,
      link: 'https://www.douyin.com/video/' + id, statistics: metrics }] } : null
  }
  if (command === 'douyin-video-data') {
    const id = /^\/video\/(\d+)$/.exec(location.pathname)?.[1]
    const title = currentText(document, '[data-e2e="video-desc"], h1')
    if (!id || !title) return null
    const metrics = statistics(document)
    const comments = /^(?:全部)?评论[\s·：:（(]*(\d[\d,.万亿kK]*)[\s）)]*$/.exec(
      currentText(document, '.comment-title'),
    )?.[1]
    const shares = /^(?:分享[\s：:]*)?(\d[\d,.万亿kK]*)$/.exec(
      currentText(document, '[data-e2e="video-share-icon-container"]'),
    )?.[1]
    if (metrics.comment_count === undefined && comments !== undefined) metrics.comment_count = comments
    if (metrics.share_count === undefined && shares !== undefined) metrics.share_count = shares
    return Object.keys(metrics).length ? { items: [{ title: title.slice(0, 2000), item_id: id,
      link: location.origin + location.pathname, statistics: metrics }] } : null
  }
  if (command === 'douyin-comments') {
    const list = [...document.querySelectorAll('[data-e2e="comment-list"]')].find(visible)
    const rows = [...(list ?? document).querySelectorAll(list ? douyinCommentRow : commentRows)]
      .filter(visible).slice(0, input.count ?? 20)
    const items = rows.flatMap(row => {
      const { nickname, content } = douyinCommentText(row)
      const id = row.getAttribute('data-comment-id')
      return nickname && content ? [{ title: content.slice(0, 2000), nickname: nickname.slice(0, 200), content: content.slice(0, 2000),
        ...(id && { comment_id: id }) }] : []
    })
    return items.length ? { items } : /^(暂无评论|还没有评论)$/.test(currentText(document, '[data-empty], [class*="empty"]')) ? { items: [] } : null
  }
  if (command === 'reconcile-publish') {
    const page = worksPage()
    if (!page) return null
    const { platformWorkId, earliest, latest } = input
    const rows = worksRows(page)
    if (!platformWorkId) {
      const count = [...page.querySelectorAll('a, [role=tab]')].filter(visible)
        .map(node => /^视频\s*[(（](\d+)[)）]$/.exec(text(node)))
        .find(match => match)?.[1]
      if (platformCount(count) !== rows.length || rows.some(row => !platformId(work(row)?.objectId))) return null
    }
    const candidates = rows.flatMap(row => {
      const post = work(row)
      const id = platformId(post?.objectId)
      if (!id) return []
      if (platformWorkId) return id === platformWorkId ? [{ id, row }] : []
      const seconds = platformCount(post?.createTime)
      return input.text && post?.desc?.description === input.text && seconds !== undefined &&
        earliest !== undefined && latest !== undefined && seconds >= earliest && seconds <= latest ? [{ id, row }] : []
    })
    if (candidates.length !== 1) return null
    const { id, row } = candidates[0]!
    const processing = currentText(row, '.handle-status-cover .status-text')
    if (processing === '审核中') return { phase: 'reviewing', platformWorkId: id }
    const posted = currentText(row, '.posted-info .post-time .time-label')
    const failed = currentText(row, '.post-processed-fail')
    const scheduled = currentText(row, '.unposted-info .effective-time')
    return !processing && !failed && !scheduled && posted ? { phase: 'published', platformWorkId: id } : null
  }
  if (command === 'sync-videos') {
    const page = worksPage()
    if (!page) return null
    const counts = [...page.querySelectorAll('a, [role=tab]')].filter(visible)
      .map(node => /^视频\s*[(（]\s*(\d+)\s*[)）]$/.exec(text(node))?.[1])
      .flatMap(value => { const count = platformCount(value); return count === undefined ? [] : [count] })
    const totals = [...new Set(counts)]
    const workTotal = totals.length === 1 ? totals[0] : undefined
    const officialRows = worksRows(page).slice(0, 100)
    if (officialRows.length) {
      const records = officialRows.flatMap(row => {
        const post = work(row)
        if (!post) return []
        const remoteId = platformId(post.objectId)
        if (!remoteId) return []
        const posted = currentText(row, '.posted-info .post-time .time-label')
        const processing = currentText(row, '.handle-status-cover .status-text')
        const scheduled = currentText(row, '.unposted-info .effective-time')
        const status = processing || (currentText(row, '.post-processed-fail') ? '发表失败' : scheduled ? '定时发表' : posted ? '已发表' : '')
        if (!status) return []
        const title = currentText(row, '.post-title') || (typeof post.desc?.description === 'string' && post.desc.description.trim()) || '未填写描述'
        const fields = { plays: 'readCount', likes: 'likeCount', comments: 'commentCount', shares: 'forwardAggregationCount', favorites: 'favCount' }
        const metrics = Object.fromEntries(Object.entries(fields).flatMap(([key, field]) => {
          const value = platformCount(post[field])
          return value === undefined ? [] : [[key, value]]
        }))
        const time = platformCount(post.createTime)
        const publishedAt = posted && time && time < 10_000_000_000 ? new Date(time * 1000).toISOString() : undefined
        return [{ remoteId, title: title.slice(0, 200), status: status.slice(0, 100), metrics, ...(publishedAt && { publishedAt }) }]
      })
      return records.length === officialRows.length ? {
        records: [...new Map(records.map(record => [record.remoteId, record])).values()],
        ...(workTotal !== undefined && { workTotal }),
      } : null
    }
    const rows = [...page.querySelectorAll('[data-video-id], [data-post-id]')].filter(visible).slice(0, 100)
    if (!rows.length) {
      const lines = (page.body?.innerText ?? '').split('\n').map(line => line.trim())
      const officialEmpty = workTotal === 0 && lines.some(line => /^你还没有发表过视频[。！!]?$/.test(line))
      if (officialEmpty) return { records: [], workTotal }
      return /^(暂无作品|暂无视频)$/.test(currentText(page, '[data-empty], [class*="empty"]')) ? { records: [] } : null
    }
    const records = rows.flatMap(row => {
      const remoteId = row.getAttribute('data-video-id') || row.getAttribute('data-post-id')
      const title = currentText(row, videoTitle)
      const status = currentText(row, '[data-video-status], [class*="status"]')
      if (!remoteId || !title || !status) return []
      const metrics = Object.fromEntries([...row.querySelectorAll('[data-metric]')].filter(visible).flatMap(node => {
        const name = node.getAttribute('data-metric') || ''
        const value = text(node).replace(/[,，]/g, '')
        return ['plays', 'likes', 'comments', 'shares', 'favorites'].includes(name) && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? [[name, Number(value)]] : []
      }))
      return [{ remoteId, title, status, metrics }]
    })
    return records.length ? { records: [...new Map(records.map(record => [record.remoteId, record])).values()] } : null
  }
  if (command === 'channels-open-comments') {
    const page = worksPage()
    if (!page || !input.remoteId) return null
    const rows = worksRows(page).filter(row => work(row)?.objectId === input.remoteId)
    if (rows.length !== 1) return null
    const controls = [...rows[0]!.querySelectorAll('.opr-item-wrap')].flatMap(row => {
      const label = row.querySelector('.action-content')
      const target = row.querySelector<HTMLElement>(':scope > .opr-item')
      return label && text(label) === '评论管理' && target && visible(target) &&
        !target.closest('[disabled], [aria-disabled=true]') ? [target] : []
    })
    if (controls.length !== 1) return null
    controls[0]!.click()
    return { found: true }
  }
  if (command === 'sync-comments' || command.startsWith('channels-reply-')) {
    const pages = [...document.querySelectorAll('iframe')].map(frame => frame.contentDocument).filter(page =>
      page?.location.origin === location.origin && /^\/micro\/interaction\/comment\/?$/.test(page.location.pathname))
    if (pages.length !== 1 || !input.remoteId) return null
    const page = pages[0]!
    type ChannelsComment = { commentId?: unknown; commentNickname?: unknown; commentContent?: unknown;
      replyCommentId?: unknown; levelTwoComment?: ChannelsComment[] }
    type CommentStore = { currentExportId?: unknown; currentFeed?: { objectId?: unknown }; currentTab?: unknown;
      isCommentLoading?: unknown; isFeedLoading?: unknown; commentList?: ChannelsComment[]; commentCount?: unknown }
    const stores = new Set([...page.querySelectorAll('.comment-view, .feeds, .feed-detail, .scroll-list-wrap')].flatMap(node => {
      const vue = (node as Element & { __vue__?: { commentStore?: CommentStore; $props?: { store?: CommentStore } } }).__vue__
      const store = vue?.commentStore ?? vue?.$props?.store
      return store && store.currentExportId === input.remoteId && store.currentFeed?.objectId === input.remoteId ? [store] : []
    }))
    if (stores.size !== 1) return null
    const store = stores.values().next().value!
    if (store.isCommentLoading !== false || store.isFeedLoading === true || store.currentTab !== 'all' || !Array.isArray(store.commentList)) return null
    const id = (value: unknown) => platformId(value) ?? platformCount(value)?.toString()
    const replies = (comment: ChannelsComment) => Array.isArray(comment.levelTwoComment) ? comment.levelTwoComment : []
    if (command !== 'sync-comments') {
      if (!input.author || !input.original || !input.text) return null
      const matches = store.commentList.flatMap(root => [root, ...replies(root)].flatMap(comment => {
        const commentId = id(comment.commentId)
        return commentId && (!input.remoteCommentId || commentId === input.remoteCommentId) &&
          typeof comment.commentNickname === 'string' && comment.commentNickname.trim() === input.author &&
          typeof comment.commentContent === 'string' && comment.commentContent.trim() === input.original
          ? [{ root, commentId }] : []
      }))
      if (matches.length !== 1) return null
      const { root, commentId } = matches[0]!
      if (command === 'channels-reply-receipt' || command === 'channels-reply-existing') {
        const replied = replies(root).filter(comment => {
          const replyId = id(comment.commentId)
          return replyId && replyId !== commentId && id(comment.replyCommentId) === commentId && comment.commentContent === input.text
        })
        return (command === 'channels-reply-existing' ? replied.length > 0 : replied.length === 1) ? { found: true } : null
      }
      const rows = [...page.querySelectorAll('.comment-item')].filter(node => visible(node) &&
        id((node as Element & { __vue__?: { $props?: { dataSource?: ChannelsComment } } }).__vue__?.$props?.dataSource?.commentId) === commentId)
      if (rows.length !== 1) return null
      const row = rows[0]!
      const owned = <T extends HTMLElement>(selector: string) => [...row.querySelectorAll<T>(selector)]
        .filter(node => node.closest('.comment-item') === row && visible(node))
      if (command === 'channels-reply-open') {
        if (owned('.comment-create-wrap').length) return { found: true }
        const actions = owned('.comment-item-main .comment-actions .action-item').filter(node =>
          node.querySelector('.weui-icon-outlined-comment') && !node.closest('[disabled], [aria-disabled=true]'))
        if (actions.length !== 1) return null
        actions[0]!.click()
        return { found: true }
      }
      const editors = owned<HTMLTextAreaElement>('.comment-create-wrap textarea.create-input').filter(canEdit)
      if (editors.length !== 1) return null
      const editor = editors[0]!
      if (command === 'channels-reply-field') {
        editor.focus()
        return editor.ownerDocument.activeElement === editor ? { value: editor.value } : null
      }
      if (command === 'channels-reply-submit' && editor.value === input.text) {
        const controls = owned('.comment-create-wrap .create-ft > .tag-wrap.primary:not(.disabled)').filter(node => {
          const label = node.querySelector(':scope > .tag-inner')
          return label && text(label) === '评论' && !node.querySelector('.loading-wrap')
        })
        if (controls.length !== 1) return null
        controls[0]!.click()
        return { found: true }
      }
      return null
    }
    if (!store.commentList.length) {
      const empty = (page.body?.innerText ?? '').split('\n').some(line => line.trim() === '暂无评论')
      return empty && platformCount(store.commentCount) === 0 ? { records: [] } : null
    }
    const comments = store.commentList.flatMap(comment => [comment, ...replies(comment)]).slice(0, 100)
    const records = comments.flatMap(comment => {
      const remoteId = id(comment.commentId)
      const author = typeof comment.commentNickname === 'string' && comment.commentNickname.trim()
      const body = typeof comment.commentContent === 'string' && comment.commentContent.trim()
      return remoteId && author && body
        ? [{ remoteId, author: author.slice(0, 200), body: body.slice(0, 4000) }] : []
    })
    return records.length === comments.length ? { records: [...new Map(records.map(record => [record.remoteId, record])).values()] } : null
  }
  if (command === 'douyin-profile-name') {
    if (location.origin !== 'https://www.douyin.com' || !/^\/user\/[\w-]+\/?$/.test(location.pathname)) return null
    const headers = [...document.querySelectorAll('[data-e2e="user-info"]')].filter(visible)
    if (headers.length !== 1) return null
    const header = headers[0]!
    const numbers = [...header.querySelectorAll('p > span')].filter(visible).flatMap(node => {
      const number = /^抖音号\s*[:：]\s*([\w.-]+)$/.exec(text(node))?.[1]
      return number ? [number] : []
    })
    const headings = [...header.querySelectorAll('h1')].filter(visible)
    if (numbers.length !== 1 || numbers[0] !== input.account || headings.length !== 1) return null
    const value = nicknameText(headings[0]!)
    return value && value.length <= 200 ? { value } : null
  }
  if (command === 'creatorIdentity') {
    if (location.origin !== 'https://creator.douyin.com') return null
    const rows = [...document.querySelectorAll('[class*="account-items-"] [role="menuitemradio"]')].filter(visible)
    if (rows.length) {
      const selected = rows.filter(row => row.getAttribute('aria-checked') === 'true')
      if (selected.length !== 1) return null
      const current = selected[0]!
      const ids = [...new Set([...text(current).matchAll(/抖音号\s*[:：]\s*([\w.-]+)/g)].map(item => item[1]))]
      if (ids.length) return ids.length === 1 && ids[0] === input.account
        ? { found: true, creatorMenu: true } : { phase: 'mismatch' }
      const name = (row: Element) => {
        const node = row.querySelector<HTMLElement>('[class*="account-name-"]')
        return node && visible(node) ? nicknameText(node) : ''
      }
      if (!input.accountName || !name(current)) return null
      if (name(current) !== input.accountName) return { phase: 'mismatch' }
      return rows.filter(row => name(row) === input.accountName).length === 1 ? { found: true, creatorMenu: true } : null
    }
    const owners = [...document.querySelectorAll('[data-creator-account]')].filter(visible)
    const declared = owners.flatMap(owner => [...text(owner).matchAll(/抖音号\s*[:：]\s*([\w.-]+)/g)])
    if (declared.some(item => item[1] !== input.account)) return { phase: 'mismatch' }
    if (declared.some(item => item[1] === input.account)) return { found: true }
    const switchers = [...document.querySelectorAll('[class*="account-switch-entry-"]')].filter(node => visible(node) &&
      currentText(node, '[class*="switch-account-title-"]') === '切换账号')
    const controls = switchers.length ? switchers : [...document.querySelectorAll('[data-popupid][class*="avatar-wrapper-"]')].filter(visible)
    if (controls.length !== 1) return null
    const bounds = controls[0]!.getBoundingClientRect()
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
    return x > 0 && x < innerWidth && y > 0 && y < innerHeight ? { point: { x, y } } : null
  }
  if (command === 'reply') { const row = replyRoot(); return row ? click(row) : null }
  if (['fill', 'insert-douyin-caption', 'inspect-channels-caption', 'replace-channels-caption'].includes(command)) {
    const caption = input.labels?.includes('caption')
    const channelsCaption = input.channelsPublish && caption
    const selector = channelsCaption ? channelsCaptionField : caption ? captionField : commentField
    const editable = caption ? captionTargets(composer, selector)
      : [...(composer?.querySelectorAll<HTMLElement>(selector) ?? [])].filter(visible)
    if (channelsCaption && editable.length > 1) return { message: '视频号页面显示了多个描述输入框，无法核对填写位置' }
    if (caption && location.origin === 'https://creator.douyin.com' && editable.length > 1)
      return { message: '抖音作品页显示了多个可能的文案输入框，尚未点击发布' }
    const target = input.original ? replyRoot()?.querySelector<HTMLElement>(field) : editable[0]
    if (!target || !visible(target)) return null
    if (command === 'inspect-channels-caption') return channelsCaption ? { value: readEditor(target, false) } : null
    target.focus()
    const douyinRichCaption = Boolean(caption && isDouyinCaption(target))
    if ((channelsCaption || douyinRichCaption) && !target.contains(target.ownerDocument.activeElement))
      return { message: '作品文案输入框未获得焦点' }
    const value = readEditor(target, Boolean(caption && location.origin === 'https://creator.douyin.com'))
    if (command === 'replace-channels-caption') {
      if (!channelsCaption || input.expectedCaption !== value || !input.text) return null
      const doc = target.ownerDocument
      const selection = doc.getSelection()
      if (!selection) return null
      const range = doc.createRange()
      range.selectNodeContents(target)
      selection.removeAllRanges()
      selection.addRange(range)
      const inserted = doc.execCommand('insertText', false, input.text)
      target.blur()
      return inserted ? { found: true } : null
    }
    if (command === 'insert-douyin-caption') {
      if (!douyinRichCaption || !input.text || value.trim()) return null
      const document = target.ownerDocument
      const firstLine = target.querySelector(':scope > .ace-line')
      const selection = document.getSelection()
      if (!firstLine || !selection) return null
      selection.collapse(firstLine, 0)
      // The editor can render synthetic paste without committing the description to the publisher.
      // Douyin drops the paragraph break generated by LF during native insertion.
      // A Unicode line separator stays in the editor as part of the approved text.
      const inserted = document.execCommand('insertText', false, input.text.replaceAll('\n', '\u2028'))
      target.blur()
      return inserted ? { found: true } : null
    }
    return { value, douyinRichCaption }
  }
  if (command === 'submit') {
    if (input.expectedCaption !== undefined) {
      if (input.channelsPublish) {
        const editors = captionTargets(composer, channelsCaptionField)
        if (editors.length !== 1 || readEditor(editors[0]!, false).trim() !== input.expectedCaption.trim())
          return { message: '视频号文案在提交前发生变化，尚未点击发表' }
      } else {
        if (location.origin !== 'https://creator.douyin.com') return null
        if (!douyinUploadReady()) return { message: '抖音视频尚未上传完成，尚未点击发布' }
        const editors = captionTargets(document, captionField)
        if (editors.length !== 1 || readEditor(editors[0]!, true).trim() !== input.expectedCaption.trim())
          return { message: '抖音文案在提交前发生变化，尚未点击发布' }
      }
    }
    const row = input.original ? replyRoot() : null
    const editor = row ? [...row.querySelectorAll(field)].find(visible) : undefined
    const root = input.original ? editor?.closest('form, [data-reply-form], [class*="reply-editor"], [class*="replyEditor"]') || row : composer
    if (!root || !input.pointerClick) return root ? click(root, 'button, [role=button]') : null
    const controls = [...root.querySelectorAll<HTMLElement>('button, [role=button]')].filter(hasLabel)
    if (controls.length !== 1) return null
    const control = controls[0]!
    control.scrollIntoView({ block: 'center', inline: 'center' })
    const bounds = control.getBoundingClientRect()
    let x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2
    const hitAt = (root: Document | ShadowRoot, x: number, y: number) => {
      let hit = root.elementFromPoint(x, y)
      while (hit?.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(x, y)
        if (!inner || inner === hit) break
        hit = inner
      }
      return hit
    }
    let owner = control.ownerDocument
    if (!control.contains(hitAt(owner, x, y))) return null
    // Channels executes the composer in a zero-sized iframe and projects the same live node into the shell.
    if (owner !== document && control.contains(hitAt(document, x, y))) return { point: { x, y } }
    while (owner !== document) {
      const frame = owner.defaultView?.frameElement
      if (!frame) return null
      const frameBounds = frame.getBoundingClientRect()
      x += frameBounds.left + frame.clientLeft
      y += frameBounds.top + frame.clientTop
      owner = frame.ownerDocument
      if (hitAt(owner, x, y) !== frame) return null
    }
    return { point: { x, y } }
  }
  if (command === 'commentReceipt') {
    const root = input.original ? replyRoot() : document
    if (!root) return null
    const items = [...root.querySelectorAll(commentRows + ', [class*="reply-content"], [class*="replyContent"]')]
    return items.some(row => visible(row) && [...row.querySelectorAll('[class*="content"], [class*="text"]'), row]
      .some(node => visible(node) && text(node) === input.text)) ? { found: true } : null
  }
  if (command === 'douyin-publish-record') {
    if (location.origin !== 'https://creator.douyin.com' || location.pathname !== '/creator-micro/content/manage'
      || !input.text?.trim() || input.earliest === undefined || input.latest === undefined) return null
    const normalize = (value: string) => value.normalize('NFC').replace(/\s+/g, ' ').trim()
    const expected = normalize(input.text)
    const matches = [...document.querySelectorAll('article[class*="creator-work-card-"]')].filter(visible).filter(card => {
      const title = currentText(card, 'button[class*="creator-work-card__title-"]')
      if (!title || normalize(title) !== expected) return false
      const date = (card as HTMLElement).innerText.match(/(?:发布(?:时间|于)[：:]?\s*)?(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})/)
      if (!date) return false
      const [, year, month, day, hour, minute] = date
      const timestamp = Date.parse(year + '-' + month!.padStart(2, '0') + '-' + day!.padStart(2, '0')
        + 'T' + hour!.padStart(2, '0') + ':' + minute + ':00+08:00') / 1000
      return timestamp >= input.earliest! && timestamp <= input.latest!
    })
    if (matches.length !== 1) return null
    const card = matches[0] as HTMLElement
    const lines = card.innerText.split('\n').map(line => line.trim())
    if (lines.some(line => /未通过|发布失败|投稿失败|草稿|定时发布/.test(line))) return null
    const pending = lines.some(line => /审核|处理中|转码|投稿中/.test(line))
    const published = lines.some(line => /^(?:已发布|已发表|已公开|公开|仅自己可见|仅好友可见|发布时间[:：])/.test(line))
    if (!pending && !published) return null
    const link = [...card.querySelectorAll<HTMLAnchorElement>('a[href]')].find(a => {
      const address = URL.parse(a.href)
      return visible(a) && address?.origin === 'https://www.douyin.com' && /^\/video\/\d+$/.test(address.pathname)
    })
    return { phase: pending ? 'reviewing' : 'published', ...(link && { url: link.href }) }
  }
  if (command === 'publishReceipt') {
    const selector = '[role=status], [role=alert], [role=dialog], [aria-live], [class*="publish-success"], [class*="toast-success"], [class*="semi-toast-content"], [class*="arco-message-content"]'
    const pages = composer && composer !== document ? [composer, document] : [document]
    const notices = pages.flatMap(page => [...page.querySelectorAll(selector)]).filter(visible)
    const confirmation = notices.find(item => /^(?:(?:作品|视频)(?:已)?)?(?:发布成功|发表成功|已发布|已发表|审核中|发布请求已提交|投稿成功)[。！!]?$/.test(text(item)))
    if (!confirmation) {
      const error = notices.flatMap(item => text(item).split('\n')).map(line =>
        line.match(/发布失败|投稿失败|视频格式不支持|上传失败|请(?:先)?(?:勾选|选择|设置|填写|上传)(?:封面|标题|作品描述|视频|协议|声明)/u)?.[0]).find(Boolean)
      return error ? { message: '抖音页面提示：' + error } : null
    }
    const message = text(confirmation)
    const phase = /审核|投稿成功|已提交/.test(message) ? 'reviewing' : 'published'
    const link = [...confirmation.querySelectorAll<HTMLAnchorElement>('a[href]')]
      .find(item => visible(item) && /查看作品|查看视频/.test(text(item)))
    return { phase, ...(link && { url: link.href }), address: location.href }
  }
  if (command === 'channelsPublishState') {
    const pages = composer && composer !== document ? [composer, document] : [document]
    const publishedTip = pages.some(page => [...page.querySelectorAll('.common-toptip')].some(tip => {
      const message = tip.querySelector('.toptip-content > span')
      return visible(tip) && tip.querySelector('.tip-icon.success') && message && /^已发表[。！!]?$/.test(text(message))
    }))
    if (publishedTip) return { phase: 'published' }
    const notices = '[role=status], [role=alert], [role=dialog], [aria-live], .weui-desktop-toast, .weui-desktop-dialog, .weui-desktop-tips, .ant-message-notice, .ant-notification-notice, .ant-form-item-explain-error, [class*="publish-success"], [class*="toast-success"]'
    const messages = pages.flatMap(page => [...page.querySelectorAll(notices)].filter(visible))
      .flatMap(node => text(node).split('\n').map(line => line.trim()))
    if (messages.some(line => /扫码确认|请扫码|人脸验证|安全验证|身份验证|完成验证/.test(line)))
      return { message: '视频号要求完成验证，请从插件内打开已登录的账号后台核对' }
    const failure = messages.map(line => line.match(/(?:视频)?(?:上传|转码)失败|视频格式不支持|视频(?:过长|过短)|(?:发表|发布|投稿)失败|请(?:先)?(?:上传|选择|设置|填写|输入|勾选)(?:视频|封面|描述|作品描述|标题|协议)/u)?.[0]).find(Boolean)
    if (failure) return { message: '视频号页面提示：' + failure }
    if (messages.some(line => /^(?:(?:视频|作品)(?:已)?)?(?:发表|发布)成功[。！!]?$/.test(line)))
      return { phase: 'published' }
    if (messages.some(line => /^(?:投稿成功|发布请求已提交|(?:视频|作品)?已提交审核|(?:视频|作品)正在审核)[。！!]?$/.test(line)))
      return { phase: 'reviewing' }
    const uploaded = composer && [...composer.querySelectorAll('video')].some(video =>
      video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0 && video.videoWidth > 0 &&
      URL.parse(video.currentSrc)?.protocol === 'https:')
    return uploaded ? { found: true } : null
  }
  return null
}

function pageScript(platform: Platform, action: string, input: object): string {
  const origins = platform === 'douyin-ops' ? [douyin, creator] : [channels]
  return '(' + operatePage.toString() + ')(' + JSON.stringify(action) + ',' +
    JSON.stringify({ ...input, origins }) + ',' + channelsComposer.toString() + ')'
}

async function electronDriver(platform: Platform, profile: string, signal: AbortSignal,
  channelsIdentityFile?: string, readComments = false): Promise<Driver> {
  const accountSession = session.fromPartition(socialBrowserPartition(platform, profile))
  const identityCode = channelsIdentityFile ? await readFile(channelsIdentityFile, 'utf8') : undefined
  const readers = identityCode ? configureChannelsSession(accountSession) : undefined
  if (!readers) {
    accountSession.setPermissionCheckHandler(() => false)
    accountSession.setPermissionRequestHandler((_page, _permission, done) => done(false))
  }
  signal.throwIfAborted()
  const window = new BrowserWindow({ show: false, width: 1260, height: 870, webPreferences: {
    session: accountSession, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    webviewTag: false, devTools: false, webSecurity: true, navigateOnDragDrop: false, disableDialogs: true,
  } })
  const contents = window.webContents
  if (readComments && readers) {
    const id = contents.id
    readers.add(id)
    contents.once('destroyed', () => { readers.delete(id) })
  }
  const close = () => { if (!window.isDestroyed()) window.destroy() }
  signal.addEventListener('abort', close, { once: true })
  const origins = platform === 'douyin-ops' ? [douyin, creator] : [channels]
  const allowed = (address: string) => { const url = URL.parse(address); return url && !url.username && !url.password && origins.includes(url.origin) }
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', info => { if (info.isMainFrame && !allowed(info.url)) info.preventDefault() })
  contents.on('will-redirect', info => { if (info.isMainFrame && !allowed(info.url)) info.preventDefault() })
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('login', (event, _details, _auth, done) => { event.preventDefault(); done() })
  const execute = <T>(run: (send: (method: string, args?: Record<string, unknown>) => Promise<any>) => Promise<T>) => {
    const debug = contents.debugger
    debug.attach('1.3')
    return run((method, args) => debug.sendCommand(method, args)).finally(() => { if (debug.isAttached()) debug.detach() })
  }
  return {
    async navigate(url) {
      signal.throwIfAborted()
      if (!allowed(url)) throw new PageBlocked('页面地址不属于当前平台')
      try { await contents.loadURL(url) } catch (error) {
        // A same-platform redirect can replace the provisional load. The caller still checks the destination.
        if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED' && allowed(contents.getURL()))) throw error
      }
    },
    evaluate: (action, input = {}) => {
      if (platform === 'wechat-channels-ops' && action === 'address') {
        const url = URL.parse(contents.getURL())
        return Promise.resolve(url?.origin === channels && (!('path' in input) || input.path === url.pathname)
          ? { path: url.pathname, address: url.href } : null)
      }
      const code = pageScript(platform, action, input)
      if (platform === 'douyin-ops' && action === 'insert-douyin-caption') {
        return execute(async send => {
          await send('Emulation.setFocusEmulationEnabled', { enabled: true })
          try { return await contents.executeJavaScript(code, true) }
          finally { await send('Emulation.setFocusEmulationEnabled', { enabled: false }) }
        })
      }
      // Channels binds verified work IDs and counters to its own DOM elements in the page world.
      return identityCode ? contents.executeJavaScript(code, true)
        : contents.executeJavaScriptInIsolatedWorld(1006, [{ code }], true)
    },
    identity: () => identityCode
      ? contents.executeJavaScriptInIsolatedWorld(1006, [{ code: identityCode }]).then(parseChannelsIdentity)
      : execute(async send => {
      if (!/^https:\/\/www\.douyin\.com\/user\/[\w-]+\/?$/.test(contents.getURL())) return
      const tree = socialLoginTree((await send('Accessibility.getFullAXTree')).nodes, 'douyin-ops')
      if (!(tree.includes('tab "私密作品"') && tree.includes('tab "观看历史"')) &&
        !(/button "(?:编辑资料|批量管理)"/.test(tree) && /tab "(?:私密作品|观看历史)"/.test(tree))) return
      const lines = tree.split('\n')
      const position = lines.findIndex(line => /^StaticText "抖音号\s*[:：]/.test(line))
      if (position < 0) return
      const field = JSON.parse(lines[position]!.slice('StaticText '.length)) as string
      const id = (field.replace(/^抖音号\s*[:：]\s*/, '') || /^StaticText "([\w.-]+)"$/.exec(lines[position + 1] || '')?.[1])?.trim()
      if (!id) return
      const profile: PageResult | null = await contents.executeJavaScriptInIsolatedWorld(1006,
        [{ code: pageScript('douyin-ops', 'douyin-profile-name', { account: id }) }], true)
      const heading = lines.slice(0, position).findLast(line => /^heading .* level=1$/.test(line))
      const name = profile?.value || (heading ? JSON.parse(heading.slice('heading '.length, -' level=1'.length)) as string : undefined)
      return { id, ...(name && { name }) }
    }),
    pointerInput: input => execute(async send => {
      const current = URL.parse(contents.getURL())
      if (platform === 'douyin-ops' ? current?.origin !== creator :
        current?.origin !== channels || !/^\/platform\/post\/create\/?$/.test(current.pathname))
        throw new PageBlocked('点击前页面已离开当前平台的授权操作范围')
      if (input === 'dismiss') {
        for (const type of ['keyDown', 'keyUp']) {
          await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        }
        return
      }
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { ...input, type, button: 'left', clickCount: 1 })
      }
    }),
    upload: (file, kind) => execute(async send => {
      if (platform === 'wechat-channels-ops') {
        const objectGroup = 'ipollo-channels-upload'
        try {
          const field = await send('Runtime.evaluate', { expression: channelsUploadExpression(kind), objectGroup })
          const objectId = field.result?.objectId
          if (typeof objectId !== 'string') return false
          await send('DOM.setFileInputFiles', { objectId, files: [file] })
          return true
        } finally {
          if (!contents.isDestroyed()) await send('Runtime.releaseObjectGroup', { objectGroup })
        }
      }
      const doc = await send('DOM.getDocument')
      const { nodeIds } = await send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: uploadSelector(kind) })
      if (nodeIds.length !== 1) return false
      await send('DOM.setFileInputFiles', { nodeId: nodeIds[0], files: [file] })
      return true
    }),
    type: text => contents.insertText(text),
    close,
  }
}

function uploadSelector(kind: 'video' | 'image') {
  return kind === 'video'
    ? 'input[type=file][accept*="video"], input[type=file][accept*="mp4"], input[type=file]:not([accept])'
    : 'input[type=file][accept*="image"], input[type=file][accept*="png"]'
}

function channelsUploadExpression(kind: 'video' | 'image'): string {
  const selector = kind === 'video'
    ? 'input[type=file]:is([accept*="video"], [accept*="mp4"]):not(:disabled)'
    : 'input[type=file]:is([accept*="image"], [accept*="png"]):not(:disabled)'
  return `(() => {
    const root = (${channelsComposer.toString()})();
    const fields = root?.querySelectorAll(${JSON.stringify(selector)});
    return fields?.length === 1 ? fields[0] : null;
  })()`
}

async function nativeDriver(executable: string, profiles: string, profile: string, signal: AbortSignal, readComments: boolean): Promise<Driver> {
  if (process.platform !== 'win32') throw new PageBlocked('视频号网页执行当前支持 Windows')
  const path = await realpath(join(profiles, profile))
  if (dirname(path) !== await realpath(profiles)) throw new PageBlocked('视频号账号的浏览器目录无效')
  const child = spawn(executable, [path, '--automation', ...(readComments ? ['--read-comments'] : [])],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  child.stdin.on('error', () => {})
  const ready = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const pending = new Map<string, ReturnType<typeof Promise.withResolvers<unknown>>>()
  const lines = createInterface({ input: child.stdout })
  let closing = false
  const stop = () => {
    if (closing) return
    closing = true
    ready.reject(new Error('视频号后台已关闭'))
    for (const waiter of pending.values()) waiter.reject(new Error('视频号后台已关闭'))
    pending.clear()
    child.stdin.end('close\n')
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill() }, 2000)
    timer.unref()
    child.once('close', () => clearTimeout(timer))
  }
  child.once('error', stop)
  child.once('close', () => { closed.resolve(); stop() })
  signal.addEventListener('abort', stop, { once: true })
  lines.on('line', line => {
    if (line === 'ready') return ready.resolve()
    if (line.includes('"kind":"unavailable"')) return stop()
    const answer = /^answer ([a-f0-9-]+) ([-A-Za-z0-9+/=]+)$/.exec(line)
    if (!answer || line.length > 262144) return
    const waiter = pending.get(answer[1]!)
    if (!waiter) return
    pending.delete(answer[1]!)
    if (answer[2] === '-') return waiter.resolve(null)
    try { waiter.resolve(JSON.parse(Buffer.from(answer[2]!, 'base64').toString('utf8'))) }
    catch { waiter.reject(new Error('视频号后台返回了无效的页面结果')) }
  })
  try {
    await Promise.race([ready.promise, delay(12_000, undefined, { signal, ref: false }).then(() => { throw new Error('视频号后台未能启动') })])
  } catch (error) { stop(); await closed.promise; throw error }
  const work = async (command: string, input = '') => {
    signal.throwIfAborted()
    if (closing) throw new Error('视频号后台已关闭')
    const id = randomUUID(), result = Promise.withResolvers<unknown>()
    pending.set(id, result)
    child.stdin.write('work ' + id + ' ' + command + ' ' + Buffer.from(input).toString('base64') + '\n')
    return result.promise
  }
  return {
    async navigate(url) { await work('navigate', url) },
    evaluate: async (action, input = {}) => await work('page', pageScript('wechat-channels-ops', action, input)) as PageResult | null,
    async identity() {
      const value = z.object({ kind: z.literal('identity'), id: z.string(), name: z.string().min(1).max(100) })
        .safeParse(await work('identity'))
      return value.success ? { id: value.data.id, name: value.data.name } : undefined
    },
    async upload(file, kind) {
      const expression = channelsUploadExpression(kind)
      const field = z.object({ result: z.object({ objectId: z.string() }) }).safeParse(await work('resolveUpload',
        JSON.stringify({ expression, objectGroup: 'ipollo-channels-upload' })))
      if (!field.success) return false
      try {
        return await work('upload', JSON.stringify({ objectId: field.data.result.objectId, files: [file] })) !== null
      } finally {
        if (!signal.aborted && !closing) await work('releaseUpload', JSON.stringify({ objectGroup: 'ipollo-channels-upload' }))
      }
    },
    async type(text) { if (await work('type', JSON.stringify({ text })) === null) throw new Error('视频号输入框暂不可用') },
    async close() { stop(); await closed.promise },
  }
}

export class SocialVideoBrowser {
  private readonly active = new Map<string, AbortController>()
  private readonly profiles = new Set<string>()
  constructor(private readonly pluginData: string, private readonly channelsDirectory: string, private readonly channelsProfiles: string) {}
  cancel(id?: string): void {
    if (id) this.active.get(id)?.abort()
    else for (const task of this.active.values()) task.abort()
  }
  async run(id: string, raw: unknown): Promise<unknown> {
    const input = commands.parse(raw)
    const key = input.platform + ':' + input.profile
    if (this.profiles.has(key) || this.active.size >= 2) return { state: 'blocked', message: '这个账号已有网页任务在执行' }
    const controller = new AbortController()
    this.active.set(id, controller)
    this.profiles.add(key)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240_000)])
    const isDouyin = input.platform === 'douyin-ops'
    let driver: Driver | undefined
    let submitted = false
    let publicationStage = '打开账号浏览器'
    try {
      const readComments = input.action === 'sync-comments' || input.action === 'reply'
      const sidebar = !isDouyin && input.channelsSidebar
      const browser = driver = isDouyin || sidebar
        ? await electronDriver(input.platform, input.profile, signal, sidebar ? join(this.channelsDirectory, 'identity.js') : undefined, readComments)
        : await nativeDriver(join(this.channelsDirectory, 'ChannelsBrowser.exe'), this.channelsProfiles, input.profile, signal, readComments)
      const wait = async <T>(read: () => Promise<T | undefined | null | false>, message: string, ticks = 40): Promise<T> => {
        for (let count = 0; count < ticks; count++) {
          signal.throwIfAborted()
          const value = await read()
          if (value) return value
          await delay(400, undefined, { signal })
        }
        throw new PageBlocked(message)
      }
      const evaluate = async (command: string, args = {}) => {
        signal.throwIfAborted()
        const value = await browser.evaluate(command, args)
        if (value?.phase === 'login') throw new PageBlocked('平台要求登录或验证，请在插件账号浏览器中处理')
        return value
      }
      const collect = async <T>(read: () => Promise<T[] | undefined>, keyFor: (record: T) => string | undefined,
        limit: number, message: string, target = {}): Promise<T[]> => {
        const records = new Map<string | T, T>()
        const append = (rows: T[]) => {
          for (const row of rows) records.set(keyFor(row) ?? row, row)
        }
        append(await wait(read, message))
        for (let page = 1; page < 8 && records.size > 0 && records.size < limit; page++) {
          if (!await evaluate('next-read-page', target)) break
          const before = records.size
          for (let poll = 0; poll < 12 && before === records.size; poll++) {
            await delay(400, undefined, { signal })
            const rows = await read()
            if (rows) append(rows)
          }
          if (before === records.size) break
        }
        return [...records.values()].slice(0, limit)
      }
      publicationStage = '核验账号'
      if (isDouyin) await browser.navigate(douyin + '/user/self')
      else if (sidebar) await browser.navigate(channelsHome)
      const identity = await wait(async () => {
        const observed = await browser.identity()
        if (!observed && sidebar) {
          const current = await browser.evaluate('address')
          if (channelsLoginPath(current?.path))
            throw new PageBlocked('视频号登录已失效，请在账号管理对所选账号重新扫码登录')
        }
        return observed
      }, '无法从本人页面核对账号，请检查已保存的网页登录')
      if (identity.id !== input.account) throw new PageBlocked('平台显示的账号与所选账号不一致')
      const verifyDouyinCreator = async (ticks = 40) => {
        let matches = 0, mismatches = 0
        const verified = await wait(async () => {
          const result = await evaluate('creatorIdentity', { account: identity.id, accountName: identity.name })
          if (result?.point) await browser.pointerInput?.(result.point)
          matches = result?.found ? matches + 1 : 0
          mismatches = result?.phase === 'mismatch' ? mismatches + 1 : 0
          if (mismatches >= 6) throw new PageBlocked('创作者后台登录了其他账号')
          return matches >= 2 ? result : null
        }, '无法在抖音创作者后台核对所选账号。请在账号管理打开创作者后台，核对登录账号后重试', ticks)
        if (verified.creatorMenu) {
          await browser.pointerInput?.('dismiss')
          await browser.pointerInput?.('dismiss')
        }
      }
      if (input.action === 'probe') return { state: 'verified', account: identity.id, name: identity.name }
      if (input.action === 'list-videos' || input.action === 'search-videos' || input.action === 'video-data' || input.action === 'list-comments') {
        const count = input.count ?? 20
        const target = (value: string) => {
          const path = /^\d+$/.test(value) ? '/video/' + value : URL.parse(value)?.pathname
          if (!path || !/^\/video\/\d+$/.test(path) || (!/^\d+$/.test(value) && URL.parse(value)?.origin !== douyin))
            throw new PageBlocked('请提供目标抖音作品的完整链接')
          return path
        }
        if (input.action === 'video-data') {
          if (!input.itemIds?.length) throw new PageBlocked('请先选择要读取数据的作品')
          const items: DouyinItem[] = []
          const deadline = Date.now() + 205_000
          let canReadCreator: boolean | undefined
          for (const path of new Set(input.itemIds.map(target))) {
            if (Date.now() >= deadline) break
            if (canReadCreator !== false) {
              const detail = '/creator-micro/work-management/work-detail/' + path.slice('/video/'.length)
              let observed: DouyinItem | undefined
              try {
                await browser.navigate(creator + detail)
                if (canReadCreator === undefined) {
                  await verifyDouyinCreator(18)
                  canReadCreator = true
                }
                await wait(async () => {
                  const detailPage = await evaluate('douyin-creator-video-data', { path: detail })
                  observed = detailPage?.items?.[0] ?? observed
                  return observed?.statistics?.play_count !== undefined
                }, '创作者详情暂未显示播放量', 18)
              } catch {
                signal.throwIfAborted()
                if (canReadCreator === undefined) canReadCreator = false
              }
              if (observed) {
                items.push(observed)
                continue
              }
            }
            try {
              await browser.navigate(douyin + path)
              const page = await wait(() => evaluate('douyin-video-data', { path }), '作品页没有显示可核对的作品指标', 18)
              items.push(...(page.items ?? []))
            } catch (error) {
              signal.throwIfAborted()
              if (!(error instanceof PageBlocked)) throw error
            }
          }
          if (!items.length) throw new PageBlocked('平台未显示这些作品的可核对指标，请检查创作者后台的账号和作品状态')
          return { state: 'synced', items }
        }
        if (input.action === 'list-comments') {
          const path = target(input.url?.startsWith(douyin + '/video/') ? input.url : input.itemId ?? '')
          await browser.navigate(douyin + path)
          const items = await collect<DouyinItem>(async () => (await evaluate('douyin-comments', { path, count }))?.items,
            item => item.comment_id ?? [item.nickname, item.content].join('\n'), count, '作品页没有显示可核对的评论记录', { path })
          return { state: 'synced', items }
        }
        if (input.action === 'search-videos') {
          if (!input.keyword) throw new PageBlocked('搜索任务缺少关键词')
          await browser.navigate(douyin + '/search/' + encodeURIComponent(input.keyword) + '?type=video')
        }
        const scope = { ownWorks: input.action === 'list-videos' }
        const items = await collect<DouyinItem>(async () => (await evaluate('douyin-videos', { count, ...scope }))?.items,
          item => item.item_id, count, '当前页面没有显示可核对的作品记录', scope)
        return { state: 'synced', items }
      }
      if (input.action === 'sync-videos') {
        const path = '/platform/post/list'
        await browser.navigate(channels + path)
        let workTotal: number | undefined
        let changedTotal = false
        const records = await collect<PageRecord>(async () => {
          const page = await evaluate('sync-videos', { path })
          if (page?.workTotal !== undefined) {
            changedTotal ||= workTotal !== undefined && workTotal !== page.workTotal
            workTotal ??= page.workTotal
          }
          return page?.records
        }, item => item.remoteId, 100, '视频号视频管理页没有可核对的平台记录', { path })
        return { state: 'synced', kind: 'videos', records, completeSnapshot: !changedTotal && workTotal === records.length }
      }
      if (input.action === 'reconcile-publish') {
        const { platformWorkId, text, earliest, latest } = input
        if (!platformWorkId && (!text?.trim() || earliest === undefined || latest === undefined || latest < earliest || latest - earliest > 240))
          return { state: 'unknown', message: '原任务缺少可核对的作品身份或提交时间' }
        const path = '/platform/post/list'
        await browser.navigate(channels + path)
        for (let count = 0; count < 25; count++) {
          const page = await evaluate('reconcile-publish', { path, platformWorkId, text, earliest, latest })
          if (page?.platformWorkId && (page.phase === 'published' || page.phase === 'reviewing'))
            return { state: 'reconciled', phase: page.phase, platformWorkId: page.platformWorkId,
              account: identity.id, name: identity.name, url: channels + path }
          await delay(400, undefined, { signal })
        }
        return { state: 'unknown', message: '当前账号的作品页没有唯一且可核实的结果' }
      }
      if (!isDouyin && (input.action === 'sync-comments' || input.action === 'reply')) {
        if (!input.remoteId) throw new PageBlocked('视频号评论缺少已同步的作品身份')
        const list = '/platform/post/list'
        await browser.navigate(channels + list)
        await wait(() => evaluate('channels-open-comments', { path: list, remoteId: input.remoteId }),
          '视频号视频管理页没有找到所选作品的评论入口')
        const path = '/platform/interaction/comment'
        if (input.action === 'sync-comments') {
          const page = await wait(() => evaluate('sync-comments', { path, remoteId: input.remoteId }),
            '评论页没有可与所选作品核对的平台记录')
          return { state: 'synced', kind: 'comments', records: page.records }
        }
        const target = { path, remoteId: input.remoteId, remoteCommentId: input.remoteCommentId,
          author: input.author, original: input.original, text: input.text }
        const receipt = () => evaluate('channels-reply-receipt', target)
        await wait(() => evaluate('channels-reply-open', target), '视频号评论页没有找到匹配的原评论，尚未发送')
        if (await evaluate('channels-reply-existing', target)) throw new PageBlocked('原评论下已显示相同回复，请先核对')
        await this.fill(browser, evaluate, wait, target, input.text, 'channels-reply-field')
        submitted = true
        if (!await evaluate('channels-reply-submit', target)) {
          submitted = false
          throw new PageBlocked('视频号没有可用的回复提交按钮')
        }
        await wait(receipt, '已点击发送，原评论下暂未出现可核实的回复', 60)
        return { state: 'complete', phase: 'replied', url: channels + path }
      }
      if (input.action === 'publish') {
        publicationStage = '读取已确认的视频素材'
        const video = await this.file(input.platform, input.video, 'video')
        publicationStage = '进入创作发布页'
        const douyinUpload = '/creator-micro/content/upload'
        if (isDouyin) {
          await browser.navigate(creator + douyinUpload)
          await verifyDouyinCreator()
          // The account menu can dismiss into the creator message center. Restore the uploader in the same verified profile.
          if (!(await evaluate('address', { path: douyinUpload }))) await browser.navigate(creator + douyinUpload)
          await wait(() => evaluate('address', { path: douyinUpload }), '抖音未打开已核验账号的视频上传页', 20)
        } else if (sidebar) {
          // Keep the verified account partition and avoid executing a home-card click in a frame that is navigating.
          await browser.navigate(channels + channelsPublishPath)
        } else {
          const home = await evaluate('address')
          if (!home?.path) throw new PageBlocked('无法识别视频号助手首页')
          await wait(() => evaluate('channels-open-publisher', { path: home.path, labels: ['发表视频', '发布视频'] }), '视频号助手没有显示发表视频入口')
        }
        if (isDouyin) publicationStage = '上传视频'
        if (isDouyin) await wait(async () => (await evaluate('address', { path: douyinUpload }))
          && await browser.upload(video, 'video'), '抖音视频上传页没有显示可用的上传控件', 60)
        const prepared = isDouyin ? await wait(() => evaluate('douyin-publish-editor'), '抖音未显示已上传视频的可播放预览，尚未提交发布', 180) : await wait(async () => {
          const page = await evaluate('address')
          if (channelsLoginPath(page?.path))
            throw new PageBlocked('视频号登录已失效，请在账号管理对所选账号重新扫码登录')
          return page?.path === channelsPublishPath || page?.path === channelsPublishPath + '/' ? page : null
        }, '视频号助手未打开创作发布页，尚未上传视频')
        const origin = URL.parse(prepared.address || '')?.origin
        if (origin !== (isDouyin ? creator : channels) || !prepared.path || !/(?:post|upload|publish)/i.test(prepared.path))
          throw new PageBlocked('平台没有进入作品编辑页')
        const scope = { path: prepared.path, channelsPublish: !isDouyin }
        const captionTarget = { ...scope, labels: ['caption'] }
        let channelsCaptionWasEmpty = false
        if (!isDouyin) {
          publicationStage = '上传视频'
          await wait(async () => {
            const before = input.text ? await evaluate('inspect-channels-caption', captionTarget) : null
            if (before?.message) throw new PageBlocked(before.message)
            const uploaded = await browser.upload(video, 'video')
            if (uploaded) channelsCaptionWasEmpty = before?.value?.trim() === ''
            return uploaded
          }, '平台没有显示视频上传控件', 60)
          await wait(async () => {
            const state = await evaluate('channelsPublishState', scope)
            if (state?.message) throw new PageBlocked(state.message)
            return state?.found === true
          }, '视频号没有生成可播放的在线预览，尚未点击发表', 210)
        }
        publicationStage = '填写并核对作品文案'
        if (input.text) await this.fill(browser, evaluate, wait, captionTarget, input.text, 'fill', channelsCaptionWasEmpty)
        if (input.cover) {
          const cover = await this.file(input.platform, input.cover, 'image')
          await evaluate('click', { ...scope, labels: ['更换封面', '设置封面', '上传封面', '选择封面'] })
          await wait(() => browser.upload(cover, 'image'), '平台没有显示封面上传控件')
          await evaluate('click', { ...scope, labels: ['确定', '确认封面'] })
        }
        const receiptAction = isDouyin ? 'publishReceipt' : 'channelsPublishState'
        const beforeSubmit = await evaluate(receiptAction, scope)
        if (beforeSubmit?.phase) throw new PageBlocked('该页面已有发布回执，请先核对')
        if (beforeSubmit?.message) throw new PageBlocked(beforeSubmit.message)
        publicationStage = '点击发表'
        let clickedAt = 0
        await wait(async () => {
          // The legacy WebView driver checks and clicks its control inside the page.
          submitted = !browser.pointerInput
          const result = await evaluate('submit', { ...scope, labels: ['发布', '发表'], pointerClick: Boolean(browser.pointerInput),
            ...(input.text && { expectedCaption: isDouyin ? input.text.replace(/\r\n?|\u2028/g, '\n') : input.text }) })
          submitted = Boolean(result?.found)
          if (result?.message) throw new PageBlocked(result.message)
          if (result?.point && browser.pointerInput) {
            clickedAt = Math.floor(Date.now() / 1000)
            submitted = true
            await browser.pointerInput(result.point)
          } else if (submitted) clickedAt = Math.floor(Date.now() / 1000)
          return submitted
        }, isDouyin ? '平台尚未允许提交作品' : '视频号发表按钮尚不可用，未提交作品', 180)
        publicationStage = '核对平台回执'
        let receipt: PageResult | null = null
        for (let poll = 0; poll < 35; poll++) {
          const state = await evaluate(receiptAction, { channelsPublish: !isDouyin })
          if (state?.message) throw new PageBlocked(state.message)
          if (state?.phase) { receipt = state; break }
          await delay(400, undefined, { signal })
        }
        if (!receipt && input.text.trim()) {
          const path = isDouyin ? '/creator-micro/content/manage' : '/platform/post/list'
          await browser.navigate((isDouyin ? creator : channels) + path)
          if (isDouyin) await verifyDouyinCreator()
          const earliest = Math.floor(clickedAt / 60) * 60
          receipt = await wait(() => evaluate(isDouyin ? 'douyin-publish-record' : 'reconcile-publish', {
            path, text: input.text, earliest, latest: Math.floor(Date.now() / 1000),
          }), '已点击发表，官方作品管理中没有唯一且可核实的投稿记录', 50)
        }
        if (!receipt) throw new PageBlocked('已点击发表，平台未返回可确认的投稿回执')
        const url = URL.parse(receipt.url ?? receipt.address ?? '')
        const publicUrl = url?.origin === douyin && /^\/video\/\d+$/.test(url.pathname) ? url.origin + url.pathname : undefined
        return { state: 'complete', phase: receipt.phase, url: isDouyin ? publicUrl : channels + '/platform/post/list' }
      }
      if (input.action !== 'comment' && input.action !== 'reply') throw new PageBlocked('浏览器不支持该任务')
      if (!isDouyin) throw new PageBlocked('视频号助手仅支持回复自己作品下的评论')
      const url = URL.parse(input.url || '')
      if (!url || url.origin !== douyin || !/^\/video\/\d+$/.test(url.pathname) || url.username || url.password)
        throw new PageBlocked('目标不是可访问的抖音作品链接')
      const targetPath = url.pathname
      await browser.navigate(douyin + targetPath)
      const target = { path: targetPath, original: input.original, author: input.author, videoTitle: input.videoTitle, remoteId: input.remoteId, text: input.text }
      if (await evaluate('commentReceipt', target)) throw new PageBlocked('页面已显示相同评论，请先核对')
      if (input.action === 'reply') await wait(() => evaluate('reply', { ...target, labels: ['回复'] }), '找不到匹配作品、作者和原文的评论')
      await this.fill(browser, evaluate, wait, target, input.text)
      submitted = true
      if (!await evaluate('submit', { ...target, labels: ['发送', '回复', '发表评论'] })) { submitted = false; throw new PageBlocked('页面没有可用的评论提交按钮') }
      await wait(() => evaluate('commentReceipt', target), '提交后未找到新评论或回复', 60)
      return { state: 'complete', phase: 'replied', url: douyin + targetPath }
    } catch (error) {
      const browserCode = error instanceof Error && 'code' in error && typeof error.code === 'string'
        && /^ERR_[A-Z_0-9]+$/.test(error.code) ? error.code : ''
      const unavailable = input.action === 'publish'
        ? publicationStage + '时账号浏览器中断' + (browserCode ? '（' + browserCode + '）' : '')
        : '平台后台或账号浏览器暂不可用'
      return { state: submitted ? 'unknown' : 'blocked',
        message: error instanceof PageBlocked ? error.message : signal.aborted ? '网页任务已停止或超时' : unavailable }
    } finally {
      await driver?.close()
      this.profiles.delete(key)
      this.active.delete(id)
    }
  }

  private async fill(browser: Driver, page: Driver['evaluate'], wait: <T>(read: () => Promise<T | undefined | null | false>, message: string, ticks?: number) => Promise<T>,
    target: object, text: string, command = 'fill', replaceChannelsPrefill = false) {
    const readField = async () => {
      const field = await page(command, target)
      if (field?.message) throw new PageBlocked(field.message)
      return field
    }
    const field = await wait(readField, '平台没有显示此任务的输入框')
    const approvedText = field.douyinRichCaption ? text.replace(/\r\n?|\u2028/g, '\n') : text
    if (field.value?.trim() !== approvedText.trim()) {
      if (field.value?.trim()) {
        if (!replaceChannelsPrefill) throw new PageBlocked('平台输入框已有其他文本')
        const inserted = await page('replace-channels-caption', { ...target, text: approvedText, expectedCaption: field.value })
        if (!inserted?.found) throw new PageBlocked(inserted?.message || '视频号描述输入框已变化，尚未点击发表')
      } else if (field.douyinRichCaption) {
        const inserted = await page('insert-douyin-caption', { ...target, text: approvedText })
        if (!inserted?.found) throw new PageBlocked(inserted?.message || '抖音文案输入框发生变化，尚未点击发布')
      } else await browser.type(text)
    }
    if (field.douyinRichCaption) {
      await wait(async () => (await readField())?.value?.trim() === approvedText.trim(),
        '抖音未保留完整的作品文案，尚未点击发布', 6)
    } else if ((await readField())?.value?.trim() !== approvedText.trim()) {
      throw new PageBlocked('平台未保留完整的任务文案')
    }
  }

  private async file(platform: Platform, filename: string, kind: 'video' | 'image'): Promise<string> {
    const assetDir = await realpath(join(this.pluginData, platform, 'assets'))
    const file = await realpath(join(assetDir, filename))
    if (dirname(file) !== assetDir || basename(file) !== filename || !(await stat(file)).isFile() ||
      !(kind === 'video' ? /^\.mp4$/i : /^\.(png|jpe?g|webp)$/i).test(extname(file))) throw new PageBlocked('素材不在当前插件的素材目录中')
    return file
  }
}
