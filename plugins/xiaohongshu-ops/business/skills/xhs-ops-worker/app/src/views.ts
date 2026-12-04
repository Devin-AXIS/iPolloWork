import type { AccountBinding, BrandProfile, BrowserJob, InboxComment, Interaction, KnowledgeItem, MediaAsset, PlatformSnapshot, ReviewItem } from './types.js'
import { searchSorts, type PostDraft, type StudioService } from './studio.js'

type Nav = 'publishing' | 'works' | 'comments' | 'search' | 'jobs'

const assetVersion = '20261204.5'
const tabs: ReadonlyArray<readonly [Nav, string]> = [
  ['publishing', '发布'], ['works', '作品数据'],
  ['jobs', '任务'],
]

function tabHref(tab: Nav, accountId?: number): string {
  return `/${tab}${accountId === undefined ? '' : `?account=${accountId}`}`
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
}

function jsonScript(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
}

function formatDate(value: string | null): string {
  if (!value) return '暂无'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(value))
}

function lines(values: string[]): string {
  return values.join('\n')
}

function icon(name: string, label = ''): string {
  return `<i class="ti ti-${escapeHtml(name)}"${label ? ` aria-label="${escapeHtml(label)}"` : ' aria-hidden="true"'}></i>`
}

function statusLabel(value: string): string {
  const labels: Record<string, string> = {
    setup: '待确认', healthy: '已登录', blocked: '已阻断', reauthorize: '需重新登录', offline: '离线',
    draft: '草稿', active: '已安排', paused: '草稿', completed: '已完成', planned: '待生成', generating: '生成中',
    ready: '已就绪', scheduled: '已排期', publishing: '发布中', published: '已发布', failed: '失败', missed: '已错过',
    cancelled: '已取消', queued: '排队中', dispatched: '已派发', running: '执行中', succeeded: '已完成',
    needs_reconcile: '待核对', skipped: '已跳过', pending: '待审核', approved: '已通过', rejected: '已拒绝',
    review: '需审核', organic_comment: '用户评论', managed_comment: '账号互动', reply: '回复',
  }
  return labels[value] ?? value
}

function status(value: string): string {
  return `<span class="status status-${escapeHtml(value)}">${escapeHtml(statusLabel(value))}</span>`
}

function shell(title: string, active: Nav, body: string, pageData?: unknown, accountId?: number, accounts: AccountBinding[] = []): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <meta name="theme-color" content="#f7f8f6">
    <title>${escapeHtml(title)} | 小红书运营台</title>
    <link rel="stylesheet" href="/icons/tabler-icons.min.css?v=3.46.0">
    <link rel="stylesheet" href="/assets/app.css?v=${assetVersion}">
  </head>
  <body data-page="${active}" data-social-workbench>
    <div class="app-shell">
    <header class="topbar">
      <h1>小红书运营台</h1>
      ${accountBar(accounts, active, accounts.find(item => item.id === accountId) ?? accounts[0])}
    </header>
    <div id="workbench-tabs"><nav aria-label="运营功能">${tabs.map(([id, label]) => `<a href="${tabHref(id, accountId)}" data-tab="${id}" ${active === id ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav></div>
    <main class="app-main"><p class="workbench-entry-notice" data-workbench-entry-notice role="status" hidden></p>${body}</main>
    </div>
    ${accountDialogs(accounts.find(item => item.id === accountId) ?? accounts[0])}
    <div id="toast-region" class="toast-region" aria-live="polite"></div>
    ${pageData === undefined ? '' : `<script type="application/json" id="page-data">${jsonScript(pageData)}</script>`}
    <script src="/assets/app.js?v=${assetVersion}" defer></script>
  </body>
</html>`
}

function empty(title: string, detail: string, action = ''): string {
  return `<div class="empty-state">${icon('clipboard-text')}<strong>${escapeHtml(title)}</strong><p>${escapeHtml(detail)}</p>${action}</div>`
}

function accountAvatar(account: AccountBinding): string {
  return `<span class="account-avatar" aria-hidden="true">${account.avatarUrl ? `<img data-account-avatar src="${escapeHtml(account.avatarUrl)}" alt="" referrerpolicy="no-referrer">` : ''}<span data-avatar-fallback ${account.avatarUrl ? 'hidden' : ''}>${escapeHtml(account.displayName.slice(0, 1) || account.handle.slice(0, 1) || '小')}</span></span>`
}

function accountBar(accounts: AccountBinding[], panel: Nav, primary: AccountBinding | undefined): string {
  const accountHref = (id: number) => `${panel}?account=${id}`
  return `<section class="account-tools" aria-label="当前账号">
    <select id="account-library-picker" data-account-picker aria-label="当前账号" ${primary ? '' : 'disabled'}>${accounts.length ? accounts.map(item => `<option value="${accountHref(item.id)}" ${item.id === primary?.id ? 'selected' : ''}>${escapeHtml(item.displayName)}</option>`).join('') : '<option value="">暂无账号</option>'}</select>
    <button class="button button-secondary" type="button" ${primary ? 'data-account-settings' : 'data-open-account-form'}><span data-ui-icon="Settings"></span>账号管理</button>
    <button class="button icon-button" type="button" data-refresh-workbench aria-label="刷新状态"><span data-ui-icon="RefreshCw"></span></button>
  </section>`
}

function accountCard(account: AccountBinding): string {
  const loggedIn = account.sessionStatus === 'healthy'
  return `<article class="account-card surface" data-account-id="${account.id}">
    <header>${accountAvatar(account)}<div><div><strong>${escapeHtml(account.displayName)}</strong>${status(account.sessionStatus)}</div><span>小红书号 ${escapeHtml(account.expectedProfileId)}</span></div><button class="icon-button" type="button" data-toggle-account-details aria-label="展开账号设置">${icon('chevron-down')}</button></header>
    ${account.lastError ? `<p class="account-error">${icon('alert-circle')} ${escapeHtml(account.lastError)}</p>` : ''}
    <div class="account-actions"><a class="button button-secondary" href="https://creator.xiaohongshu.com/new/home" data-account-login data-login-account-id="${account.id}" ${account.browserProfileId ? `data-browser-profile-id="${escapeHtml(account.browserProfileId)}"` : ''} target="_blank" rel="noreferrer">${loggedIn ? '检查登录' : '扫码登录'}</a>
      <button class="button button-secondary" type="button" data-open-community-account="${account.id}" aria-describedby="community-login-help-${account.id}">打开小红书社区</button>
      <button class="button button-ghost delete-account-trigger" type="button" data-delete-account="${account.id}" data-account-name="${escapeHtml(account.displayName)}">${icon('trash')} 删除绑定</button></div>
    <p class="caption" id="community-login-help-${account.id}">在社区点「我」，确认小红书号与上方一致。如有不同，请在社区窗口切换后返回重试。</p>
    <form class="account-edit-form" data-account-edit="${account.id}" hidden>
      <div class="setting-grid"><div class="field"><label>显示名称<input name="displayName" value="${escapeHtml(account.displayName)}" required></label></div><div class="field"><label>创作台地址<input name="profileUrl" type="url" value="${escapeHtml(account.profileUrl)}" required></label></div></div>
      <div class="setting-grid"><div class="field"><label>账号定位<input name="position" value="${escapeHtml(account.position)}" required></label></div><div class="field"><label>目标受众<input name="audience" value="${escapeHtml(account.audience)}" required></label></div></div>
      <div class="field"><label>内容栏目<textarea name="contentColumns" rows="3" required>${escapeHtml(lines(account.contentColumns))}</textarea></label></div>
      <details><summary>高级设置</summary><div class="setting-grid"><div class="field"><label>笔记语气<input name="noteTone" value="${escapeHtml(account.noteTone)}" required></label></div><div class="field"><label>互动语气<input name="commentTone" value="${escapeHtml(account.commentTone)}" required></label></div></div><div class="setting-grid"><div class="field"><label>禁用主题<textarea name="bannedTopics" rows="2">${escapeHtml(lines(account.bannedTopics))}</textarea></label></div><div class="field"><label>每天最多发布<input name="dailyLimit" type="number" min="1" max="20" value="${account.dailyLimit}" required></label></div></div><input name="workerThreadId" type="hidden" value="${escapeHtml(account.workerThreadId ?? '')}"></details>
      <footer><button class="button button-primary" type="submit">保存设置</button><button class="button button-ghost" type="button" data-toggle-account="${account.id}" data-enabled="${account.enabled ? 'false' : 'true'}">${account.enabled ? '暂停账号' : '启用账号'}</button></footer>
    </form>
  </article>`
}

type ContentPage = {
  accounts: AccountBinding[]; account: AccountBinding | undefined
  platform: PlatformSnapshot | null; revision: string
}

function workLink(value: string | null): string {
  const url = value ? URL.parse(value) : null
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port
    || !['www.xiaohongshu.com', 'xiaohongshu.com', 'creator.xiaohongshu.com', 'xhslink.com'].includes(url.hostname)) return ''
  return `<a class="button button-secondary" href="${escapeHtml(url.href)}" target="_blank" rel="noreferrer">查看作品</a>`
}

export function renderWorks({ accounts, account, platform, revision }: ContentPage): string {
  const articles = platform?.articles ?? []
  const metric = (label: string, value: number | null | undefined) => `<div class="analytics-metric"><span>${label}</span><strong>${value == null ? '—' : value.toLocaleString('zh-CN')}</strong></div>`
  const freshness = platform ? `${platform.source === 'browser' ? '浏览器可见页面 · 最近同步' : 'CSV 导入 · 更新于'} ${formatDate(platform.importedAt)}` : '尚未同步或导入平台数据'
  const heading = `<header class="section-heading social-overview-head"><div><h2 id="works-overview-title">作品数据</h2><p>${freshness}</p></div>
    <div class="actions">
      <button class="button button-secondary" type="button" ${account?.enabled ? `data-verify-account="${account.id}" data-sync-analytics` : 'disabled'}><span data-ui-icon="RefreshCw"></span>同步作品和数据</button>
      <button class="button button-secondary" type="button" data-review-analytics ${account?.enabled && articles.length ? '' : 'disabled'}>AI 复盘</button>
    </div>
  </header>`
  if (!account) {
    const body = `<section class="simple-page analytics-page social-overview" aria-labelledby="works-overview-title">${heading}${empty('还没有接入账号', '添加账号后可查看对应的作品和数据。')}</section>`
    return shell('作品数据', 'works', body, { accounts }, undefined, accounts)
  }

  const metrics = [{ key: 'views', label: '阅读' }, { key: 'likes', label: '点赞' }, { key: 'collections', label: '收藏' }, { key: 'comments', label: '评论' }] as const
  const summary = `<section class="surface panel social-overview-panel" aria-labelledby="works-summary-title">
    <h3 id="works-summary-title">整体数据</h3>
    <div class="analytics-metrics">
      ${metric('已同步作品', platform ? articles.length : null)}
      ${metric('粉丝数', platform?.followers)}
      ${metric('账号获赞', platform?.likes)}
      ${metric('账号收藏', platform?.collections)}
      ${metric('已同步阅读', articles.some(item => item.views !== null) ? articles.reduce((sum, item) => sum + (item.views ?? 0), 0) : null)}
    </div>
  </section>`
  const platformWorks = `<section class="surface panel social-overview-panel" aria-labelledby="works-list-title">
    <h3 id="works-list-title">作品列表</h3>
    <div class="analytics-table social-overview-table" role="region" tabindex="0" aria-label="作品指标">
      <table><thead><tr><th scope="col">作品</th>${metrics.map(({ label }) => `<th scope="col">${label}</th>`).join('')}<th scope="col">操作</th></tr></thead>
      <tbody>${articles.length ? articles.map(item => `<tr>
        <td class="social-work-title"><strong>${escapeHtml(item.title)}</strong></td>
        ${metrics.map(({ key }) => `<td>${item[key]?.toLocaleString('zh-CN') ?? '—'}</td>`).join('')}
        <td class="social-work-controls">${workLink(item.url) || '—'}</td>
      </tr>`).join('') : `<tr><td colspan="${metrics.length + 2}">${platform ? '当前同步范围内没有作品。' : '同步后可查看作品和指标。'}</td></tr>`}</tbody></table>
    </div>
  </section>`
  const body = `<section class="simple-page analytics-page works-page social-overview" aria-labelledby="works-overview-title">${heading}${summary}${platformWorks}</section>`
  const accountMetrics = articles.slice(0, 100).map(({ title, views, likes, collections, comments }) => ({ title, views, likes, collections, comments }))
  return shell('作品数据', 'works', body, { accounts, accountId: account.id, accountMetrics, state: revision }, account.id, accounts)
}

function accountDialogs(account: AccountBinding | undefined): string {
  const deleteDialog = `<dialog id="account-delete-dialog" aria-labelledby="delete-account-title" aria-describedby="delete-account-description"><form method="dialog"><h2 id="delete-account-title">删除账号绑定</h2><p>确定删除「<strong data-delete-account-name></strong>」的绑定？</p><p id="delete-account-description">删除后停止此账号的后续任务，历史记录保留。之后可重新接入。</p><p data-delete-account-error role="alert"></p><footer><button class="button button-secondary" value="cancel">取消</button><button class="button button-danger" type="button" data-confirm-delete-account>删除绑定</button></footer></form></dialog>`
  return `      <dialog id="account-onboarding" class="account-dialog connect-panel" aria-label="添加小红书账号">
        <header><h2>添加小红书账号</h2><button class="icon-button" type="button" data-close-account-form aria-label="关闭">${icon('x')}</button></header>
        <form id="account-form">
          <p>填写创作服务平台显示的昵称和小红书号，扫码后自动核对。</p>
          <div class="setting-grid"><div class="field"><label for="account-name">昵称</label><input id="account-name" name="displayName" maxlength="100" required autocomplete="off"></div><div class="field"><label for="profile-id">小红书号</label><input id="profile-id" name="expectedProfileId" maxlength="200" required autocomplete="off"></div></div>
          <details><summary>内容设置</summary><div class="stack"><div class="field"><label for="position">账号定位</label><input id="position" name="position" value="品牌日常与产品实践" required></div><div class="field"><label for="audience">主要受众</label><input id="audience" name="audience" value="关注产品体验和实用技巧的用户" required></div><div class="field"><label for="columns">内容栏目（每行一个）</label><textarea id="columns" name="contentColumns" rows="3" required>品牌日常\n产品体验\n使用技巧</textarea></div></div></details>
          <input name="profileUrl" type="hidden" value="https://creator.xiaohongshu.com/new/home"><input name="noteTone" type="hidden" value="真实、清楚、自然"><input name="commentTone" type="hidden" value="友好、具体、不夸张"><input name="bannedTopics" type="hidden" value="未核实承诺\n站外导流"><input name="dailyLimit" type="hidden" value="2">
          <button class="button button-primary" type="submit">保存并扫码</button>
        </form>
      </dialog>
    ${account ? `<dialog id="account-settings-dialog" class="account-dialog" aria-label="账号管理"><header><h2>账号管理</h2><button type="button" class="icon-button" data-close-account-settings aria-label="关闭账号设置">${icon('x')}</button></header>${accountCard(account)}<footer><button class="button button-secondary" type="button" data-open-account-form><span data-ui-icon="Plus"></span>添加账号</button></footer></dialog>` : ''}
    ${deleteDialog}`
}

function interactionHistory(input: { interactions: Interaction[]; reviews: ReviewItem[]; accounts: AccountBinding[]; account: AccountBinding | undefined }): string {
  const pending = input.reviews.filter((review) => review.status === 'pending')
  const body = `<section class="interaction-layout"><div class="surface panel"><div class="section-heading"><div><h2>待人工审核</h2><p>${pending.length} 条待处理</p></div></div><div class="review-list">${pending.length ? pending.map((review) => { const account = input.accounts.find((candidate) => candidate.id === review.accountId); return `<article class="review-card"><header><span>由 ${escapeHtml(account?.displayName ?? '账号已移除')} 回复</span>${status(review.status)}</header><blockquote>${escapeHtml(review.sourceText)}</blockquote><div class="risk-list">${review.riskLabels.map((risk) => `<span>${escapeHtml(risk)}</span>`).join('')}</div><label>建议回复<textarea rows="4" data-review-text="${review.id}">${escapeHtml(review.suggestedText)}</textarea></label><footer><button class="button button-primary" data-review-action="approved" data-review-id="${review.id}">批准并排队</button><button class="button button-secondary" data-review-action="rejected" data-review-id="${review.id}">拒绝</button></footer></article>` }).join('') : empty('没有待审核内容', '敏感互动会自动暂停，不会直接发送。')}</div></div><div class="surface panel"><div class="section-heading"><div><h2>最近互动</h2><p>保留最近 100 条结果</p></div></div><div class="activity-list">${input.interactions.length ? input.interactions.map((interaction) => `<article><span class="activity-icon">${icon(interaction.kind === 'reply' ? 'corner-up-left' : 'message-circle')}</span><div><strong>${escapeHtml(statusLabel(interaction.kind))}${interaction.remoteAuthor ? ` · ${escapeHtml(interaction.remoteAuthor)}` : ''}</strong><p>${escapeHtml(interaction.body)}</p><small>${formatDate(interaction.createdAt)}</small></div>${status(interaction.status)}</article>`).join('') : empty('还没有互动记录', '任务发布后，互动结果会自动出现在这里。')}</div></div></section>`
  return body
}

type StudioPage = { revision: string; accounts: AccountBinding[]; account: AccountBinding | undefined; data: ReturnType<StudioService['state']> | null }
function studioButton(kind: string, label: string, primary = false, disabled = false): string {
  return `<button type="button" class="button button-${primary ? 'primary' : 'secondary'}" data-studio-action="${kind}" ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</button>`
}
function mediaPreview(asset: MediaAsset, controls = false): string {
  return asset.mimeType === 'video/mp4' ? `<video src="/media/${asset.id}" preload="metadata" ${controls ? 'controls' : ''} aria-label="${escapeHtml(asset.filename)}"></video>` : `<img src="/media/${asset.id}" alt="${escapeHtml(asset.filename)}" loading="lazy">`
}
export function renderPublishing(input: StudioPage & { draftId?: string | undefined }): string {
  const { accounts, account, data } = input
  if (!account || !data) {
    const body = `<div class="simple-page"><header class="simple-heading"><h1>作品草稿</h1></header>
      ${empty('请先接入并启用账号', '请使用顶部“添加账号”，然后选择发帖账号。')}</div>`
    return shell('发帖', 'publishing', body, { accounts }, undefined, accounts)
  }

  const draft = data.drafts.find(item => item.id === input.draftId) ?? (input.draftId ? undefined : data.drafts[0])
  const locked = Boolean(draft?.jobId)
  const published = draft?.status === 'succeeded'
  const current: Partial<PostDraft> = draft ?? { mediaKind: 'video', assetIds: [], topics: [] }
  const video = current.mediaKind === 'video'
  const videos = data.assets.filter(asset => asset.mimeType === 'video/mp4')
  const images = data.assets.filter(asset => asset.mimeType !== 'video/mp4')
  const selectedAssets = (current.assetIds ?? []).flatMap(id => data.assets.filter(asset => asset.id === id))
  const mediaHint = video ? 'MP4 · 最大 200 MB' : '最多 9 张 JPG、PNG 或 WebP · 每张最大 15 MB'
  const draftHref = (id: string) => `/publishing?account=${account.id}&amp;draft=${encodeURIComponent(id)}`
  const draftRecord = (item: PostDraft) => `<li class="draft-record">
    <a href="${draftHref(item.id)}"${item.id === draft?.id ? ' aria-current="page"' : ''}>
      <strong>${escapeHtml(item.name)}</strong><span class="caption">${formatDate(item.updatedAt)}</span>
      ${status(item.status)}
    </a>
  </li>`
  const sortedDrafts = [...data.drafts].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  const recent = sortedDrafts.slice(0, 5)
  const older = sortedDrafts.slice(5)
  const missing = [!current.title?.trim() && '标题', !current.body?.trim() && (video ? '视频文案' : '正文'), !selectedAssets.length && (video ? '视频' : '图片')].filter(Boolean)
  const description = locked ? `${statusLabel(draft?.status ?? '')} · 另存后可继续编辑` : draft ? '已保存到本地' : '准备内容，核对账号和作品后发布'

  const media = `<div class="studio-media">
    <label class="field" ${video ? '' : 'hidden'}>视频<select data-video-asset aria-label="选择视频" ${locked ? 'disabled' : ''}>
      <option value="">不选择视频</option>
      ${videos.map(asset => `<option value="${escapeHtml(asset.id)}"${current.assetIds?.includes(asset.id) ? ' selected' : ''}>${escapeHtml(asset.filename)}</option>`).join('')}
    </select></label>
    <div class="publish-assets" data-image-assets ${video ? 'hidden' : ''}>
      <div class="studio-toolbar"><span>图片</span><span class="caption" data-media-count>已选 ${video ? 0 : selectedAssets.length} / 9</span></div>
      <div class="media-picker">
        ${images.map(asset => `<label class="media-choice">
          <input type="checkbox" name="assetIds" value="${escapeHtml(asset.id)}" aria-label="${escapeHtml(asset.filename)}"
            ${current.assetIds?.includes(asset.id) ? 'checked' : ''} ${locked ? 'disabled' : ''}>
          ${mediaPreview(asset)}<span title="${escapeHtml(asset.filename)}">${escapeHtml(asset.filename)}</span>
        </label>`).join('')}
        ${images.length ? '' : '<p class="muted-copy">暂无图片素材</p>'}
      </div>
    </div>
    <div class="studio-toolbar">
      <button type="button" class="button button-secondary" data-upload-trigger ${locked ? 'disabled' : ''}>上传${video ? '视频' : '图片'}</button>
      <span class="publish-media-hint" data-media-hint>${mediaHint}</span>
      <input type="file" data-studio-upload aria-label="上传素材" hidden
        accept="${video ? 'video/mp4' : 'image/png,image/jpeg,image/webp'}"${video ? '' : ' multiple'} ${locked ? 'disabled' : ''}>
    </div>
    ${locked ? '' : `
    <details class="publish-disclosure" data-workspace-import hidden>
      <summary>从工作区导入素材</summary>
      <div class="publish-disclosure-body publish-import">
        <label class="field">素材路径<input name="sourcePath" placeholder="当前工作区内的文件路径"></label>
        <button type="button" class="button button-secondary" data-import-media disabled>导入素材</button>
      </div>
    </details>`}
  </div>`

  const body = `<div class="simple-page studio-page publishing-page">
    <div class="publishing-grid">
      <form id="post-draft-form" class="surface panel studio-form publish-form">
        <header class="publish-header">
          <div><h2>作品草稿</h2><p class="caption" data-draft-state aria-live="polite">${description}</p></div>
          <a data-new-draft class="button button-ghost" href="${draftHref('new')}">＋ 新建草稿</a>
        </header>
        <fieldset ${locked ? 'disabled' : ''}>
          <label class="field">草稿名称<input name="name" maxlength="80" value="${escapeHtml(current.name)}" placeholder="用于区分本地草稿"></label>
          <div class="setting-grid">
            <label class="field">标题<input name="title" maxlength="100" value="${escapeHtml(current.title)}" placeholder="填写发布时显示的标题"></label>
            <label class="field">作品类型<select name="mediaKind">
              <option value="video" ${video ? 'selected' : ''}>视频</option><option value="image" ${video ? '' : 'selected'}>图文</option>
            </select></label>
          </div>
          <label class="field"><span data-body-label>${video ? '视频文案' : '正文'}</span><textarea name="body" rows="6" maxlength="10000" placeholder="写下这条作品要表达的内容">${escapeHtml(current.body)}</textarea></label>
          <label class="field">话题<textarea name="topics" rows="1" placeholder="每行填写一个话题">${escapeHtml(lines(current.topics ?? []))}</textarea></label>
        </fieldset>
        ${media}
        ${locked ? '' : `<details class="publish-disclosure" data-draft-assist>
          <summary>创作选项</summary>
          <div class="publish-disclosure-body">
            <label class="field">AI 创作要求<textarea name="brief" rows="3" maxlength="4000"
              placeholder="写什么、给谁看、用什么语气">${escapeHtml(current.brief)}</textarea></label>
            <div class="studio-toolbar">
              <span data-generate-kind="image" ${video ? 'hidden' : ''}>${studioButton('image', '图片工作台生成')}</span>
              <span data-generate-kind="video" ${video ? '' : 'hidden'}>${studioButton('video', '视频工作台生成')}</span>
            </div>
          </div>
        </details>`}
        <footer class="studio-footer publish-footer">
          <p class="caption" data-publish-note ${locked || !missing.length ? 'hidden' : ''}>${missing.length ? `发布前请补全${missing.join('、')}` : ''}</p>
          <p class="caption" data-studio-feedback role="status"></p>
          <div class="publish-footer-actions">
            <div class="studio-toolbar">
              ${locked ? '' : `<button type="submit" class="button button-secondary">保存草稿</button>${studioButton('draft', 'AI 起草')}`}
              ${draft ? '<button type="button" class="button button-secondary" data-save-copy>另存一份</button>' : ''}
            </div>
            <div class="studio-toolbar">
              ${studioButton('publish', published ? '已发布' : locked ? '查看任务' : '发布作品', true, published || !locked && missing.length > 0)}
            </div>
          </div>
        </footer>
      </form>
      <aside class="publish-side">
        <section class="surface panel post-preview" aria-labelledby="publish-preview-heading">
          <h2 id="publish-preview-heading">内容预览</h2>
          <div class="preview">
            <div data-preview-media class="publish-preview-media"${selectedAssets.length ? '' : ' hidden'}>${selectedAssets.map(asset => mediaPreview(asset, true)).join('')}</div>
            <strong data-preview-title>${escapeHtml(current.title || '未填写标题')}</strong>
            <p data-preview-body>${escapeHtml(current.body || '文案将在这里显示')}</p>
            <p class="preview-topics" data-preview-topics>${escapeHtml((current.topics ?? []).map(t => '#' + t.replace(/^#/, '')).join(' '))}</p>
            <p class="caption" data-preview-filename>${video ? escapeHtml(selectedAssets[0]?.filename || '尚未选择视频') : selectedAssets.length ? `已选择 ${selectedAssets.length} 张图片` : '尚未选择图片'}</p>
          </div>
        </section>
        <section class="surface panel recent-drafts" aria-labelledby="recent-drafts-heading">
          <h2 id="recent-drafts-heading">最近草稿</h2>
          ${recent.length ? `<ol class="draft-list">${recent.map(draftRecord).join('')}</ol>` : '<p class="caption">保存后可在这里继续编辑</p>'}
          ${older.length ? `<details class="publish-disclosure"><summary>更多草稿（${older.length}）</summary>
            <ol class="draft-list publish-disclosure-body">${older.map(draftRecord).join('')}</ol></details>` : ''}
        </section>
      </aside>
    </div>
  </div>`
  return shell('发帖', 'publishing', body, { accounts, accountId: account.id, draft: draft ?? null, state: input.revision }, account.id, accounts)
}

export function renderSearch(input: StudioPage & { searchId?: string | undefined; platform?: PlatformSnapshot | null }): string {
  const { accounts, account, data } = input
  const accountSearch = `<div data-account-work-search></div>`
  if (!account || !data) return shell('搜索', 'search', `<div class="simple-page">${accountSearch}</div>`, { accounts }, account?.id, accounts)
  const search = data.searches.find(item => item.id === input.searchId) ?? data.searches[0]
  const metric = (n: number | null) => n === null ? '—' : n.toLocaleString('zh-CN')
  const interrupted = search && ['waiting_login', 'failed'].includes(search.status)
  // Older installed versions recorded login challenges as generic failures.
  const waitingLogin = search?.status === 'waiting_login' || (search?.status === 'failed' && /登录|扫码/.test(search.error))
  const recovery = interrupted ? `<div class="studio-toolbar result-actions" role="status"><p>${waitingLogin ? '如果网页提示登录，请点「在网页搜索」打开所选账号的浏览器。完成扫码后，继续本次搜索。' : '上次搜索未完成，可以按原关键词和排序重试。'}继续只读取帖子，不发送评论。</p>${studioButton('resume-search', waitingLogin ? '扫码完成，继续搜索' : '重试搜索', true)}</div>` : ''
  const config = `<form id="post-search-form" class="surface panel studio-form"><div class="search-query-row"><label class="field">搜索关键词<input name="query" value="${escapeHtml(search?.query)}" maxlength="100" placeholder="例如：桌面收纳、户外露营" required></label><label class="field">平台排序<select name="sort">${Object.entries(searchSorts).map(([value, label]) => `<option value="${value}" ${search?.sort === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="field">最多评论<input name="limit" type="number" min="1" max="20" value="${search?.limit ?? 5}" required></label></div><div class="setting-grid"><label class="field">排除词<input name="exclude" value="${escapeHtml(search?.exclude)}" maxlength="500" placeholder="例如：广告、抽奖（逗号分隔）"></label><label class="field">评论要求<textarea name="instruction" rows="2" maxlength="3000" placeholder="例如：以交流经验为主，简短自然，结尾可提一个相关问题">${escapeHtml(search?.instruction)}</textarea></label></div><footer class="studio-footer"><p class="muted-copy">通过当前账号搜索，已评论的帖子会跳过。发送前需要确认。</p><div class="studio-toolbar"><button class="button button-primary" type="submit">搜索帖子</button>${studioButton('auto-comment', 'AI 自动找帖并评论')}</div></footer></form>`
  const results = `<section class="surface panel search-results"><div class="section-heading"><div><h2>相关帖子 <span class="result-count">${search?.results.length ?? 0}</span></h2><p>${search ? search.status === 'pending' ? '正在使用所选账号搜索帖子。' : interrupted ? escapeHtml(search.error) : `搜索“${escapeHtml(search.query)}” · ${searchSorts[search.sort]} · ${formatDate(search.updatedAt)}` : '搜索后，候选帖子会显示在这里。'}</p></div><label class="result-sort">列表排序<select data-result-sort aria-label="候选列表排序"><option value="general">原始顺序</option><option value="newest">最新</option><option value="likes">点赞数</option><option value="comments">评论数</option><option value="collections">收藏数</option></select></label></div>${recovery}${data.searches.length ? `<label class="search-history">最近搜索<select id="search-picker">${data.searches.map(item => `<option value="${item.id}" ${item.id === search?.id ? 'selected' : ''}>${escapeHtml(item.query)} · ${formatDate(item.updatedAt)}</option>`).join('')}</select></label>` : ''}<div class="studio-toolbar result-actions">${studioButton('select', 'AI 筛选并写评论', false, !search?.results.length)}${studioButton('polish', 'AI 润色已选评论', false, !search?.results.length)}<button type="button" class="button button-ghost" data-select-posts ${!search?.results.length ? 'disabled' : ''}>选择前 ${search?.limit ?? 5} 篇</button><span data-selection-count role="status">已选 ${search?.results.filter(item => item.selected).length ?? 0} 篇</span></div><div class="candidate-list">${search?.results.map((item, index) => `<article class="candidate-card" data-post-id="${escapeHtml(item.id)}" data-order="${index}" data-likes="${item.likes ?? -1}" data-comments="${item.comments ?? -1}" data-collections="${item.collections ?? -1}" data-newest="${item.publishedAt ? Date.parse(item.publishedAt) : -1}"><div class="candidate-heading"><input type="checkbox" aria-label="选择 ${escapeHtml(item.title)}" data-post-selected ${item.selected ? 'checked' : ''} ${item.jobId ? 'disabled' : ''}><div><a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer" data-account-login ${account.browserProfileId ? `data-browser-profile-id="${escapeHtml(account.browserProfileId)}"` : ''}><h3>${escapeHtml(item.title)} ${icon('external-link')}</h3></a><small>${escapeHtml(item.author || '作者未知')} · ${item.publishedAt ? formatDate(item.publishedAt) : '发布时间未知'}</small></div>${item.jobId ? status(item.status) : ''}</div><p class="candidate-excerpt">${escapeHtml(item.excerpt)}</p><div class="candidate-metrics"><span>♡ ${metric(item.likes)}</span><span>评论 ${metric(item.comments)}</span><span>收藏 ${metric(item.collections)}</span></div>${item.reason ? `<p class="candidate-reason">${escapeHtml(item.reason)}</p>` : ''}<label class="field">这篇帖子的评论<textarea data-post-comment rows="2" maxlength="1000" placeholder="输入评论，或让 AI 根据原帖起草…" ${item.jobId ? 'disabled' : ''}>${escapeHtml(item.comment)}</textarea></label></article>`).join('') || empty(waitingLogin ? '等待登录后继续搜索' : interrupted ? '搜索尚未完成' : search?.status === 'ready' ? '没有找到相关帖子' : '等待搜索结果', interrupted ? '完成上方操作后，帖子会回到这个列表。' : search?.status === 'ready' ? '换一个关键词，或调整排序再试一次。' : '搜索完成后会在工作台显示结果。')}</div><footer class="studio-footer"><span data-studio-feedback role="status">评论可逐条编辑，发送后保留执行状态。</span><div class="studio-toolbar"><button class="button button-secondary" type="button" data-save-comments ${!search?.results.length ? 'disabled' : ''}>保存评论</button>${studioButton('comment', '发送选中评论', true, !search?.results.length)}</div></footer></section>`
  const sync = `<button type="button" hidden data-verify-account="${account.id}" data-sync-analytics>同步作品</button>`
  const platformSearch = `<details class="panel social-extra" ${input.searchId || search?.status === 'pending' || interrupted ? 'open' : ''}><summary>搜索平台作品</summary><div class="social-stack">${config}${results}</div></details>`
  return shell('搜索', 'search', `<div class="simple-page studio-page social-stack">${accountSearch}${sync}${platformSearch}</div>`,
    { accounts, accountId: account.id, accountWorks: input.platform?.articles.map(({ title, url }) => ({ title, url })) ?? [], search: search ?? null, state: input.revision }, account.id, accounts)
}

function commentWork(value: string | null | undefined): string {
  const link = value ? URL.parse(value) : null
  return link?.protocol === 'https:' && !link.username && !link.password && !link.port && ['www.xiaohongshu.com', 'xiaohongshu.com'].includes(link.hostname)
    && /^\/(?:explore|discovery\/item)\/[\da-z_-]+\/?$/i.test(link.pathname) ? 'https://www.xiaohongshu.com/explore/' + link.pathname.split('/').filter(Boolean).at(-1) : ''
}

export function renderComments(input: {
  accounts: AccountBinding[]; account: AccountBinding | undefined; interactions: Interaction[]; reviews: ReviewItem[]; revision: string
  inbox: InboxComment[]; inboxSync: { at: string; count: number } | null
  work?: string | undefined; platform?: PlatformSnapshot | null
}): string {
  const { accounts, account, revision, inbox, inboxSync } = input
  const selectedWork = commentWork(input.work)
  const workTitles = new Map<string, string>()
  for (const work of input.platform?.articles ?? []) {
    const key = commentWork(work.url)
    if (key) workTitles.set(key, work.title)
  }
  for (const item of inbox) {
    const key = commentWork(item.resultUrl)
    if (key && !workTitles.has(key)) workTitles.set(key, '作品 ' + key.split('/').at(-1))
  }
  if (selectedWork && !workTitles.has(selectedWork)) workTitles.set(selectedWork, '当前作品')
  const inboxEntries = inbox.filter(item => !selectedWork || commentWork(item.resultUrl) === selectedWork).map(item => {
    const reply = item.reply
    const canReply = account?.enabled && (!reply || ['queued', 'dispatched'].includes(reply.status))
    return `<article class="review-card"><header><strong>${escapeHtml(item.remoteAuthor)}</strong>${reply ? status(reply.status) : ''}</header>
      <blockquote>${escapeHtml(item.body)}</blockquote>${workLink(item.resultUrl)}
      ${reply?.error ? `<p class="candidate-reason">${escapeHtml(reply.error)}</p>` : ''}
      ${canReply ? `<form data-inbox-reply="${escapeHtml(item.id)}"><label class="field">回复内容<textarea name="body" rows="2" maxlength="1000" placeholder="输入针对这条评论的回复" required ${reply ? 'readonly' : ''}>${escapeHtml(reply?.body)}</textarea></label>
        <footer><button class="button button-secondary" type="submit">${reply ? '继续确认回复' : '发送回复'}</button></footer></form>` : ''}</article>`
  }).join('')
  const filters = account ? `<div class="social-filters"><label for="comment-work">选择作品</label><select id="comment-work" data-comment-work-picker aria-label="选择作品"><option value="">全部作品</option>${Array.from(workTitles, ([url, title]) => `<option value="${escapeHtml(url)}" ${url === selectedWork ? 'selected' : ''}>${escapeHtml(title)}</option>`).join('')}</select></div>` : ''
  const received = account ? `<section class="surface panel"><div class="section-heading"><div><h2>作品评论</h2>
    <p>${inboxSync ? `上次同步 ${formatDate(inboxSync.at)}，读取 ${inboxSync.count} 条` : '同步后查看所选账号作品的评论'}</p></div>
    ${account.enabled ? '<button class="button button-primary" type="button" data-sync-inbox-comments>同步评论</button>' : ''}</div>
    ${filters}<p data-inbox-feedback role="status" class="caption" hidden></p><div class="review-list">${inboxEntries || empty(inboxSync ? '暂无收到的评论' : '等待同步评论', inboxSync ? '当前没有可显示的评论。' : '点击同步后，读取到的评论会出现在这里。')}</div></section>` : ''
  const comments = account ? interactionHistory(input) : empty('还没有接入账号', '添加账号后可查看对应的评论记录。')
  return shell('评论', 'comments', `<div class="simple-page comments-page">${received}${comments}</div>`, { accounts, accountId: account?.id, state: revision }, account?.id, accounts)
}

export function renderBrand(input: { accounts: AccountBinding[]; brand: BrandProfile; knowledge: KnowledgeItem[]; assets: MediaAsset[] }): string {
  const body = `<div class="simple-page"><header class="simple-heading"><div><h1>内容参考</h1><p>在这里查看内容创作所需的事实、规则与素材。</p></div><a class="button button-secondary" href="/publishing">返回发帖</a></header><section class="surface panel"><h2>${escapeHtml(input.brand.name)}</h2><p class="muted-copy">${escapeHtml(input.brand.description || '暂无品牌说明')}</p><div class="reference-grid">${input.knowledge.map((item) => `<article><span>${escapeHtml(item.kind)}</span><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.body)}</p></article>`).join('') || empty('没有内容参考', '没有参考资料也可以创建通用内容任务；系统不会编造产品事实。')}</div></section></div>`
  return shell('内容参考', 'publishing', body, undefined, input.accounts[0]?.id, input.accounts)
}

export function renderJobs(input: {
  jobs: BrowserJob[]
  accounts: AccountBinding[]
  account: AccountBinding | undefined
  revision: string
  drafts?: readonly Pick<PostDraft, 'id' | 'jobId'>[]
}): string {
  const { jobs, accounts, account, revision, drafts = [] } = input
  const titles: Record<BrowserJob['type'], string> = {
    publish_note: '发布帖子', create_comment: '发表评论', reply_comment: '回复评论',
    scan_comments: '读取评论', verify_session: '验证账号',
  }
  const draftIds = new Map(drafts.flatMap(draft => draft.jobId === null ? [] : [[draft.jobId, draft.id] as const]))
  const cards = account ? jobs.map(job => {
    const name = job.type === 'verify_session' && job.payload.evidence?.syncAnalytics === true ? '同步数据' : titles[job.type]
    const result = job.status === 'succeeded' && job.resultUrl ? URL.parse(job.resultUrl) : null
    const resultUrl = result && !result.username && !result.password && (
      result.origin === 'https://www.xiaohongshu.com' && /^\/(?:explore|search_result|discovery\/item|note)\/[^/]+\/?$/.test(result.pathname)
      || result.origin === 'https://creator.xiaohongshu.com' && result.pathname.startsWith('/new/')
    ) ? result.href : null
    const draftId = draftIds.get(job.id)
    const actions = [
      draftId ? `<a class="button button-secondary" href="/publishing?account=${account.id}&amp;draft=${encodeURIComponent(draftId)}">查看草稿</a>` : '',
      resultUrl ? `<a class="button button-secondary" href="${escapeHtml(resultUrl)}" target="_blank" rel="noopener noreferrer">查看平台结果</a>` : '',
    ].join('')
    return `<article class="candidate-card">
      <header class="candidate-heading"><div><h3>${name}</h3><p class="caption">更新于 ${formatDate(job.updatedAt)}</p></div>${status(job.status)}</header>
      ${job.payload.title ? `<p class="candidate-excerpt">${escapeHtml(job.payload.title)}</p>` : ''}
      ${job.error ? `<p class="candidate-excerpt">${escapeHtml(job.error)}</p>` : ''}
      ${job.status === 'needs_reconcile' ? '<p class="candidate-reason">请到小红书核对实际结果，避免重复提交。</p>' : ''}
      ${actions ? `<div class="studio-toolbar">${actions}</div>` : ''}
    </article>`
  }).join('') : ''
  const fallback = account
    ? empty('还没有任务记录', '当前账号的发布、评论和同步任务会显示在这里。')
    : empty('还没有接入账号', '添加账号后可查看小红书运营任务。')
  const body = `<section class="surface panel"><header class="section-heading"><div><h1>任务记录</h1>
    ${account ? '<p>当前账号最近 100 条任务</p>' : ''}</div></header><div>${cards || fallback}</div></section>`
  return shell('任务', 'jobs', body, { accounts, accountId: account?.id ?? null, state: revision }, account?.id, accounts)
}

export function renderError(title: string, message: string, statusCode: number): string {
  return shell(title, 'publishing', `<section class="error-page"><span>${statusCode}</span><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><a class="button button-primary" href="/publishing">返回账号</a></section>`)
}
