import type { AccountBinding, BrandProfile, BrowserJob, InboxComment, Interaction, KnowledgeItem, MediaAsset, PlatformSnapshot, ReviewItem } from './types.js'
import type { OpsDatabase } from './db.js'
import { searchSorts, type PostDraft, type StudioService } from './studio.js'

type Nav = 'publishing' | 'works' | 'analytics' | 'comments' | 'search' | 'jobs'

const assetVersion = '20261202.5'
const tabs: ReadonlyArray<readonly [Nav, string]> = [
  ['publishing', '发布'], ['works', '作品'], ['analytics', '数据'],
  ['comments', '评论'], ['search', '搜索'], ['jobs', '任务'],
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
  <body data-page="${active}">
    <div class="app-shell">
    <header class="topbar">
      <div><h1>小红书运营台</h1><p class="caption">内容、账号和运营任务，一个地方管理</p></div>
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
    <select id="account-library-picker" data-account-picker aria-label="切换账号" ${primary ? '' : 'disabled'}>${accounts.length ? accounts.map(item => `<option value="${accountHref(item.id)}" ${item.id === primary?.id ? 'selected' : ''}>${escapeHtml(item.displayName)}</option>`).join('') : '<option value="">暂无账号</option>'}</select>
    ${primary ? '<button class="button button-secondary" type="button" data-account-settings><span data-ui-icon="Settings"></span>账号管理</button>' : ''}
    <button class="button button-secondary" type="button" data-open-account-form><span data-ui-icon="Plus"></span>添加账号</button>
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
  accounts: AccountBinding[]; account: AccountBinding | undefined; content: ReturnType<OpsDatabase['accountContent']> | null
  platform: PlatformSnapshot | null; revision: string
}

export function renderAnalytics(input: ContentPage): string {
  const { accounts, account, content, platform } = input
  const metric = (label: string, value: number | null | undefined) => `<div class="analytics-metric"><span>${label}</span><strong>${value == null ? '—' : value.toLocaleString('zh-CN')}</strong></div>`
  const heading = `<header class="simple-heading"><div><h1>账号与文章数据</h1><p>按账号查看平台表现与运营台文章记录。</p></div>${account?.enabled ? `<button class="button button-primary" type="button" data-verify-account="${account.id}" data-sync-analytics>同步数据</button>` : ''}</header>`
  if (!account || !content) return shell('数据', 'analytics', `<div class="simple-page analytics-page">${heading}${empty('还没有接入账号', '请使用顶部“添加账号”完成接入，再查看对应的数据。')}</div>`, { accounts }, undefined, accounts)
  const profile = `<section class="surface panel analytics-profile">${accountAvatar(account)}<div><h2>${escapeHtml(account.displayName)} ${status(account.sessionStatus)}</h2><p>小红书号 ${escapeHtml(account.expectedProfileId)} · ${account.enabled ? '已启用' : '已暂停'}</p><p>${escapeHtml(account.position)} · ${escapeHtml(account.audience)}</p></div></section>`
  const platformView = `<section class="surface panel"><div class="section-heading"><div><h2>平台数据</h2><p>${platform ? `来源：${platform.source === 'browser' ? '浏览器可见页面' : 'CSV 导入'} · 更新于 ${formatDate(platform.importedAt)}` : '尚未同步或导入平台数据；“—”表示未知，不代表 0。'}</p></div></div><div class="analytics-metrics">${metric('粉丝数', platform?.followers)}${metric('获赞数', platform?.likes)}${metric('收藏数', platform?.collections)}${metric('已记录文章', platform ? platform.articles.length : null)}</div>
    <details class="analytics-import"><summary>导入 / 更新平台数据</summary><p>点击「同步数据」可读取所选账号页面上的指标。需要重新登录时，可到账号管理扫码。也可下载模板导入数据，更新当前账号的指标快照。</p><a class="button button-secondary" href="/analytics/template.csv" download>下载 CSV 模板</a><p>“类型”填账号或文章，每行填写当前小红书号。账号行填写粉丝数、点赞数、收藏数；文章行填写标题、链接、阅读量、点赞数、收藏数、评论数。未知指标及不可见的文章链接留空，最多 200 篇文章。</p><form data-analytics-import="${account.id}"><label for="analytics-csv">选择 UTF-8 CSV 文件</label><input id="analytics-csv" name="csv" type="file" accept=".csv,text/csv" required><button class="button button-primary" type="submit">导入数据</button><p role="status" data-import-status></p></form></details>
    <p class="analytics-note">网页同步仅包含已读取页面中的文章，不代表全部历史文章；看不到的指标保留为未知。</p>${platform?.articles.length ? `<div class="analytics-table" tabindex="0" aria-label="平台文章指标，可横向滚动"><table><thead><tr><th>平台文章</th><th>阅读</th><th>点赞</th><th>收藏</th><th>评论</th></tr></thead><tbody>${platform.articles.map(item => `<tr><td>${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.title)} ${icon('external-link')}</a>` : escapeHtml(item.title)}</td>${[item.views, item.likes, item.collections, item.comments].map(value => `<td>${value == null ? '—' : value.toLocaleString('zh-CN')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="analytics-note">暂无平台文章指标。同步或导入后可查看每篇文章的阅读、点赞、收藏和评论数。</p>'}</section>`
  const counts = content.counts
  const local = `<section class="surface panel"><div class="section-heading"><div><h2>运营台文章记录</h2><p>仅统计在本运营台创建的文章，与平台历史文章分开显示。</p></div></div><div class="analytics-metrics">${metric('全部文章', content.total)}${metric('已发布', counts.published || 0)}${metric('待发布', ['planned', 'generating', 'ready', 'scheduled', 'publishing'].reduce((sum, key) => sum + (counts[key] || 0), 0))}${metric('失败 / 错过', (counts.failed || 0) + (counts.missed || 0))}</div>
    ${content.items.length ? `<div class="analytics-articles">${content.items.map(item => `<details class="analytics-article"><summary><span>${escapeHtml(item.title || '待生成文章')}</span>${status(item.status)}<small>${formatDate(item.publishedAt || item.scheduledAt)}</small></summary><div><p class="analytics-body">${escapeHtml(item.body || '正文尚未生成。')}</p>${item.topics.length ? `<p>${item.topics.map(topic => '#' + escapeHtml(topic)).join(' ')}</p>` : ''}${item.error ? `<p class="analytics-error">${escapeHtml(item.error)}</p>` : ''}${item.resultUrl && /^https:\/\//.test(item.resultUrl) ? `<a class="button button-secondary" href="${escapeHtml(item.resultUrl)}" target="_blank" rel="noreferrer">查看已发布文章</a>` : ''}</div></details>`).join('')}</div><nav class="analytics-pagination" aria-label="文章分页">${content.page > 1 ? `<a class="button button-secondary" href="/analytics?account=${account.id}&page=${content.page - 1}">上一页</a>` : ''}<span>第 ${content.page} / ${content.pages} 页 · 共 ${content.total} 篇</span>${content.page < content.pages ? `<a class="button button-secondary" href="/analytics?account=${account.id}&page=${content.page + 1}">下一页</a>` : ''}</nav>` : empty('这个账号还没有文章记录', '通过会话生成的文章会在这里显示状态和正文。')}</section>`
  return shell('数据', 'analytics', `<div class="simple-page analytics-page">${heading}${profile}${platformView}${local}</div>`, { accounts, state: input.revision }, account.id, accounts)
}

function workLink(value: string | null): string {
  const url = value ? URL.parse(value) : null
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port
    || !['www.xiaohongshu.com', 'xiaohongshu.com', 'creator.xiaohongshu.com', 'xhslink.com'].includes(url.hostname)) return ''
  return `<a class="button button-secondary" href="${escapeHtml(url.href)}" target="_blank" rel="noreferrer">查看作品</a>`
}

export function renderWorks({ accounts, account, content, platform, revision }: ContentPage): string {
  const heading = `<header class="simple-heading"><div><h1>账号作品</h1><p>查看当前账号已发布的笔记。</p></div>
    ${account?.enabled ? `<button class="button button-secondary" type="button" data-verify-account="${account.id}" data-sync-analytics>同步作品和数据</button>` : ''}</header>`
  if (!account || !content) {
    const body = `<div class="simple-page">${heading}${empty('还没有接入账号', '添加账号后可查看对应的作品。')}</div>`
    return shell('作品', 'works', body, { accounts }, undefined, accounts)
  }

  const metrics = [{ key: 'views', label: '阅读' }, { key: 'likes', label: '点赞' }, { key: 'collections', label: '收藏' }, { key: 'comments', label: '评论' }] as const
  const platformWorks = `<section class="surface panel">
    <div class="section-heading"><div><h2>平台作品</h2><p>${platform ? `同步或导入于 ${formatDate(platform.importedAt)}` : '同步后查看平台可见作品，也可从数据页导入。'}</p></div>
    <a class="button button-ghost" href="${tabHref('analytics', account.id)}">查看数据</a></div>
    ${platform?.articles.length ? `<ul class="work-list">${platform.articles.map(item => `<li class="work-record">
      <div><strong>${escapeHtml(item.title)}</strong><p class="caption">${metrics.map(({ key, label }) => `${label} ${item[key]?.toLocaleString('zh-CN') ?? '—'}`).join(' · ')}</p></div>
      ${workLink(item.url)}</li>`).join('')}</ul>` : empty('暂无平台作品', '同步或导入的数据会显示在这里。')}
  </section>`
  const localWorks = `<section class="surface panel">
    <div class="section-heading"><div><h2>通过运营台发布</h2><p>${content.total} 篇已发布笔记</p></div></div>
    ${content.items.length ? `<div class="work-list">${content.items.map(item => `<details class="analytics-article">
      <summary><span>${escapeHtml(item.title || '未命名作品')}</span><small>${formatDate(item.publishedAt)}</small></summary>
      <p class="analytics-body">${escapeHtml(item.body)}</p>
      ${item.topics.length ? `<p>${item.topics.map(topic => '#' + escapeHtml(topic)).join(' ')}</p>` : ''}
      ${workLink(item.resultUrl)}</details>`).join('')}</div>` : empty('暂无运营台发布记录', '从发布页提交并确认结果后，会在这里看到记录。')}
    ${content.pages > 1 ? `<nav class="analytics-pagination" aria-label="作品分页">
      ${content.page > 1 ? `<a class="button button-secondary" href="${tabHref('works', account.id)}&amp;page=${content.page - 1}">上一页</a>` : ''}
      <span>第 ${content.page} / ${content.pages} 页</span>
      ${content.page < content.pages ? `<a class="button button-secondary" href="${tabHref('works', account.id)}&amp;page=${content.page + 1}">下一页</a>` : ''}
    </nav>` : ''}
  </section>`
  const body = `<div class="simple-page analytics-page works-page">${heading}${platformWorks}${localWorks}</div>`
  return shell('作品', 'works', body, { accounts, state: revision }, account.id, accounts)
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
    ${account ? `<dialog id="account-settings-dialog" class="account-dialog" aria-label="账号设置"><header><h2>账号设置</h2><button type="button" class="icon-button" data-close-account-settings aria-label="关闭账号设置">${icon('x')}</button></header>${accountCard(account)}</dialog>` : ''}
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
    const body = `<div class="simple-page"><header class="simple-heading"><h1>帖子草稿</h1></header>
      ${empty('请先接入并启用账号', '请使用顶部“添加账号”，然后选择发帖账号。')}</div>`
    return shell('发帖', 'publishing', body, { accounts }, undefined, accounts)
  }

  const draft = data.drafts.find(item => item.id === input.draftId) ?? (input.draftId ? undefined : data.drafts[0])
  const locked = Boolean(draft?.jobId)
  const published = draft?.status === 'succeeded'
  const current: Partial<PostDraft> = draft ?? { mediaKind: 'image', assetIds: [], topics: [] }
  const video = current.mediaKind === 'video'
  const selectedAssets = (current.assetIds ?? []).flatMap(id => data.assets.filter(asset => asset.id === id))
  const mediaHint = video ? '1 个 MP4，最大 200 MB。' : '最多 9 张 JPG、PNG 或 WebP，每张最大 15 MB。'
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
  const missing = [!current.title?.trim() && '标题', !current.body?.trim() && '描述', !selectedAssets.length && (video ? '视频' : '图片')].filter(Boolean)
  const description = locked ? `${statusLabel(draft?.status ?? '')} · 另存后可继续编辑` : draft ? '已保存到本地' : '准备内容，确认后交给 AI 发布'

  const media = `<section class="studio-media" aria-labelledby="publish-media-heading">
    <div class="publish-section-heading">
      <h2 id="publish-media-heading">帖子素材</h2>
      <span class="caption" data-media-count>已选 ${selectedAssets.length} / ${video ? 1 : 9}</span>
    </div>
    <p class="publish-media-hint" data-media-hint>${mediaHint}</p>
    <div class="studio-toolbar">
      <button type="button" class="button button-secondary" data-upload-trigger ${locked ? 'disabled' : ''}>${video ? '上传视频' : '上传图片'}</button>
      <input type="file" data-studio-upload aria-label="上传素材" hidden
        accept="${video ? 'video/mp4' : 'image/png,image/jpeg,image/webp'}"${video ? '' : ' multiple'} ${locked ? 'disabled' : ''}>
    </div>
    <div class="media-picker">
      ${data.assets.map(asset => {
        const kind = asset.mimeType === 'video/mp4' ? 'video' : 'image'
        return `<label class="media-choice" data-draft-asset-kind="${kind}" ${kind !== current.mediaKind ? 'hidden' : ''}>
          <input type="checkbox" name="assetIds" value="${escapeHtml(asset.id)}" aria-label="${escapeHtml(asset.filename)}"
            ${current.assetIds?.includes(asset.id) ? 'checked' : ''} ${locked ? 'disabled' : ''}>
          ${mediaPreview(asset)}<span title="${escapeHtml(asset.filename)}">${escapeHtml(asset.filename)}</span>
        </label>`
      }).join('')}
      <p class="muted-copy" data-media-empty ${data.assets.some(asset => (asset.mimeType === 'video/mp4') === video) ? 'hidden' : ''}>${video ? '暂无视频素材' : '暂无图片素材'}</p>
    </div>
    ${locked ? '' : `<details class="publish-disclosure">
      <summary>生成素材</summary>
      <div class="publish-disclosure-body studio-toolbar">
        <span data-generate-kind="image" ${video ? 'hidden' : ''}>${studioButton('image', '图片工作台生成')}</span>
        <span data-generate-kind="video" ${video ? '' : 'hidden'}>${studioButton('video', '视频工作台生成')}</span>
      </div>
    </details>
    <details class="publish-disclosure" data-workspace-import hidden>
      <summary>从工作区导入素材</summary>
      <div class="publish-disclosure-body publish-import">
        <label class="field">素材路径<input name="sourcePath" placeholder="当前工作区内的文件路径"></label>
        <button type="button" class="button button-secondary" data-import-media disabled>导入素材</button>
      </div>
    </details>`}
  </section>`

  const body = `<div class="simple-page studio-page publishing-page">
    <div class="publishing-grid">
      <form id="post-draft-form" class="surface panel studio-form publish-form">
        <header class="publish-header">
          <div><h2>帖子草稿</h2><p class="caption" data-draft-state aria-live="polite">${description}</p></div>
          <a data-new-draft class="button button-ghost" href="${draftHref('new')}">＋ 新建草稿</a>
        </header>
        <fieldset ${locked ? 'disabled' : ''}>
          <div class="setting-grid">
            <label class="field">草稿名称<input name="name" maxlength="80" value="${escapeHtml(current.name)}" placeholder="用于区分本地草稿"></label>
            <label class="field">帖子类型<select name="mediaKind">
              <option value="image" ${video ? '' : 'selected'}>图文</option><option value="video" ${video ? 'selected' : ''}>视频</option>
            </select></label>
          </div>
          <label class="field">标题<input name="title" maxlength="100" value="${escapeHtml(current.title)}" placeholder="一句话说清这篇帖子的亮点"></label>
          <label class="field">描述<textarea name="body" rows="6" maxlength="10000" placeholder="输入正文，也可以让 AI 起草">${escapeHtml(current.body)}</textarea></label>
          <label class="field">话题（每行一个）<textarea name="topics" rows="2">${escapeHtml(lines(current.topics ?? []))}</textarea></label>
        </fieldset>
        ${media}
        ${locked ? '' : `<details class="publish-disclosure" data-draft-assist>
          <summary>AI 创作要求</summary>
          <div class="publish-disclosure-body"><label class="field">创作要求<textarea name="brief" rows="3" maxlength="4000"
            placeholder="写什么、给谁看、用什么语气">${escapeHtml(current.brief)}</textarea></label></div>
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
              ${studioButton('publish', published ? '已发布' : locked ? '查看 / 继续执行' : '发布帖子', true, published || !locked && missing.length > 0)}
            </div>
          </div>
        </footer>
      </form>
      <aside class="publish-side">
        <section class="surface panel post-preview" aria-labelledby="publish-preview-heading">
          <h2 id="publish-preview-heading">内容预览</h2>
          <div data-preview-media class="preview-media">${selectedAssets.map(asset => mediaPreview(asset, true)).join('') || '<span>选择素材后在这里预览</span>'}</div>
          <div class="publish-preview-content">
            <div class="preview-author">${accountAvatar(account)}<strong>${escapeHtml(account.displayName)}</strong></div>
            <h3 data-preview-title>${escapeHtml(current.title || '未填写标题')}</h3>
            <p data-preview-body>${escapeHtml(current.body || '描述将在这里显示')}</p>
            <p class="preview-topics" data-preview-topics>${escapeHtml((current.topics ?? []).map(t => '#' + t.replace(/^#/, '')).join(' '))}</p>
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

export function renderSearch(input: StudioPage & { searchId?: string | undefined }): string {
  const { accounts, account, data } = input
  const heading = `<header class="simple-heading"><div><h1>搜索帖子</h1><p>筛选相关帖子，查看原帖或起草评论。</p></div></header>`
  if (!account || !data) return shell('搜索', 'search', `<div class="simple-page">${heading}${empty('请先接入并启用账号', '接入后可搜索帖子并起草评论。')}</div>`, { accounts }, account?.id, accounts)
  const search = data.searches.find(item => item.id === input.searchId) ?? data.searches[0]
  const metric = (n: number | null) => n === null ? '—' : n.toLocaleString('zh-CN')
  const interrupted = search && ['waiting_login', 'failed'].includes(search.status)
  // Older installed versions recorded login challenges as generic failures.
  const waitingLogin = search?.status === 'waiting_login' || (search?.status === 'failed' && /登录|扫码/.test(search.error))
  const recovery = interrupted ? `<div class="studio-toolbar result-actions" role="status"><p>${waitingLogin ? '如果网页提示登录，请点「在网页搜索」打开所选账号的浏览器。完成扫码后，继续本次搜索。' : '上次搜索未完成，可以按原关键词和排序重试。'}继续只读取帖子，不发送评论。</p>${studioButton('resume-search', waitingLogin ? '扫码完成，继续搜索' : '重试搜索', true)}</div>` : ''
  const config = `<form id="post-search-form" class="surface panel studio-form"><div class="search-query-row"><label class="field">搜索关键词<input name="query" value="${escapeHtml(search?.query)}" maxlength="100" placeholder="例如：桌面收纳、户外露营" required></label><label class="field">平台排序<select name="sort">${Object.entries(searchSorts).map(([value, label]) => `<option value="${value}" ${search?.sort === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="field">最多评论<input name="limit" type="number" min="1" max="20" value="${search?.limit ?? 5}" required></label></div><div class="setting-grid"><label class="field">排除词<input name="exclude" value="${escapeHtml(search?.exclude)}" maxlength="500" placeholder="例如：广告、抽奖（逗号分隔）"></label><label class="field">评论要求<textarea name="instruction" rows="2" maxlength="3000" placeholder="例如：以交流经验为主，简短自然，结尾可提一个相关问题">${escapeHtml(search?.instruction)}</textarea></label></div><footer class="studio-footer"><p class="muted-copy">通过当前账号搜索，已评论的帖子会跳过。发送前需要确认。</p><div class="studio-toolbar"><button class="button button-primary" type="submit">搜索帖子</button>${studioButton('auto-comment', 'AI 自动找帖并评论')}</div></footer></form>`
  const results = `<section class="surface panel search-results"><div class="section-heading"><div><h2>相关帖子 <span class="result-count">${search?.results.length ?? 0}</span></h2><p>${search ? search.status === 'pending' ? '正在使用所选账号搜索帖子。' : interrupted ? escapeHtml(search.error) : `搜索“${escapeHtml(search.query)}” · ${searchSorts[search.sort]} · ${formatDate(search.updatedAt)}` : '搜索后，候选帖子会显示在这里。'}</p></div><label class="result-sort">列表排序<select data-result-sort aria-label="候选列表排序"><option value="general">原始顺序</option><option value="newest">最新</option><option value="likes">点赞数</option><option value="comments">评论数</option><option value="collections">收藏数</option></select></label></div>${recovery}${data.searches.length ? `<label class="search-history">最近搜索<select id="search-picker">${data.searches.map(item => `<option value="${item.id}" ${item.id === search?.id ? 'selected' : ''}>${escapeHtml(item.query)} · ${formatDate(item.updatedAt)}</option>`).join('')}</select></label>` : ''}<div class="studio-toolbar result-actions">${studioButton('select', 'AI 筛选并写评论', false, !search?.results.length)}${studioButton('polish', 'AI 润色已选评论', false, !search?.results.length)}<button type="button" class="button button-ghost" data-select-posts ${!search?.results.length ? 'disabled' : ''}>选择前 ${search?.limit ?? 5} 篇</button><span data-selection-count role="status">已选 ${search?.results.filter(item => item.selected).length ?? 0} 篇</span></div><div class="candidate-list">${search?.results.map((item, index) => `<article class="candidate-card" data-post-id="${escapeHtml(item.id)}" data-order="${index}" data-likes="${item.likes ?? -1}" data-comments="${item.comments ?? -1}" data-collections="${item.collections ?? -1}" data-newest="${item.publishedAt ? Date.parse(item.publishedAt) : -1}"><div class="candidate-heading"><input type="checkbox" aria-label="选择 ${escapeHtml(item.title)}" data-post-selected ${item.selected ? 'checked' : ''} ${item.jobId ? 'disabled' : ''}><div><a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer" data-account-login ${account.browserProfileId ? `data-browser-profile-id="${escapeHtml(account.browserProfileId)}"` : ''}><h3>${escapeHtml(item.title)} ${icon('external-link')}</h3></a><small>${escapeHtml(item.author || '作者未知')} · ${item.publishedAt ? formatDate(item.publishedAt) : '发布时间未知'}</small></div>${item.jobId ? status(item.status) : ''}</div><p class="candidate-excerpt">${escapeHtml(item.excerpt)}</p><div class="candidate-metrics"><span>♡ ${metric(item.likes)}</span><span>评论 ${metric(item.comments)}</span><span>收藏 ${metric(item.collections)}</span></div>${item.reason ? `<p class="candidate-reason">${escapeHtml(item.reason)}</p>` : ''}<label class="field">这篇帖子的评论<textarea data-post-comment rows="2" maxlength="1000" placeholder="输入评论，或让 AI 根据原帖起草…" ${item.jobId ? 'disabled' : ''}>${escapeHtml(item.comment)}</textarea></label></article>`).join('') || empty(waitingLogin ? '等待登录后继续搜索' : interrupted ? '搜索尚未完成' : search?.status === 'ready' ? '没有找到相关帖子' : '等待搜索结果', interrupted ? '完成上方操作后，帖子会回到这个列表。' : search?.status === 'ready' ? '换一个关键词，或调整排序再试一次。' : '搜索完成后会在工作台显示结果。')}</div><footer class="studio-footer"><span data-studio-feedback role="status">评论可逐条编辑，发送后保留执行状态。</span><div class="studio-toolbar"><button class="button button-secondary" type="button" data-save-comments ${!search?.results.length ? 'disabled' : ''}>保存评论</button>${studioButton('comment', '发送选中评论', true, !search?.results.length)}</div></footer></section>`
  return shell('搜索', 'search', `<div class="simple-page studio-page">${heading}${config}${results}</div>`, { accounts, accountId: account.id, search: search ?? null, state: input.revision }, account.id, accounts)
}

export function renderComments(input: {
  accounts: AccountBinding[]; account: AccountBinding | undefined; interactions: Interaction[]; reviews: ReviewItem[]; revision: string
  inbox: InboxComment[]; inboxSync: { at: string; count: number } | null
}): string {
  const { accounts, account, revision, inbox, inboxSync } = input
  const heading = `<header class="simple-heading"><div><h1>评论管理</h1><p>同步作品收到的评论，查看运营台的回复和互动记录。</p></div>
    ${account?.enabled ? `<a class="button button-secondary" href="${tabHref('search', account.id)}">找帖写评论</a>` : ''}</header>`
  const inboxEntries = inbox.map(item => {
    const reply = item.reply
    const canReply = account?.enabled && (!reply || ['queued', 'dispatched'].includes(reply.status))
    return `<article class="review-card"><header><strong>${escapeHtml(item.remoteAuthor)}</strong>${reply ? status(reply.status) : ''}</header>
      <blockquote>${escapeHtml(item.body)}</blockquote>${workLink(item.resultUrl)}
      ${reply?.error ? `<p class="candidate-reason">${escapeHtml(reply.error)}</p>` : ''}
      ${canReply ? `<form data-inbox-reply="${escapeHtml(item.id)}"><label class="field">回复内容<textarea name="body" rows="2" maxlength="1000" required ${reply ? 'readonly' : ''}>${escapeHtml(reply?.body)}</textarea></label>
        <footer><button class="button button-secondary" type="submit">${reply ? '继续确认回复' : '回复评论'}</button></footer></form>` : ''}</article>`
  }).join('')
  const received = account ? `<section class="surface panel"><div class="section-heading"><div><h2>收到的评论</h2>
    <p>${inboxSync ? `上次同步 ${formatDate(inboxSync.at)}，读取 ${inboxSync.count} 条` : '同步后查看所选账号作品的评论'}</p></div>
    ${account.enabled ? '<button class="button button-primary" type="button" data-sync-inbox-comments>同步收到的评论</button>' : ''}</div>
    <p data-inbox-feedback role="status" class="caption" hidden></p><div class="review-list">${inboxEntries || empty(inboxSync ? '暂无收到的评论' : '等待同步评论', inboxSync ? '当前没有可显示的评论。' : '点击同步后，读取到的评论会出现在这里。')}</div></section>` : ''
  const comments = account ? interactionHistory(input) : empty('还没有接入账号', '添加账号后可查看对应的评论记录。')
  return shell('评论', 'comments', `<div class="simple-page comments-page">${heading}${received}${comments}</div>`, { accounts, accountId: account?.id, state: revision }, account?.id, accounts)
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
