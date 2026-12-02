import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow, session } from 'electron'
import { z } from 'zod'
import { socialBrowserPartition, socialLoginTree } from './social-login.ts'

const channels = 'https://channels.weixin.qq.com'
const douyin = 'https://www.douyin.com'
const creator = 'https://creator.douyin.com'
const common = {
  platform: z.enum(['douyin-ops', 'wechat-channels-ops']),
  profile: z.uuid(),
  account: z.string().min(1).max(200),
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
type PageResult = { path?: string; address?: string; value?: string; phase?: string; message?: string; url?: string;
  found?: boolean; platformWorkId?: string; records?: PageRecord[]; items?: DouyinItem[] }
interface Driver {
  navigate(url: string): Promise<void>
  evaluate(command: string, input?: object): Promise<PageResult | null>
  identity(): Promise<{ id: string; name?: string } | undefined>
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
    return page?.location.origin === location.origin && /^\/micro\/content\/post\/create\/?$/.test(page.location.pathname) ? [page] : []
  })
  return editors.length === 1 ? editors[0]! : null
}

/** Fixed script evaluated only on the official page. Parameters are data from the claimed record. */
function operatePage(
  command: string,
  input: { labels?: string[]; text?: string; author?: string; original?: string; videoTitle?: string; remoteId?: string; remoteCommentId?: string; count?: number;
    platformWorkId?: string; earliest?: number; latest?: number;
    origins?: string[]; path?: string; account?: string; accountName?: string; channelsPublish?: boolean } = {},
  getChannelsComposer?: () => Document | null,
): PageResult | null {
  if (!input.origins?.includes(location.origin) || (input.path && input.path !== location.pathname)) return null
  const visible = (element: Element) => element.getClientRects().length > 0 && element.ownerDocument.defaultView?.getComputedStyle(element).visibility === 'visible'
  const text = (element: Element) => element.getAttribute('aria-label') || (element as HTMLElement).innerText?.trim() || ''
  const hasLabel = (element: Element) => visible(element) && input.labels?.includes(text(element)) &&
    !element.closest('[disabled], [aria-disabled=true]')
  const click = (root: ParentNode, selector = 'button, [role=button], [role=tab], a, span') => {
    const controls = [...root.querySelectorAll<HTMLElement>(selector)].filter(hasLabel)
    // A text span inside a button is the same control, and should only be clicked once.
    const unique = new Set(controls.map(element => element.closest<HTMLElement>('button, [role=button], [role=tab], a') || element))
    if (unique.size !== 1) return null
    unique.values().next().value!.click()
    return { found: true }
  }
  const commentRows = '.comment-item, [data-comment-id], [class*="comment-item"], [class*="commentItem"]'
  const commentName = '[class*="nickname"], [class*="name"], [data-comment-author]'
  const commentBody = '[class*="content"], [class*="comment-text"], [data-comment-text]'
  const videoTitle = '[class*="title"], [data-video-title]'
  const currentText = (root: ParentNode, selector: string) => {
    const node = [...root.querySelectorAll(selector)].find(visible)
    return node ? text(node) : ''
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
  const captionField = '#publish-editor, [contenteditable=true][data-placeholder*="描述"], textarea[placeholder*="描述"], [contenteditable=true][data-placeholder*="作品"], textarea[placeholder*="文案"], [contenteditable=true][placeholder*="描述"], [contenteditable=true][class*="editor"], [contenteditable=true][data-placeholder*="标题"]'
  const canEdit = (node: HTMLElement) => node.tagName === 'TEXTAREA'
    ? !(node as HTMLTextAreaElement).disabled && !(node as HTMLTextAreaElement).readOnly : node.isContentEditable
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
    const ready = [...document.querySelectorAll<HTMLElement>(captionField)].some(node => visible(node) && canEdit(node))
    return ready ? { path: location.pathname, address: location.href } : null
  }
  if (command === 'click') return composer ? click(composer) : null
  if (command === 'channels-open-publisher') {
    const channelPages = [document, ...[...document.querySelectorAll('iframe')].flatMap(frame => {
      const child = frame.contentDocument
      if (child?.location.origin !== location.origin) return []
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
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(visible)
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
    return /^(暂无作品|暂无相关视频|没有找到相关结果)$/.test(currentText(document, '[data-empty], [class*="empty"]')) ? { items: [] } : null
  }
  if (command === 'douyin-video-data') {
    const id = /^\/video\/(\d+)$/.exec(location.pathname)?.[1]
    const title = currentText(document, '[data-e2e="video-desc"], h1')
    return id && title ? { items: [{ title: title.slice(0, 2000), item_id: id,
      link: location.origin + location.pathname, statistics: statistics(document) }] } : null
  }
  if (command === 'douyin-comments') {
    const rows = [...document.querySelectorAll(commentRows)].filter(visible).slice(0, input.count ?? 20)
    const items = rows.flatMap(row => {
      const nickname = currentText(row, commentName), content = currentText(row, commentBody)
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
      return records.length === officialRows.length ? { records: [...new Map(records.map(record => [record.remoteId, record])).values()] } : null
    }
    const rows = [...page.querySelectorAll('[data-video-id], [data-post-id]')].filter(visible).slice(0, 100)
    if (!rows.length) {
      const lines = (page.body?.innerText ?? '').split('\n').map(line => line.trim())
      const zeroCount = [...page.querySelectorAll('a, [role=tab]')].some(node => visible(node) && /^视频\s*[(（]0[)）]$/.test(text(node)))
      const empty = (zeroCount &&
        lines.some(line => /^你还没有发表过视频[。！!]?$/.test(line))) ||
        /^(暂无作品|暂无视频)$/.test(currentText(page, '[data-empty], [class*="empty"]'))
      return empty ? { records: [] } : null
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
  if (command === 'creatorIdentity') {
    const owners = [...document.querySelectorAll('header, nav, [role=banner], [class*="account-info"], [class*="user-info"], [data-creator-account]')]
      .filter(visible)
    const declared = owners.flatMap(owner => [...text(owner).matchAll(/抖音号\s*[:：]\s*([\w.-]+)/g)])
    if (declared.some(item => item[1] !== input.account)) return { phase: 'mismatch' }
    if (declared.some(item => item[1] === input.account)) return { found: true }
    const controls = owners.flatMap(owner => [...owner.querySelectorAll('[class*="nickname"], [class*="user-name"], [class*="account-name"], [data-account-name]')])
    return input.accountName && controls.some(node => visible(node) && text(node) === input.accountName) ? { found: true } : null
  }
  if (command === 'reply') { const row = replyRoot(); return row ? click(row) : null }
  if (command === 'fill') {
    const caption = input.labels?.includes('caption')
    const channelsCaption = input.channelsPublish && caption
    const selector = channelsCaption ? '.post-desc-box .input-editor[contenteditable], #publish-editor' : caption ? captionField : commentField
    const candidates = Array.from(composer?.querySelectorAll<HTMLElement>(selector) ?? []).filter(visible)
    const editable = caption ? candidates.filter(canEdit) : candidates
    if (channelsCaption && editable.length > 1) return { message: '视频号页面显示了多个描述输入框，无法核对填写位置' }
    const target = input.original ? replyRoot()?.querySelector<HTMLElement>(field) : editable[0]
    if (!target || !visible(target)) return null
    target.focus()
    if (channelsCaption && !target.contains(target.ownerDocument.activeElement))
      return { message: '视频号描述输入框未获得输入焦点' }
    const value = target.tagName === 'TEXTAREA' ? (target as HTMLTextAreaElement).value : target.innerText
    return { value }
  }
  if (command === 'submit') {
    const row = input.original ? replyRoot() : null
    const editor = row ? [...row.querySelectorAll(field)].find(visible) : undefined
    const root = input.original ? editor?.closest('form, [data-reply-form], [class*="reply-editor"], [class*="replyEditor"]') || row : composer
    return root ? click(root, 'button, [role=button]') : null
  }
  if (command === 'commentReceipt') {
    const root = input.original ? replyRoot() : document
    if (!root) return null
    const items = [...root.querySelectorAll(commentRows + ', [class*="reply-content"], [class*="replyContent"]')]
    return items.some(row => visible(row) && [...row.querySelectorAll('[class*="content"], [class*="text"]'), row]
      .some(node => visible(node) && text(node) === input.text)) ? { found: true } : null
  }
  if (command === 'publishReceipt') {
    const selector = '[role=status], [role=alert], [role=dialog], [class*="publish-success"], [class*="toast-success"]'
    const pages = composer && composer !== document ? [composer, document] : [document]
    const confirmation = pages.flatMap(page => [...page.querySelectorAll(selector)])
      .find(item => visible(item) && /发布成功|发表成功|已发布|已发表|审核中|发布请求已提交|投稿成功/.test(text(item)))
    if (!confirmation) return null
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

async function electronDriver(profile: string, signal: AbortSignal): Promise<Driver> {
  const accountSession = session.fromPartition(socialBrowserPartition('douyin-ops', profile))
  accountSession.setPermissionCheckHandler(() => false)
  accountSession.setPermissionRequestHandler((_page, _permission, done) => done(false))
  const window = new BrowserWindow({ show: false, width: 1260, height: 870, webPreferences: {
    session: accountSession, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    webviewTag: false, devTools: false, webSecurity: true, navigateOnDragDrop: false, disableDialogs: true,
  } })
  const contents = window.webContents
  const close = () => { if (!window.isDestroyed()) window.destroy() }
  signal.addEventListener('abort', close, { once: true })
  const allowed = (address: string) => { const url = URL.parse(address); return url && !url.username && !url.password && [douyin, creator].includes(url.origin) }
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
    async navigate(url) { signal.throwIfAborted(); if (!allowed(url)) throw new PageBlocked('页面地址不属于抖音'); await contents.loadURL(url) },
    evaluate: (action, input = {}) => contents.executeJavaScriptInIsolatedWorld(1006, [{ code: pageScript('douyin-ops', action, input) }], true),
    identity: () => execute(async send => {
      if (!/^https:\/\/www\.douyin\.com\/user\/[\w-]+\/?$/.test(contents.getURL())) return
      const tree = socialLoginTree((await send('Accessibility.getFullAXTree')).nodes, 'douyin-ops')
      if (!(tree.includes('tab "私密作品"') && tree.includes('tab "观看历史"')) &&
        !(/button "(?:编辑资料|批量管理)"/.test(tree) && /tab "(?:私密作品|观看历史)"/.test(tree))) return
      const lines = tree.split('\n')
      const position = lines.findIndex(line => /^StaticText "抖音号\s*[:：]/.test(line))
      if (position < 0) return
      const field = JSON.parse(lines[position]!.slice('StaticText '.length)) as string
      const value = field.replace(/^抖音号\s*[:：]\s*/, '') || /^StaticText "([\w.-]+)"$/.exec(lines[position + 1] || '')?.[1]
      const heading = lines.slice(0, position).findLast(line => /^heading .* level=1$/.test(line))
      const name = heading ? JSON.parse(heading.slice('heading '.length, -' level=1'.length)) as string : undefined
      return value ? { id: value.trim(), ...(name && { name }) } : undefined
    }),
    upload: (file, kind) => execute(async send => {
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
      const selector = kind === 'video'
        ? 'input[type=file]:is([accept*="video"], [accept*="mp4"]):not(:disabled)'
        : 'input[type=file]:is([accept*="image"], [accept*="png"]):not(:disabled)'
      const expression = `(() => {
        const root = (${channelsComposer.toString()})();
        const fields = root?.querySelectorAll(${JSON.stringify(selector)});
        return fields?.length === 1 ? fields[0] : null;
      })()`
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
    try {
      const browser = driver = isDouyin ? await electronDriver(input.profile, signal)
        : await nativeDriver(join(this.channelsDirectory, 'ChannelsBrowser.exe'), this.channelsProfiles, input.profile, signal,
          input.action === 'sync-comments' || input.action === 'reply')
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
        if (value?.phase === 'mismatch') throw new PageBlocked('创作者后台登录了其他账号')
        return value
      }
      if (isDouyin) await browser.navigate(douyin + '/user/self')
      const identity = await wait(() => browser.identity(), '无法从本人页面核对账号，请检查已保存的网页登录')
      if (identity.id !== input.account) throw new PageBlocked('平台显示的账号与所选账号不一致')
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
          for (const path of new Set(input.itemIds.map(target))) {
            await browser.navigate(douyin + path)
            const page = await wait(() => evaluate('douyin-video-data', { path }), '作品页没有显示可核对的作品数据', 22)
            items.push(...(page.items ?? []))
          }
          return { state: 'synced', items }
        }
        if (input.action === 'list-comments') {
          const path = target(input.url?.startsWith(douyin + '/video/') ? input.url : input.itemId ?? '')
          await browser.navigate(douyin + path)
          const page = await wait(() => evaluate('douyin-comments', { path, count }), '作品页没有显示可核对的评论记录')
          return { state: 'synced', items: page.items }
        }
        if (input.action === 'search-videos') {
          if (!input.keyword) throw new PageBlocked('搜索任务缺少关键词')
          await browser.navigate(douyin + '/search/' + encodeURIComponent(input.keyword))
        }
        const page = await wait(() => evaluate('douyin-videos', { count }), '当前页面没有显示可核对的作品记录')
        return { state: 'synced', items: page.items }
      }
      if (input.action === 'sync-videos') {
        const path = '/platform/post/list'
        await browser.navigate(channels + path)
        const page = await wait(() => evaluate('sync-videos', { path }), '视频号视频管理页没有可核对的平台记录')
        return { state: 'synced', kind: 'videos', records: page.records }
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
        const video = await this.file(input.platform, input.video, 'video')
        if (isDouyin) {
          await browser.navigate(creator + '/creator-micro/content/upload')
          await wait(() => evaluate('creatorIdentity', { account: identity.id, accountName: identity.name }),
            '无法在抖音创作者后台核对所选账号')
        }
        else {
          const home = await evaluate('address')
          if (!home?.path) throw new PageBlocked('无法识别视频号助手首页')
          await wait(() => evaluate('channels-open-publisher', { path: home.path, labels: ['发表视频', '发布视频'] }), '视频号助手没有显示发表视频入口')
        }
        if (isDouyin) await wait(() => browser.upload(video, 'video'), '平台没有显示视频上传控件', 60)
        const prepared = isDouyin ? await wait(() => evaluate('douyin-publish-editor'), '抖音未进入可填写文案的作品编辑页，尚未提交发布', 150) : await wait(async () => {
          const page = await evaluate('address')
          return page?.path && /^\/platform\/post\/create\/?$/.test(page.path) ? page : null
        }, '创建作品页面未加载')
        const origin = URL.parse(prepared.address || '')?.origin
        if (origin !== (isDouyin ? creator : channels) || !prepared.path || !/(?:post|upload|publish)/i.test(prepared.path))
          throw new PageBlocked('平台没有进入作品编辑页')
        const scope = { path: prepared.path, channelsPublish: !isDouyin }
        if (!isDouyin) {
          await wait(() => browser.upload(video, 'video'), '平台没有显示视频上传控件', 60)
          await wait(async () => {
            const state = await evaluate('channelsPublishState', scope)
            if (state?.message) throw new PageBlocked(state.message)
            return state?.found === true
          }, '视频号没有生成可播放的在线预览，尚未点击发表', 210)
        }
        if (input.text) await this.fill(browser, evaluate, wait, { ...scope, labels: ['caption'] }, input.text)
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
        await wait(async () => {
          submitted = true
          const clicked = await evaluate('submit', { ...scope, labels: ['发布', '发表'] })
          if (!clicked) submitted = false
          return clicked
        }, '平台尚未允许提交作品', 360)
        const receipt = await wait(async () => {
          const state = await evaluate(receiptAction, { channelsPublish: !isDouyin })
          if (state?.message) throw new PageBlocked(state.message)
          return state?.phase ? state : null
        }, '已点击发表，平台未返回可确认的投稿回执', 70)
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
      return { state: submitted ? 'unknown' : 'blocked',
        message: error instanceof PageBlocked ? error.message : signal.aborted ? '网页任务已停止或超时' : '平台后台或账号浏览器暂不可用' }
    } finally {
      await driver?.close()
      this.profiles.delete(key)
      this.active.delete(id)
    }
  }

  private async fill(browser: Driver, page: Driver['evaluate'], wait: <T>(read: () => Promise<T | undefined | null | false>, message: string, ticks?: number) => Promise<T>,
    target: object, text: string, command = 'fill') {
    const readField = async () => {
      const field = await page(command, target)
      if (field?.message) throw new PageBlocked(field.message)
      return field
    }
    const field = await wait(readField, '平台没有显示此任务的输入框')
    if (field.value && field.value.trim() !== text.trim()) throw new PageBlocked('平台输入框已有其他文本')
    if (field.value?.trim() !== text.trim()) await browser.type(text)
    if ((await readField())?.value?.trim() !== text.trim()) throw new PageBlocked('平台未保留完整的任务文案')
  }

  private async file(platform: Platform, filename: string, kind: 'video' | 'image'): Promise<string> {
    const assetDir = await realpath(join(this.pluginData, platform, 'assets'))
    const file = await realpath(join(assetDir, filename))
    if (dirname(file) !== assetDir || basename(file) !== filename || !(await stat(file)).isFile() ||
      !(kind === 'video' ? /^\.mp4$/i : /^\.(png|jpe?g|webp)$/i).test(extname(file))) throw new PageBlocked('素材不在当前插件的素材目录中')
    return file
  }
}
