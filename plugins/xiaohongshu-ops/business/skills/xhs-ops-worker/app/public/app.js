(async () => {
  const workbenchEntryHint = '当前是浏览器页面，尚未连接对话。请打开 iPolloWork 对话，点击右侧「＋」→「小红书运营台」使用 AI、同步和发布功能；无需手动验证账号。'
  const entryNotice = document.querySelector('[data-workbench-entry-notice]')
  if (window === parent && entryNotice) { entryNotice.textContent = workbenchEntryHint; entryNotice.hidden = false }
  let hostPromise
  let verificationPending = false
  let loginPending = false
  let studioBusy = false
  let studioDirty = false
  let previousState
  const hostRequests = new Map()
  let hostRequestId = 0
  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.jsonrpc !== '2.0') return
    if (event.data.method === 'ui/notifications/host-context-changed') { applyTheme(event.data.params); return }
    if (event.data.method) return
    const pending = hostRequests.get(event.data.id)
    if (!pending) return
    hostRequests.delete(event.data.id)
    clearTimeout(pending.timer)
    event.data.error ? pending.reject(new Error(event.data.error.message)) : pending.resolve(event.data.result)
  })
  function hostRequest(method, params, timeout = method === 'ui/account-login' ? 310000 : 15000) {
    if (window === parent) return Promise.reject(new Error(workbenchEntryHint))
    return new Promise((resolve, reject) => {
      const id = ++hostRequestId
      const timer = setTimeout(() => { hostRequests.delete(id); reject(new Error('当前会话未响应，请重新打开运营台')) }, timeout)
      hostRequests.set(id, { resolve, reject, timer })
      parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*')
    })
  }
  function getHost() {
    hostPromise ??= hostRequest('ui/initialize', { protocolVersion: '2025-11-21', appInfo: { name: '小红书运营台', version: '0.4.21' }, appCapabilities: {} }).then(host => {
      applyTheme(host.hostContext)
      parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*')
      return host
    }).catch(error => { hostPromise = undefined; throw error })
    return hostPromise
  }
  const hasDesktopLogin = host => host.hostCapabilities?.experimental?.['ai.ipollo/desktop-account-login'] === true
  const hasAccountBrowser = host => host.hostCapabilities?.experimental?.['ai.ipollo/xhs-account-browser'] === true
  const hasDirectSync = host => host.hostCapabilities?.experimental?.['ai.ipollo/xhs-direct-sync'] === true
  const nativeSync = params => hostRequest('ui/native-sync', params, 270000)
  const communityRecovery = message => /(?:社区|网页)账号与所选账号不一致/.test(message)
    ? `${message}。请在账号管理点击「打开小红书社区」，点「我」核对小红书号并切换账号，然后返回重试。` : message
  async function openAccountBrowser(accountId, browseUrl) {
    const { browserProfileId } = await request(`/api/accounts/${accountId}/browser-profile`, { method: 'POST' })
    const { status } = await hostRequest('ui/account-login', { browserProfileId, browseUrl })
    if (status !== 'opened') throw new Error('账号浏览器暂不可用，请关闭已打开的运营账号窗口再试')
  }
  document.querySelectorAll('[data-open-community-account]').forEach(button => button.addEventListener('click', async () => {
    if (loginPending) return
    loginPending = true
    const restore = busy(button, '正在打开社区…')
    try {
      if (!hasAccountBrowser(await getHost())) throw new Error('当前主软件尚未提供绑定账号的社区浏览器')
      await openAccountBrowser(button.dataset.openCommunityAccount, 'https://www.xiaohongshu.com/explore')
    } catch (error) { toast(error.message, true) }
    finally { loginPending = false; restore() }
  }))
  async function signInProfile(browserProfileId) {
    const { status } = await hostRequest('ui/account-login', { browserProfileId })
    if (status === 'connected' || status === 'closed') return status
    throw new Error({
      duplicate: '这个小红书账号已添加，请在账号列表中选择它',
      mismatch: '登录的小红书号与已添加的账号不同，请切换回原账号',
      expired: '暂未识别到登录，请重新扫码并停留在创作服务平台首页',
    }[status] || '登录窗口暂不可用，请关闭其他登录窗口后重试')
  }
  async function signInAccount(id, host) {
    if (!hasDesktopLogin(host)) throw new Error('请在支持账号登录的 iPolloWork 桌面版中打开运营台')
    const { browserProfileId } = await request(`/api/accounts/${id}/browser-profile`, { method: 'POST' })
    return signInProfile(browserProfileId)
  }
  document.querySelectorAll('[data-account-login]').forEach(link => link.addEventListener('click', async event => {
    event.preventDefault()
    if (loginPending) return
    loginPending = true
    try {
      const host = await getHost()
      const accountId = link.dataset.loginAccountId
      if (accountId && window.ipolloPortedHost) {
        if (await signInAccount(accountId, host) === 'connected') window.location.reload()
        else toast('登录窗口已关闭，可以重新扫码')
        return
      }
      const browserProfileId = window.ipolloPortedHost ? null : link.dataset.browserProfileId
      const result = await hostRequest('ui/open-link', { url: link.href, ...(browserProfileId ? { browserProfileId } : {}) })
      if (result?.isError) throw new Error('无法打开软件内登录页，请重新打开运营台')
    } catch (error) { toast(error.message, true) }
    finally { loginPending = false }
  }))
  const toastRegion = document.querySelector('#toast-region')
  const pageData = (() => {
    const node = document.querySelector('#page-data')
    if (!node) return {}
    try { return JSON.parse(node.textContent || '{}') } catch { return {} }

})()
  previousState = pageData.state

  function toast(message, error = false) {
    if (ui) { ui.toast[error ? 'error' : 'success'](message); return }
    if (!toastRegion) return
    const item = document.createElement('div')
    item.className = `toast${error ? ' is-error' : ''}`
    item.textContent = message
    const dialog = document.querySelector('dialog[open]')
    if (dialog) dialog.append(item)
    else toastRegion.append(item)
    window.setTimeout(() => item.remove(), 4200)
  }

  async function request(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: options.body instanceof FormData ? options.headers : { 'Content-Type': 'application/json', ...(options.headers || {}) },
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`)
    return data
  }

  function lines(value) {
    return String(value || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
  }

  function busy(button, label = '处理中') {
    if (!button) return () => {}
    const original = button.innerHTML
    button.disabled = true
    button.textContent = label
    return () => { button.disabled = false; button.innerHTML = original }
  }

  document.querySelectorAll('[data-account-avatar]').forEach(img => {
    const fallback = () => { img.hidden = true; img.nextElementSibling.hidden = false }
    img.addEventListener('error', fallback, { once: true })
    if (img.complete && !img.naturalWidth) fallback()
  })

  const deleteDialog = document.querySelector('#account-delete-dialog')
  let deletingAccountId = null
  document.querySelectorAll('[data-delete-account]').forEach(button => button.addEventListener('click', () => {
    deletingAccountId = button.dataset.deleteAccount
    deleteDialog.querySelector('[data-delete-account-name]').textContent = button.dataset.accountName
    deleteDialog.querySelector('[data-delete-account-error]').textContent = ''
    deleteDialog.showModal()
  }))
  deleteDialog?.addEventListener('close', () => { deletingAccountId = null })
  document.querySelector('[data-confirm-delete-account]')?.addEventListener('click', async event => {
    const id = deletingAccountId
    if (!id) return
    const restore = busy(event.currentTarget, '正在删除')
    try {
      await request('/api/accounts/' + id, { method: 'DELETE' })
      const url = new URL(location.href)
      url.searchParams.delete('account')
      url.searchParams.delete('draft')
      url.searchParams.delete('search')
      window.location.href = url.href
    } catch (error) {
      deleteDialog.querySelector('[data-delete-account-error]').textContent = error.message
      restore()
    }
  })

  const settingsDialog = document.querySelector('#account-settings-dialog')
  document.querySelector('[data-account-settings]')?.addEventListener('click', () => settingsDialog.showModal())
  document.querySelector('[data-close-account-settings]')?.addEventListener('click', () => settingsDialog.close())
  const accountPanel = document.querySelector('#account-onboarding')
  function setAccountPanel(open) {
    if (!accountPanel) return
    if (open && !accountPanel.open) accountPanel.showModal()
    else if (!open && accountPanel.open) accountPanel.close()
    if (open) document.querySelector('#account-name')?.focus()
  }
  function accountLocation(id) {
    const url = new URL(location.href)
    url.searchParams.set('account', id)
    for (const key of ['connect', 'draft', 'search']) url.searchParams.delete(key)
    return url.href
  }
  document.querySelectorAll('[data-open-account-form]').forEach(button => button.addEventListener('click', async event => {
    event.preventDefault()
    if (settingsDialog?.open) settingsDialog.close()
    if (!window.ipolloPortedHost) { setAccountPanel(true); return }
    if (loginPending) return
    loginPending = true
    const restore = busy(button, '正在打开登录…')
    try {
      const host = await getHost()
      if (!hasDesktopLogin(host)) { setAccountPanel(true); return }
      const sessionId = host.hostContext?.['ai.ipollo/workspace']?.sessionId
      if (!sessionId) throw new Error('请重新打开运营台后扫码')
      const { browserProfileId } = await request('/api/accounts/scan', { method: 'POST', body: JSON.stringify({ sessionId }) })
      if (await signInProfile(browserProfileId) === 'closed') {
        toast('登录窗口已关闭，可以再次点击添加账号')
        return
      }
      const { accountId } = await request(`/api/accounts/scan/${encodeURIComponent(browserProfileId)}`)
      window.location.href = accountLocation(accountId)
    } catch (error) { toast(error.message, true) }
    finally { loginPending = false; restore() }
  }))
  document.querySelector('[data-close-account-form]')?.addEventListener('click', () => {
    setAccountPanel(false)
    document.querySelector('#account-form')?.reset()
  })


  const accountForm = document.querySelector('#account-form')
  accountForm?.addEventListener('submit', async (event) => {
    event.preventDefault()
    const button = accountForm.querySelector('button[type="submit"]')
    const restore = busy(button, '正在保存')
    const form = new FormData(accountForm)
    const displayName = String(form.get('displayName') || '').trim()
    try {
      const result = await request('/api/accounts', { method: 'POST', body: JSON.stringify({
        handle: displayName, displayName,
        expectedProfileId: form.get('expectedProfileId'), profileUrl: form.get('profileUrl'), workerThreadId: null,
        position: form.get('position'), audience: form.get('audience'), noteTone: form.get('noteTone'), commentTone: form.get('commentTone'),
        contentColumns: lines(form.get('contentColumns')), bannedTopics: lines(form.get('bannedTopics')), dailyLimit: Number(form.get('dailyLimit')),
      }) })
      setAccountPanel(false)
      const url = accountLocation(result.account.id)
      loginPending = true
      try {
        if (window.ipolloPortedHost) {
          const host = await getHost()
          if (hasDesktopLogin(host)) await signInAccount(result.account.id, host)
        }
      } catch (error) {
        toast(error.message, true)
        // Keep the saved account selectable with a single login action.
        window.history.replaceState(null, '', url)
        window.setTimeout(() => window.location.reload(), 2500)
        return
      } finally { loginPending = false }
      window.location.href = url
    } catch (error) { toast(error.message, true); restore() }
  })

  document.querySelectorAll('[data-toggle-account-details]').forEach((button) => button.addEventListener('click', () => {
    const form = button.closest('.account-card')?.querySelector('.account-edit-form')
    if (!form) return
    form.hidden = !form.hidden
    button.classList.toggle('is-open', !form.hidden)
  }))
  document.querySelectorAll('[data-account-edit]').forEach((formElement) => formElement.addEventListener('submit', async (event) => {
    event.preventDefault()
    const button = formElement.querySelector('button[type="submit"]')
    const restore = busy(button, '保存中')
    const form = new FormData(formElement)
    try {
      await request(`/api/accounts/${formElement.dataset.accountEdit}`, { method: 'PUT', body: JSON.stringify({
        displayName: form.get('displayName'), profileUrl: form.get('profileUrl'), workerThreadId: form.get('workerThreadId') || null,
        position: form.get('position'), audience: form.get('audience'), noteTone: form.get('noteTone'), commentTone: form.get('commentTone'),
        contentColumns: lines(form.get('contentColumns')), bannedTopics: lines(form.get('bannedTopics')), dailyLimit: Number(form.get('dailyLimit')),
      }) })
      toast('账号设置已保存')
      window.setTimeout(() => window.location.reload(), 350)
    } catch (error) { toast(error.message, true); restore() }
  }))
  document.querySelectorAll('[data-toggle-account]').forEach((button) => button.addEventListener('click', async () => {
    const restore = busy(button)
    try {
      await request(`/api/accounts/${button.dataset.toggleAccount}/enabled`, { method: 'POST', body: JSON.stringify({ enabled: button.dataset.enabled === 'true' }) })
      window.location.reload()
    } catch (error) { toast(error.message, true); restore() }
  }))
  async function verifyAccount(button) {
    if (verificationPending) return
    verificationPending = true
    mountAccountWorkSearch()
    const syncAnalytics = button.hasAttribute('data-sync-analytics')
    const review = syncAnalytics ? document.querySelector('[data-review-analytics]') : null
    const reviewWasDisabled = review?.disabled
    if (review) review.disabled = true
    const restore = busy(button, syncAnalytics ? '同步中…' : '正在发起验证')
    try {
      const host = await getHost()
      if (!syncAnalytics && window.ipolloPortedHost) {
        if (await signInAccount(button.dataset.verifyAccount, host) === 'connected') window.location.reload()
        return
      }
      if (syncAnalytics && window.ipolloPortedHost) {
        const accountId = Number(button.dataset.verifyAccount)
        if (!Number.isSafeInteger(accountId) || accountId < 1) throw new Error('未选择可用账号')
        previousState = (await request('/api/state')).state
        if (hasDirectSync(host)) {
          const result = await nativeSync({ action: 'analytics', accountId })
          if (result?.status === 'running') { toast('本账号正在同步数据'); return }
          if (result?.status !== 'succeeded')
            throw new Error(result?.message || '同步未取得可核对的结果，请查看任务记录')
          if (result.worksObserved === false) { toast('已同步账号指标，本次未读到可核对的作品数据'); return }
          if (!Number.isInteger(result.observedCount) || result.observedCount < 0)
            throw new Error('同步回执缺少作品读取数量，请查看任务记录')
          toast(`同步完成，本次读取 ${result.observedCount} 条作品`)
          if (['works', 'search'].includes(document.body.dataset.page)) location.reload()
          return
        }
        if (!host.hostCapabilities?.experimental?.['ai.ipollo/xhs-browser-automation'])
          throw new Error('当前主软件未提供小红书 AI 浏览器工具，仍可从本页导入 CSV。')
        const sent = await hostRequest('ui/message', { role: 'user', content: [{ type: 'text', text: '同步当前小红书账号的数据。' }],
          modelContext: { content: [], structuredContent: { extensionId: 'xiaohongshu-ops', action: 'sync-analytics', accountId } } })
        if (sent?.isError) throw new Error('当前会话未接收同步任务')
        toast('已交给 AI 同步数据，可在工作台查看进度')
        return
      }
      const sessionId = host.hostContext?.['ai.ipollo/workspace']?.sessionId
      if (!sessionId || !host.hostCapabilities?.message) throw new Error('请先打开一个可对话的会话，再从右侧打开运营台')
      const verification = await request(`/api/accounts/${button.dataset.verifyAccount}/verify`, { method: 'POST', body: JSON.stringify({ sessionId, syncAnalytics: button.hasAttribute('data-sync-analytics') }) })
      if (verification.prompt) {
        if (verification.browserTarget.browserProfileId && !host.hostCapabilities?.experimental?.['ai.ipollo/browser-profiles']) throw new Error('当前 DSH 版本尚不支持隔离网页账号同步')
        // Send while the workbench is active; opening the browser switches the host panel.
        const context = await hostRequest('ui/update-model-context', { content: [], structuredContent: { extensionId: 'xiaohongshu-ops', instructions: verification.prompt } })
        if (context?.isError) throw new Error('同步上下文未送达，请重试')
        const sent = await hostRequest('ui/message', { role: 'user', content: [{ type: 'text', text: button.hasAttribute('data-sync-analytics') ? '同步当前小红书账号的数据。' : '核对当前小红书账号的登录状态。' }] })
        if (sent?.isError) throw new Error('任务已准备好，但当前会话未接收；请在会话空闲后重新点击同步或验证')
        const opened = await hostRequest('ui/open-link', verification.browserTarget)
        if (opened?.isError) throw new Error('任务已发起，但无法打开所选账号的浏览器；请重新打开运营台后重试')
      }
      toast(button.hasAttribute('data-sync-analytics') ? '已打开所选账号，正在同步可见数据' : '已打开所选账号，正在核对登录状态')
      window.setTimeout(() => window.location.reload(), 450)
    } catch (error) { toast(error.message, true) }
    finally {
      verificationPending = false
      if (review) review.disabled = reviewWasDisabled
      restore()
      mountAccountWorkSearch()
    }
  }
  document.querySelectorAll('[data-verify-account]').forEach(button => button.addEventListener('click', () => void verifyAccount(button)))
  document.querySelector('[data-review-analytics]')?.addEventListener('click', event => {
    void runStudio(event.currentTarget, async () => {
      const result = await hostRequest('ui/message', { role: 'user',
        content: [{ type: 'text', text: '根据当前小红书账号已同步的指标复盘作品，指出数据缺口并给出改进建议。' }],
        modelContext: { content: [], structuredContent: { extensionId: 'xiaohongshu-ops', action: 'review',
          accountId: pageData.accountId, observations: (pageData.accountMetrics ?? []).slice(0, 100) } },
      })
      if (result?.isError) throw new Error('当前会话未接收复盘请求')
      toast('AI 已接收复盘请求，可在工作台查看进度')
    })
  })
  document.querySelector('[data-refresh-workbench]')?.addEventListener('click', () => runStudio(null, async () => {
    if (draftForm && studioDirty) await saveDraft()
    location.reload()
  }))

  const studioApi = (action, data = {}) => request(`/api/studio/${action}`, { method: 'POST', body: JSON.stringify({ accountId: pageData.accountId, ...data }) })
  const inboxFeedback = document.querySelector('[data-inbox-feedback]')
  async function inboxAction(button, label, action) {
    if (studioBusy || !inboxFeedback) return
    studioBusy = true
    const restore = busy(button, label)
    inboxFeedback.hidden = false
    inboxFeedback.textContent = label
    try {
      const host = await getHost()
      if (host.hostCapabilities?.experimental?.['ai.ipollo/xhs-inbox-comments'] !== true)
        throw new Error('当前主软件尚未提供小红书收到的评论功能')
      await action()
    } catch (error) {
      inboxFeedback.textContent = communityRecovery(error.message)
      toast(error.message, true)
    }
    finally { restore(); studioBusy = false }
  }
  document.querySelector('[data-sync-inbox-comments]')?.addEventListener('click', (event) => inboxAction(event.currentTarget, '正在同步评论…', async () => {
    const result = await nativeSync({ action: 'sync-comments', accountId: pageData.accountId })
    if (result?.status !== 'succeeded' || !Number.isInteger(result.observedCount) || result.observedCount < 0)
      throw new Error(result?.message || '暂未获得可核实的评论结果')
    location.reload()
  }))
  document.querySelectorAll('[data-inbox-reply]').forEach(form => form.addEventListener('submit', (event) => {
    event.preventDefault()
    const input = form.elements.namedItem('body')
    if (!input.value.trim()) { input.focus(); return }
    inboxAction(event.submitter, '正在发起回复确认…', async () => {
      const host = await getHost()
      if (host.hostCapabilities?.experimental?.['ai.ipollo/direct-reply'] === true) {
        const result = await hostRequest('ui/native-reply', { accountId: pageData.accountId, interactionId: form.dataset.inboxReply, body: input.value }, 490000)
        if (result?.status === 'succeeded') { location.reload(); return }
        if (result?.status === 'waiting_approval') { inboxFeedback.textContent = '本次未确认发送，可以继续确认'; return }
        throw new Error(result?.message || '评论未取得回执，请查看任务记录')
      }
      const { prompt } = await studioApi('request-action', { kind: 'inbox-reply', interactionId: form.dataset.inboxReply, body: input.value })
      const result = await hostRequest('ui/message', {
        role: 'user', content: [{ type: 'text', text: '回复选中的小红书评论。' }],
        modelContext: { content: [], structuredContent: { extensionId: 'xiaohongshu-ops', instructions: prompt } },
      })
      if (result?.isError) throw new Error('当前会话未接收回复任务，请重试')
      location.reload()
    })
  }))
  const draftForm = document.querySelector('#post-draft-form')
  const searchForm = document.querySelector('#post-search-form')
  const commentPicker = document.querySelector('[data-comment-work-picker]')
  function openWorkComments(work) {
    const url = new URL('comments', document.baseURI)
    url.searchParams.set('account', pageData.accountId)
    if (work) url.searchParams.set('work', work)
    navigateStudio(url.href)
  }
  commentPicker?.addEventListener('change', () => openWorkComments(commentPicker.value))
  function mountAccountWorkSearch() {
    const mount = document.querySelector('[data-account-work-search]')
    const shared = window.ipolloSocialWorkbench
    if (!mount || !shared) return
    const sync = document.querySelector('[data-sync-analytics]')
    shared.mountSearch(mount, {
      account: String(pageData.accountId ?? ''),
      works: (pageData.accountWorks ?? []).map(item => ({ title: item.title,
        ...(item.url && { open: () => void openAccountBrowser(pageData.accountId, item.url).catch(error => toast(error.message, true)),
          comments: () => openWorkComments(item.url) }),
      })),
      syncing: verificationPending,
      sync: sync ? () => void verifyAccount(sync) : undefined,
    })
  }
  const draftState = draftForm?.querySelector('[data-draft-state]')
  const draftMediaKind = draftForm?.elements.namedItem('mediaKind')
  const videoAsset = draftForm?.querySelector('[data-video-asset]')
  const imageAssets = draftForm?.querySelector('[data-image-assets]')
  const bodyLabel = draftForm?.querySelector('[data-body-label]')
  const workspaceImport = draftForm?.querySelector('[data-workspace-import]')
  const importPath = draftForm?.elements.namedItem('sourcePath')
  const importButton = draftForm?.querySelector('[data-import-media]')
  const uploadInput = draftForm?.querySelector('[data-studio-upload]')
  const uploadButton = draftForm?.querySelector('[data-upload-trigger]')
  const publishButton = draftForm?.querySelector('[data-studio-action="publish"]')
  const publishNote = draftForm?.querySelector('[data-publish-note]')
  const mediaInputs = [...(draftForm?.querySelectorAll('[name="assetIds"]') ?? [])]
  const mediaBase = new URL('.', document.baseURI).pathname
  const imageMimeTypes = ['image/png', 'image/jpeg', 'image/webp']
  const mediaLimit = kind => kind === 'video' ? 1 : 9
  const acceptsMedia = (kind, mimeType) => kind === 'video' ? mimeType === 'video/mp4' : imageMimeTypes.includes(mimeType)
  const isVideoDraft = () => draftMediaKind?.value === 'video'
  if (workspaceImport) workspaceImport.hidden = !window.ipolloPortedHost || window === parent
  const feedback = message => document.querySelectorAll('[data-studio-feedback]').forEach(node => { node.textContent = message })
  const markEdited = () => {
    studioDirty = true
    if (draftState) { draftState.textContent = '有未保存的修改'; feedback('') }
    else feedback('有未保存的修改')
  }
  document.querySelector('.studio-page')?.addEventListener('input', event => {
    if (draftForm?.contains(event.target)) {
      if (event.target === importPath) { importButton.disabled = !importPath.value.trim() || uploadButton.disabled; return }
      if (event.target === uploadInput || event.target === draftMediaKind || !event.target.matches('input,textarea')) return
      markEdited()
      updateDraft()
      return
    }
    if (event.target.matches('input,textarea,select') && event.target.closest('.studio-form,.candidate-card')) markEdited()
    updateSelection()
  })
  for (const select of [draftMediaKind, videoAsset]) {
    select?.addEventListener('change', () => { markEdited(); updateDraft() })
  }
  window.addEventListener('beforeunload', event => { if (studioDirty) { event.preventDefault(); event.returnValue = '' } })
  function updateSelection() {
    syncControls()
    const count = document.querySelectorAll('[data-post-selected]:checked').length
    document.querySelector('[data-selection-count]')?.replaceChildren(document.createTextNode(`已选 ${count} 篇`))
  }
  function draftInput() {
    const form = new FormData(draftForm)
    const mediaKind = isVideoDraft() ? 'video' : 'image'
    const selected = mediaKind === 'video' ? [videoAsset.value].filter(Boolean) : mediaInputs.filter(node => node.checked).map(node => node.value)
    const assetIds = [...new Set([...(pageData.draft?.assetIds || []).filter(id => selected.includes(id)), ...selected])]
    return { id: pageData.draft?.id, name: form.get('name'), brief: form.get('brief'), title: form.get('title'), body: form.get('body'), topics: lines(form.get('topics')), mediaKind, assetIds }
  }
  let previewAssetIds
  function updateDraft() {
    if (!draftForm || pageData.draft?.jobId) return
    const draft = draftInput()
    const video = draft.mediaKind === 'video'
    const limit = mediaLimit(draft.mediaKind)
    videoAsset.closest('.field').hidden = !video
    imageAssets.hidden = video
    for (const input of mediaInputs) input.disabled = video || (!input.checked && draft.assetIds.length >= limit)
    const copyLabel = video ? '视频文案' : '正文'
    bodyLabel.textContent = copyLabel
    uploadInput.accept = video ? 'video/mp4' : imageMimeTypes.join(',')
    uploadInput.multiple = !video
    uploadButton.textContent = video ? '上传视频' : '上传图片'
    uploadButton.disabled = !video && draft.assetIds.length >= limit
    if (importButton) importButton.disabled = !importPath.value.trim() || uploadButton.disabled
    draftForm.querySelector('[data-media-count]').textContent = `已选 ${video ? 0 : draft.assetIds.length} / 9`
    draftForm.querySelector('[data-media-hint]').textContent = video ? 'MP4 · 最大 200 MB' : '最多 9 张 JPG、PNG 或 WebP · 每张最大 15 MB'
    for (const item of draftForm.querySelectorAll('[data-generate-kind]')) item.hidden = item.dataset.generateKind !== draft.mediaKind

    const missing = [!draft.title.trim() && '标题', !draft.body.trim() && copyLabel, !draft.assetIds.length && (video ? '视频' : '图片')].filter(Boolean)
    publishButton.disabled = missing.length > 0
    publishNote.hidden = !missing.length
    publishNote.textContent = missing.length ? `发布前请补全${missing.join('、')}` : ''
    document.querySelector('[data-preview-title]').textContent = draft.title || '未填写标题'
    document.querySelector('[data-preview-body]').textContent = draft.body || '文案将在这里显示'
    document.querySelector('[data-preview-filename]').textContent = video ? (videoAsset.value ? videoAsset.selectedOptions[0].textContent : '尚未选择视频') : (draft.assetIds.length ? `已选择 ${draft.assetIds.length} 张图片` : '尚未选择图片')
    document.querySelector('[data-preview-topics]').textContent = draft.topics.map(t => '#' + t.replace(/^#/, '')).join(' ')
    const ids = draft.assetIds.join(',')
    if (ids === previewAssetIds) return
    previewAssetIds = ids
    const media = draft.assetIds.map(id => {
      if (video) {
        const player = document.createElement('video')
        player.src = new URL('media/' + encodeURIComponent(id), document.baseURI)
        player.controls = true
        player.preload = 'metadata'
        player.setAttribute('aria-label', videoAsset.selectedOptions[0].textContent)
        return player
      }
      const input = mediaInputs.find(node => node.value === id)
      return input.closest('label').querySelector('img').cloneNode(true)
    })
    const preview = document.querySelector('[data-preview-media]')
    preview.hidden = !media.length
    preview.replaceChildren(...media)
  }
  function setLocation(key, id) {
    const url = new URL(location.href)
    url.searchParams.set('account', pageData.accountId)
    url.searchParams.set(key, id)
    history.replaceState(null, '', url)
  }
  async function saveDraft(copy = false) {
    if (pageData.draft?.jobId && !copy) return pageData.draft
    const input = copy && pageData.draft?.jobId ? { ...pageData.draft } : draftInput()
    if (copy) { delete input.id; input.name = `${input.name || '草稿'} 副本`.slice(0, 80) }
    const { draft } = await studioApi('save-post-draft', input)
    pageData.draft = draft
    studioDirty = false
    setLocation('draft', draft.id)
    if (draftState) draftState.textContent = '已保存到本地'
    feedback('草稿已保存')
    return draft
  }
  async function saveComments() {
    if (!pageData.search) throw new Error('请先搜索帖子')
    const settings = Object.fromEntries(new FormData(searchForm))
    if (settings.query.trim() !== pageData.search.query || settings.sort !== pageData.search.sort) throw new Error('关键词或平台排序已修改，请先重新搜索')
    const items = [...document.querySelectorAll('[data-post-id]')].filter(node => !node.querySelector('[data-post-selected]').disabled).map(node => ({
      id: node.dataset.postId, selected: node.querySelector('[data-post-selected]').checked, comment: node.querySelector('[data-post-comment]').value,
      reason: pageData.search.results.find(item => item.id === node.dataset.postId)?.reason || '',
    }))
    const result = await studioApi('update-comment-candidates', { searchId: pageData.search.id, items, instruction: settings.instruction, exclude: settings.exclude, limit: Number(settings.limit) })
    pageData.search = result.search
    studioDirty = false
    feedback('选择和评论已保存')
  }
  async function runStudio(button, action) {
    if (studioBusy) return
    studioBusy = true
    const restore = busy(button, '处理中…')
    if (draftForm) draftForm.inert = true
    try { await action() }
    catch (error) { feedback(error.message); toast(error.message, true) }
    finally {
      studioBusy = false
      if (draftForm) draftForm.inert = false
      restore()
      if (draftForm && !pageData.draft?.jobId) { updateDraft(); syncControls() }
    }
  }
  function navigateStudio(href, rollback) {
    if (studioBusy) { rollback?.(); return }
    runStudio(null, async () => {
      try { if (draftForm && studioDirty) await saveDraft(); location.assign(href) }
      catch (error) { rollback?.(); throw error }
    })
  }
  // Save the current account's draft before internal navigation. A native
  // beforeunload prompt cannot reliably be shown inside the embedded workbench.
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]')
    if (!draftForm || !(studioDirty || studioBusy) || !link || event.defaultPrevented || event.button !== 0
      || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || (link.target && link.target !== '_self')) return
    const target = new URL(link.href, location.href)
    if (target.origin !== location.origin || !target.pathname.startsWith(mediaBase)
      || !['accounts', 'publishing', 'works', 'analytics', 'comments', 'search', 'jobs'].includes(target.pathname.slice(mediaBase.length))) return
    event.preventDefault()
    navigateStudio(target.href)
  })
  draftForm?.addEventListener('submit', event => { event.preventDefault(); runStudio(event.submitter, async () => { await saveDraft(); location.reload() }) })
  document.querySelector('[data-save-copy]')?.addEventListener('click', event => runStudio(event.currentTarget, async () => { await saveDraft(true); location.reload() }))
  document.querySelector('[data-save-comments]')?.addEventListener('click', event => runStudio(event.currentTarget, saveComments))
  async function attachDraftMedia(draft, assets) {
    if (assets.some(asset => !asset || !acceptsMedia(draft.mediaKind, asset.mimeType))) throw new Error('素材格式与当前帖子类型不匹配')
    const existing = draft.mediaKind === 'video' ? [] : draft.assetIds
    const assetIds = [...new Set([...existing, ...assets.map(asset => asset.id)])]
    await studioApi('save-post-draft', { ...draft, assetIds })
    feedback('素材已保存到草稿')
    location.reload()
  }
  uploadButton?.addEventListener('click', () => uploadInput.click())
  uploadInput?.addEventListener('change', event => {
    const files = [...event.target.files]
    event.target.value = ''
    if (!files.length) return
    runStudio(uploadButton, async () => {
      const { mediaKind, assetIds } = draftInput()
      const video = mediaKind === 'video'
      if (files.length > mediaLimit(mediaKind) - (video ? 0 : assetIds.length)) throw new Error(video ? '请选择一个视频' : '一篇图文最多选择 9 张图片')
      if (files.some(file => !acceptsMedia(mediaKind, file.type))) throw new Error(video ? '请选择 MP4 视频' : '请选择 JPG、PNG 或 WebP 图片')
      if (files.some(file => file.size > (video ? 200 : 15) * 1024 * 1024)) throw new Error(video ? '视频不能超过 200 MB' : '单张图片不能超过 15 MB')
      const draft = await saveDraft()
      const assets = []
      for (const file of files) {
        feedback(`正在上传 ${file.name}`)
        const body = new FormData(); body.set('file', file)
        const { asset } = await request('/api/assets', { method: 'POST', body })
        assets.push(asset)
      }
      await attachDraftMedia(draft, assets)
    })
  })
  importButton?.addEventListener('click', () => runStudio(importButton, async () => {
    const sourcePath = importPath.value.trim()
    if (!sourcePath) return
    const video = isVideoDraft()
    if (!(video ? /\.mp4$/i : /\.(?:jpe?g|png|webp)$/i).test(sourcePath)) {
      throw new Error(video ? '请填写 MP4 视频路径' : '请填写 JPG、PNG 或 WebP 图片路径')
    }
    const draft = await saveDraft()
    feedback('正在从工作区导入素材')
    await getHost()
    const result = await hostRequest('tools/call', { name: 'import-media', arguments: { sourcePath } }, 65000)
    if (result?.isError || !result?.structuredContent?.asset) throw new Error(result?.content?.[0]?.text || '导入素材失败')
    await attachDraftMedia(draft, [result.structuredContent.asset])
  }))
  importPath?.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    importButton.click()
  })
  document.querySelector('#search-picker')?.addEventListener('change', event => {
    const url = new URL(location.href); url.searchParams.set('search', event.target.value); location.href = url.href
  })
  function sortResults(key) {
    if (!document.querySelector('[data-result-sort]')) return
    if (!['general', 'newest', 'likes', 'comments', 'collections'].includes(key)) key = 'general'
    document.querySelector('[data-result-sort]').value = key
    const cards = [...document.querySelectorAll('[data-post-id]')]
    cards.sort((a, b) => key === 'general' ? Number(a.dataset.order) - Number(b.dataset.order) : Number(b.dataset[key]) - Number(a.dataset[key]))
    document.querySelector('.candidate-list').append(...cards)
  }
  sortResults(new URLSearchParams(location.search).get('listSort'))
  document.querySelector('[data-result-sort]')?.addEventListener('change', event => {
    sortResults(event.target.value)
    const url = new URL(location.href); url.searchParams.set('listSort', event.target.value); history.replaceState(null, '', url)
  })
  document.querySelector('[data-select-posts]')?.addEventListener('click', () => {
    let available = pageData.search.limit - document.querySelectorAll('[data-post-selected]:disabled:checked').length
    document.querySelectorAll('[data-post-selected]:not(:disabled)').forEach(node => { node.checked = available-- > 0 })
    markEdited(); updateSelection()
  })
  async function askStudio(kind) {
    let data
    if (draftForm) {
      if (kind === 'draft' && window !== parent) {
        const { id, name, brief, mediaKind, assetIds } = draftInput()
        if (!brief.trim()) throw new Error('请先填写创作要求')
        data = { draftId: id, name, brief, mediaKind, assetIds }
      } else {
        const draft = await saveDraft()
        if (kind === 'publish' && (!draft.title || !draft.body || !draft.assetIds.length)) throw new Error('请先填写标题和文案并选择素材')
        data = { draftId: draft.id }
      }
    } else {
      if (kind === 'search' || kind === 'auto-comment') {
        if (!searchForm.reportValidity()) return
        const input = Object.fromEntries(new FormData(searchForm))
        const { search } = await studioApi('create-post-search', { ...input, limit: Number(input.limit) })
        pageData.search = search; studioDirty = false; setLocation('search', search.id)
      } else if (kind === 'resume-search') {
        const settings = Object.fromEntries(new FormData(searchForm))
        if (Object.entries(settings).some(([key, value]) => String(value).trim() !== String(pageData.search[key]))) throw new Error('搜索条件已修改，请点击“搜索帖子”开始新的搜索')
        studioDirty = false
      } else {
        await saveComments()
        const selected = pageData.search.results.filter(item => item.selected)
        if (['polish', 'comment'].includes(kind) && !selected.length) throw new Error('请先选择帖子')
        if (kind === 'comment' && selected.some(item => !item.comment)) throw new Error('请为每篇选中的帖子填写评论')
      }
      data = { searchId: pageData.search.id }
    }
    if (window === parent) {
      feedback('内容已保存。请从对话右侧「＋」→「小红书运营台」继续。')
      entryNotice?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      toast('内容已保存，请从对话右侧「＋」打开小红书运营台。')
      return
    }
    const searching = ['search', 'resume-search', 'auto-comment'].includes(kind)
    let recordSearchError = kind === 'search' || kind === 'auto-comment'
    try {
      const host = await getHost()
      const background = host.hostCapabilities?.experimental?.['ai.ipollo/background-workbench-task']
      if (kind === 'publish' && background) {
        const result = await hostRequest('ui/message', {
          role: 'user',
          content: [{ type: 'text', text: '帮我发布这条小红书草稿，并核对平台回执。' }],
          modelContext: { content: [], structuredContent: {
            extensionId: 'xiaohongshu-ops', action: 'publish-draft', accountId: pageData.accountId, draftId: data.draftId,
          } },
          foreground: true,
        })
        if (result?.isError) throw new Error('当前会话未接收任务，请重试')
        feedback('已发送到 AI 对话。')
        return
      }
      previousState = (await request('/api/state')).state
      let requestKind = kind
      if (searching && window.ipolloPortedHost && hasDirectSync(host)) {
        if (kind === 'resume-search') {
          const { search } = await studioApi('resume-post-search', data)
          pageData.search = search
          recordSearchError = true
        }
        feedback('正在使用所选账号搜索帖子…')
        const result = await nativeSync({ action: 'search', accountId: pageData.accountId, searchId: data.searchId })
        if (result?.status !== 'ready' || !Number.isInteger(result.observedCount) || result.observedCount < 0)
          throw new Error(result?.message || '搜索未取得可核对的结果，请重试')
        recordSearchError = false
        if (kind !== 'auto-comment' || result.observedCount === 0) { location.reload(); return }
        requestKind = 'auto-comment-ready'
      }

      if (!host.hostContext?.['ai.ipollo/workspace']?.sessionId || !host.hostCapabilities?.message) throw new Error('请先在主软件打开一个可对话的会话，再从右侧「＋」打开小红书运营台。')
      if (window.ipolloPortedHost && ['publish', 'search', 'resume-search', 'comment', 'auto-comment'].includes(kind) &&
          !host.hostCapabilities?.experimental?.['ai.ipollo/xhs-browser-automation'])
        throw new Error('当前主软件未提供所选账号的 AI 浏览器工具，请使用支持小红书账号浏览器的 iPolloWork 桌面版。')
      const desktopBrowser = host.hostCapabilities?.experimental?.['ai.ipollo/xhs-browser-automation'] === true
      const { prompt, draft, search } = await studioApi('request-action', { kind: requestKind, desktopBrowser, ...data })
      if (search) pageData.search = search
      if (kind === 'resume-search') recordSearchError = true
      if (draft) {
        pageData.draft = draft
        studioDirty = false
        setLocation('draft', draft.id)
        for (const name of ['title', 'body', 'topics']) draftForm.elements.namedItem(name).value = ''
        updateDraft()
        feedback('旧文案已清空，正在按当前预设和创作要求重新生成…')
      }
      const modelContext = { content: [], structuredContent: { extensionId: 'xiaohongshu-ops', instructions: prompt } }
      if (!background) {
        const context = await hostRequest('ui/update-model-context', modelContext)
        if (context?.isError) throw new Error('任务上下文未送达，请重试')
      }
      const labels = { draft: '重新生成文案', image: '生成图片素材', video: '生成视频素材', publish: '发布当前帖子', search: '搜索帖子', 'resume-search': '继续搜索帖子', select: '筛选帖子并拟评论', polish: '润色选中评论', comment: '发送选中评论', 'auto-comment': '搜索并评论' }
      const result = await hostRequest('ui/message', { role: 'user', content: [{ type: 'text', text: '帮我' + labels[kind] + '。' }], ...(background ? { modelContext } : {}) })
      if (result?.isError) throw new Error('当前会话未接收任务，请在会话空闲后重试')
    } catch (error) {
      const message = communityRecovery(error.message)
      if (recordSearchError) await studioApi('set-search-error', { searchId: data.searchId, error: message }).catch(() => {})
      throw new Error(message)
    }
    feedback(kind === 'draft' ? '正在按当前预设和创作要求重新生成标题、描述和话题，结果会自动回到这里。' : 'AI 已接收任务，进度可以在工作台查看。')
    toast('AI 已接收任务')
    if (searching) location.reload()
  }
  async function openPlatformPage(kind) {
    const url = new URL(kind === 'search' ? 'https://www.xiaohongshu.com/search_result' : 'https://creator.xiaohongshu.com/new/home')
    if (kind === 'search') {
      if (!searchForm.reportValidity()) return
      const keyword = searchForm.elements.namedItem('query').value.trim()
      if (!keyword) throw new Error('请填写搜索关键词')
      url.searchParams.set('keyword', keyword)
      url.searchParams.set('source', 'web_explore_feed')
    }
    const host = await getHost()
    if (hasAccountBrowser(host)) {
      await openAccountBrowser(pageData.accountId, url.href)
      feedback(kind === 'search' ? '已打开账号浏览器，请在网页查看搜索结果。' : '已打开创作服务平台，请核对当前账号后手动发布。')
      return
    }
    await hostRequest('ui/open-link', { url: url.href })
    feedback('已打开系统浏览器，请在网页确认当前账号。')
  }
  if (window.ipolloPortedHost && window !== parent && pageData.accountId) {
    for (const [anchor, kind, label] of [
      [draftForm?.querySelector('[data-studio-action="publish"]'), 'creator', '打开创作平台'],
      [searchForm?.querySelector('button[type="submit"]'), 'search', '在网页搜索'],
    ]) {
      if (!anchor) continue
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'button button-secondary'
      button.textContent = label
      button.addEventListener('click', () => runStudio(button, () => openPlatformPage(kind)))
      anchor.after(button)
    }
  }
  const savedDraft = pageData.draft
  const copyDraft = draftForm?.querySelector('[data-save-copy]')
  if (copyDraft && savedDraft?.jobId && ['queued', 'dispatched'].includes(savedDraft.status)) {
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'button button-ghost'
    cancel.textContent = '取消待执行发布'
    cancel.addEventListener('click', () => runStudio(cancel, async () => {
      await studioApi('cancel-unclaimed-draft', { draftId: savedDraft.id, jobId: savedDraft.jobId })
      location.reload()
    }))
    copyDraft.after(cancel)
  }
  document.querySelectorAll('[data-studio-action]').forEach(button => button.addEventListener('click', () => {
    const kind = button.dataset.studioAction
    if (kind === 'draft' && draftForm) {
      const brief = draftForm.elements.namedItem('brief')
      if (!brief.value.trim()) {
        draftForm.querySelector('[data-draft-assist]').open = true
        brief.focus()
        feedback('请填写创作要求，再点击「AI 起草」')
        return
      }
    }
    runStudio(button, () => askStudio(kind))
  }))
  searchForm?.addEventListener('submit', event => { event.preventDefault(); runStudio(event.submitter, () => askStudio('search')) })

  if (['accounts', 'publishing', 'works', 'analytics', 'comments', 'search', 'jobs'].includes(document.body.dataset.page)) {
    let editing = false
    document.addEventListener('input', event => { if (event.target.closest('form')) editing = true })
    const renderedAccounts = Array.isArray(pageData.accounts) ? JSON.stringify(pageData.accounts.map(account => [account.id, account.sessionStatus, account.updatedAt])) : null
    let polls = 0
    const timer = setInterval(async () => {
      if (++polls > (document.querySelector('.studio-page') ? 1200 : 200)) return clearInterval(timer)
      if (loginPending || verificationPending || studioBusy || studioDirty || (editing && !document.querySelector('.studio-page')) || (document.hidden && !document.querySelector('.studio-page')) || deleteDialog?.open || accountPanel?.open || settingsDialog?.open) return
      try {
        const result = await request('/api/state', { method: 'GET' })
        if (loginPending || verificationPending || studioBusy || studioDirty || (editing && !document.querySelector('.studio-page')) || deleteDialog?.open || accountPanel?.open || settingsDialog?.open) return
        if ((renderedAccounts && renderedAccounts !== JSON.stringify(JSON.parse(result.state).accounts)) || (previousState && previousState !== result.state)) window.location.reload()
        previousState = result.state
      } catch { /* A transient network failure must not discard the page or user input. */ }
    }, 3000)
  }

  document.querySelectorAll('[data-review-action]').forEach((button) => button.addEventListener('click', async () => {
    const restore = busy(button)
    const id = button.dataset.reviewId
    const suggestedText = document.querySelector(`[data-review-text="${CSS.escape(id)}"]`)?.value || ''
    try {
      await request(`/api/reviews/${id}`, { method: 'POST', body: JSON.stringify({ status: button.dataset.reviewAction, suggestedText }) })
      window.location.reload()
    } catch (error) { toast(error.message, true); restore() }
  }))

  let ui;
  const controlRoots = new Map();
  function applyTheme(context) {
    if (!context?.theme) return;
    document.documentElement.dataset.theme = context.theme;
    document.documentElement.classList.toggle('dark', context.theme === 'dark');
  }
  async function initializeUi() {
    if (!window.ipolloworkUi) {
      const host = await getHost();
      applyTheme(host.hostContext);
      const source = host.hostContext?.['ai.ipollo/ui-runtime'];
      if (typeof source !== 'string' || source.length > 8_000_000) throw new Error('请更新 iPolloWork 后重新打开运营台。');
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = url; script.nonce = document.querySelector('meta[name="ipollowork-ui-nonce"]').content;
          script.onload = resolve; script.onerror = () => reject(new Error('组件加载失败，请重新打开运营台。'));
          document.head.append(script);
        });
      } finally { URL.revokeObjectURL(url); }
    }
    ui = window.ipolloworkUi.requireRuntime(1, ['createRoot', 'Button', 'Input', 'Textarea', 'Select', 'SelectTrigger', 'SelectValue', 'SelectContent', 'SelectItem', 'Checkbox', 'Icon', 'Tabs', 'TabsList', 'TabsTrigger', 'TabsContent', 'Dialog', 'DialogContent', 'DialogTitle', 'Toaster', 'toast', 'enhance'], 5);
    enhanceControls();
    installNavigation();
    mountAccountWorkSearch();
    document.addEventListener('change', syncControls);
    document.addEventListener('reset', () => queueMicrotask(syncControls));
    const toaster = document.createElement('div'); document.body.append(toaster);
    ui.createRoot(toaster).render(ui.React.createElement(ui.Toaster, { closeButton: true }));
    document.querySelectorAll('dialog').forEach(installDialog);
  }
  function syncControls() { for (const render of controlRoots.values()) render(); }
  function enhanceControls() {
    if (!ui) return;
    const h = ui.React.createElement;
    for (const element of document.querySelectorAll('button:not([data-slot]), input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), textarea')) {
      if (element.dataset.ipwReady) continue;
      element.dataset.ipwControl = element.tagName.toLowerCase();
      if (element.tagName === 'BUTTON') {
        const classes = element.classList;
        element.dataset.ipwVariant = classes.contains('button-danger') || classes.contains('danger') ? 'destructive' : classes.contains('button-primary') || classes.contains('primary') ? 'default' : element.closest('nav') || classes.contains('button-ghost') || classes.contains('quiet') || classes.contains('icon') || classes.contains('icon-button') ? 'ghost' : 'outline';
        if (classes.contains('icon') || classes.contains('icon-button')) element.dataset.ipwSize = 'icon';
      }
    }
    ui.enhance(document.body);
    const newDraft = document.querySelector('[data-new-draft]');
    if (newDraft) {
      const mount = document.createElement('span'); newDraft.replaceWith(mount);
      ui.createRoot(mount).render(h(ui.Button, { variant:'ghost', size:'sm', render:h('a', {href:newDraft.href}) }, newDraft.textContent));
    }
    for (const icon of document.querySelectorAll('[data-ui-icon]:not([data-icon-ready])')) {
      icon.dataset.iconReady = 'true'; ui.createRoot(icon).render(h(ui.Icon, { name: icon.dataset.uiIcon }));
    }
    for (const original of document.querySelectorAll('select, input[type=checkbox]')) {
      if (controlRoots.has(original) || original.closest('.shared-control')) continue;
      const mount = document.createElement('span'); mount.className = 'shared-control'; original.after(mount);
      original.hidden = true; original.tabIndex = -1;
      const root = ui.createRoot(mount);
      const fieldLabel = document.querySelector('label[for="' + original.id + '"]') || original.closest('label');
      const label = original.getAttribute('aria-label') || [...(fieldLabel?.childNodes || [])].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim() || original.name || '选择';
      const render = () => {
        const disabled = original.disabled || Boolean(original.closest('fieldset:disabled'));
        if (original.tagName === 'SELECT') {
          root.render(h(ui.Select, { value: original.value, disabled, onValueChange: value => { original.value = value; original.dispatchEvent(new Event('change', { bubbles: true })); syncControls(); } },
            h(ui.SelectTrigger, { 'aria-label': label.trim(), className: 'shared-select' }, h(ui.SelectValue, null, original.selectedOptions[0]?.textContent)),
            h(ui.SelectContent, null, [...original.options].map(option => h(ui.SelectItem, { key: option.value, value: option.value, disabled: option.disabled }, option.textContent)))));
        } else {
          root.render(h(ui.Checkbox, { checked: original.checked, disabled, 'aria-label': label.trim(), onCheckedChange: checked => { original.checked = checked; original.dispatchEvent(new Event('input', { bubbles: true })); original.dispatchEvent(new Event('change', { bubbles: true })); syncControls(); } }));
        }
      };
      controlRoots.set(original, render); render();
    }
    syncControls();
  }

  function installNavigation() {
    const h = ui.React.createElement, mount = document.querySelector('#workbench-tabs'), content = document.querySelector('main');
    const links = [...mount.querySelectorAll('a')].map(link => ({ value: link.dataset.tab, label: link.textContent, href: link.href }));
    const active = document.body.dataset.page, root = ui.createRoot(mount);
    function Content() {
      const ref = ui.React.useRef(null);
      ui.React.useLayoutEffect(() => { ref.current.append(content); return () => document.querySelector('.app-shell').append(content); }, []);
      return h('div', { ref });
    }
    const picker = document.querySelector('[data-account-picker]'), previous = picker.value;
    picker.addEventListener('change', () => navigateStudio(new URL(picker.value, document.baseURI).href, () => { picker.value = previous; syncControls(); }));
    root.render(h(ui.Tabs, { value: active, onValueChange: value => { if (value !== active) navigateStudio(links.find(link => link.value === value).href); } },
      h(ui.TabsList, { className: 'navigation', 'aria-label': '运营功能', activateOnFocus: false }, ...links.map(link => h(ui.TabsTrigger, { key: link.value, value: link.value }, link.label))),
      h(ui.TabsContent, { value: active, 'aria-label': links.find(link => link.value === active)?.label || '运营内容' }, h(Content))));
  }

  function installDialog(dialog) {
    // Keep imperative forms and their document-bound handlers in the workbench.
    // The native browser dialog supplies focus trapping, Escape and return focus.
    dialog.classList.add('ipw-native-dialog');
    dialog.addEventListener('cancel', event => {
      if (dialog.querySelector('button:disabled') || document.body.dataset.busy === 'true') event.preventDefault();
    });
  }

  updateDraft()
  try { await initializeUi(); if (new URLSearchParams(location.search).get('connect') === '1') setAccountPanel(true); } catch (error) { document.querySelector("main").prepend(Object.assign(document.createElement("p"), { className: "ui-error", textContent: error.message, role: "alert" })); }
})()
