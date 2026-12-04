/**
 * Shared chrome and account-work search for the three ported social workbenches.
 * This function is serialized into the authenticated iframe, so it has no module dependencies.
 */
export function installSocialWorkbench() {
  document.documentElement.setAttribute('data-social-workbench', '')
  type Work = { title: string; detail?: string; open?: () => void; comments?: () => void }
  type SearchOptions = { account: string; works: Work[]; syncing?: boolean; sync?: () => void; syncHint?: string }
  const searchMounts = new WeakMap<HTMLElement, (options: SearchOptions) => void>()
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }
  function button(label: string, click: () => void, primary = false) {
    const node = element('button', 'social-button' + (primary ? ' social-button-primary' : ''), label)
    node.type = 'button'
    node.addEventListener('click', click)
    return node
  }
  function mountSearch(mount: HTMLElement, initial: SearchOptions) {
    const update = searchMounts.get(mount)
    if (update) { update(initial); return }
    let state = initial
    const panel = element('section', 'panel social-search')
    const header = element('header', 'section-head')
    const title = element('h2', '', '搜索账号作品')
    const subtitle = element('p', 'caption', '按标题筛选当前账号已同步的作品')
    const titleBlock = element('div')
    titleBlock.append(title, subtitle)
    const sync = button('同步作品', () => state.sync?.())
    header.append(titleBlock, sync)
    const form = element('form', 'social-search-form')
    const label = element('label', 'social-search-label', '关键词')
    const input = element('input')
    input.type = 'search'
    input.maxLength = 100
    input.placeholder = '输入作品标题关键词'
    input.autocomplete = 'off'
    label.append(input)
    const trigger = button('搜索作品', () => {}, true)
    trigger.type = 'submit'
    form.append(label, trigger)
    const count = element('p', 'caption')
    count.setAttribute('role', 'status')
    const results = element('div', 'social-search-results')
    panel.append(header, form, count, results)
    mount.replaceChildren(panel)

    function render() {
      const query = input.value.normalize('NFKC').trim().toLocaleLowerCase()
      const matched = state.works.filter(work => work.title.normalize('NFKC').toLocaleLowerCase().includes(query))
      input.disabled = trigger.disabled = !state.account || !state.works.length
      sync.disabled = !state.sync || Boolean(state.syncing)
      sync.textContent = state.syncing ? '同步中…' : '同步作品'
      count.textContent = state.works.length ? '找到 ' + matched.length + ' 条作品' : ''
      const rows = matched.map(work => {
        const row = element('article', 'record social-work-row')
        const description = element('div')
        description.append(element('strong', '', work.title))
        if (work.detail) description.append(element('p', 'caption', work.detail))
        const actions = element('div', 'actions')
        if (work.open) actions.append(button('打开作品', work.open))
        if (work.comments) actions.append(button('查看评论', work.comments))
        row.append(description, actions)
        return row
      })
      if (!rows.length) rows.push(element('div', 'empty',
        !state.account ? '选择账号后可搜索作品' :
          !state.works.length ? (state.sync ? '同步作品后即可搜索' : state.syncHint ?? '同步作品后即可搜索') : '没有匹配的作品，试试其他关键词'))
      results.replaceChildren(...rows)
    }
    form.addEventListener('submit', event => { event.preventDefault(); render() })
    input.addEventListener('input', () => { if (!input.value) render() })
    searchMounts.set(mount, next => {
      if (state.account !== next.account) input.value = ''
      state = next
      render()
    })
    render()
  }
  const tabs = [
    ['publish', '发布'], ['works', '作品数据'], ['tasks', '任务'],
  ] as const
  Reflect.set(window, 'ipolloSocialWorkbench', { tabs, mountSearch })
}

export const socialWorkbenchStyle = String.raw`
[data-social-workbench] {
  --social-gutter: clamp(16px, 3vw, 32px);
  --social-gap: 16px;
  --social-surface: var(--card);
  --social-subtle: var(--muted);
  --social-focus: var(--foreground);
}
[data-social-workbench] .app-shell { padding: var(--social-gutter); max-width: 1200px; }
[data-social-workbench] .app-shell > .topbar {
  margin-block-end: 14px; padding: 0; gap: 12px; align-items: center;
}
[data-social-workbench] .topbar h1 { font-size: 18px; line-height: 26px; font-weight: 500; }
[data-social-workbench] h2, [data-social-workbench] h3, [data-social-workbench] strong { font-weight: 500; }
[data-social-workbench] .account-tools { min-width: 0; flex-wrap: wrap; gap: 8px; }
[data-social-workbench] .account-tools [data-slot="select-trigger"],
[data-social-workbench] .account-tools > select { flex: 1; min-width: 142px; min-height: 32px; }
[data-social-workbench] .account-tools button { min-height: 32px; }
[data-social-workbench] .account-tools > .shared-control { flex: 1 1 142px; max-width: 220px; }
[data-social-workbench] .navigation,
[data-social-workbench] #workbench-tabs > nav {
  display: flex; width: 100%; min-width: 0; margin: 0 0 20px; flex-wrap: wrap; gap: 4px;
  padding-block: 6px; border-block-end: 1px solid var(--border);
}
[data-social-workbench] .navigation [role="tab"],
[data-social-workbench] #workbench-tabs > nav a {
  color: var(--muted-foreground); min-height: 34px; padding: 6px 13px;
  border: 1px solid transparent; border-radius: 8px; background: transparent; white-space: nowrap;
}
[data-social-workbench] .navigation [role="tab"]:hover,
[data-social-workbench] #workbench-tabs > nav a:hover { background: var(--social-subtle); color: var(--foreground); }
[data-social-workbench] .navigation [role="tab"][aria-selected="true"],
[data-social-workbench] #workbench-tabs > nav a[aria-current="page"] {
  color: var(--foreground); background: var(--social-subtle); border-color: var(--border); font-weight: 500;
}
[data-social-workbench] .panel, [data-social-workbench] .surface {
  min-width: 0; padding: var(--social-gap); background: var(--social-surface);
  border: 1px solid var(--border); border-radius: 12px;
}
[data-social-workbench] :is(.section-head,.section-heading,.simple-heading,.publish-header) {
  gap: 8px 12px; min-width: 0; align-items: center;
}
[data-social-workbench] :is(.section-head,.section-heading,.simple-heading,.publish-header) :is(h1,h2) {
  font-size: 14px; line-height: 20px; margin: 0;
}
[data-social-workbench] :is(.section-head,.section-heading,.simple-heading,.publish-header) p {
  color: var(--muted-foreground); margin-block: 2px 0; font-size: 12px; line-height: 18px;
}
[data-social-workbench] :is(.workspace,.publishing-grid) {
  grid-template-columns: minmax(0, 1.45fr) minmax(224px, 1fr); gap: var(--social-gap);
}
[data-social-workbench] :is(.studio-form,.stack,.social-stack) { gap: var(--social-gap); }
[data-social-workbench] :is(.studio-form fieldset,.studio-form label,[data-slot="field"]) { gap: 6px; }
[data-social-workbench] :is(.preview,.preview-media) {
  min-height: 148px; border-radius: 8px; background: var(--social-subtle);
}
[data-social-workbench] :is(.preview,.preview-media) :is(video,img) { max-width: 100%; max-height: 260px; }
[data-social-workbench] :is(.metrics,.analytics-metrics) {
  grid-template-columns: repeat(auto-fit, minmax(min(132px, 100%), 1fr)); gap: 8px;
}
[data-social-workbench] :is(.metric,.analytics-metric) { border-radius: 8px; padding: 12px; box-shadow: none; }
[data-social-workbench] :is(.metric,.analytics-metric) strong { line-height: 26px; font-size: 20px; }
[data-social-workbench] :is(.empty,.empty-state) { padding: 28px 16px; }
[data-social-workbench] :is(.notice,.feedback,.workbench-entry-notice) { overflow-wrap: anywhere; }
[data-social-workbench] :is(.social-stack,.social-search) { display: grid; gap: var(--social-gap); }
[data-social-workbench] .social-overview { display: grid; gap: var(--social-gap); min-width: 0; }
[data-social-workbench] .social-overview-head {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; margin: 0;
}
[data-social-workbench] .social-overview-head > .actions { display: flex; flex-wrap: wrap; gap: 8px; }
[data-social-workbench] .social-overview-panel { display: grid; gap: 12px; min-width: 0; }
[data-social-workbench] .social-overview-panel > .metrics { margin: 0; }
[data-social-workbench] .social-overview-table { overflow-x: auto; margin: 0; min-width: 0; }
[data-social-workbench] .social-overview-table table { width: 100%; }
[data-social-workbench] .social-overview-table th { white-space: nowrap; }
[data-social-workbench] .social-overview-table td { vertical-align: top; }
[data-social-workbench] .social-overview-table td:not(:first-child) { font-variant-numeric: tabular-nums; }
[data-social-workbench] .social-work-title { min-width: 140px; overflow-wrap: anywhere; }
[data-social-workbench] .social-work-title .caption { margin-block: 2px 4px; }
[data-social-workbench] .social-work-controls { min-width: 156px; }
[data-social-workbench] .social-search .section-head { display: flex; justify-content: space-between; flex-wrap: wrap; margin: 0; }
[data-social-workbench] .social-search-form {
  display: flex; gap: 8px; align-items: end; flex-wrap: wrap; max-width: 560px;
}
[data-social-workbench] .social-search-label { display: grid; flex: 1 1 190px; gap: 6px; }
[data-social-workbench] .social-search input { min-width: 0; width: 100%; min-height: 34px; }
[data-social-workbench] .social-button { min-height: 34px; }
[data-social-workbench] .social-button-primary { background: var(--primary); color: var(--primary-foreground); }
[data-social-workbench] .social-work-row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap;
  padding-block: 12px; border-block-end: 1px solid var(--border); overflow-wrap: anywhere;
}
[data-social-workbench] .social-work-row:first-child { padding-block-start: 0; }
[data-social-workbench] .social-work-row:last-child { padding-block-end: 0; border-block-end: 0; }
[data-social-workbench] .social-work-row .actions { margin: 0; }
[data-social-workbench] .social-work-row .actions:empty { display: none; }
[data-social-workbench] .social-search .caption:empty { display: none; }
[data-social-workbench] .social-extra > summary {
  cursor: pointer; width: fit-content; color: var(--foreground); font-weight: 500;
}
[data-social-workbench] .social-extra[open] > summary { margin-block-end: 12px; }
[data-social-workbench] .social-filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-block-end: 12px; }
[data-social-workbench] .social-filters select { max-width: 100%; }
[data-social-workbench] :is(a,button,input,textarea,select,summary):focus-visible {
  outline: 2px solid var(--social-focus); outline-offset: 2px;
}
@media (max-width: 730px) {
  [data-social-workbench] :is(.workspace,.publishing-grid) { grid-template-columns: 1fr; }
}
@media (max-width: 430px) {
  [data-social-workbench] .app-shell { padding: 12px; }
  [data-social-workbench] :is(.panel,.surface) { padding: 12px; }
  [data-social-workbench] .navigation [role="tab"] { padding-inline: 10px; }
}
`
