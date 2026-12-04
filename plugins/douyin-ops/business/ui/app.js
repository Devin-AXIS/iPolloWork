const pluginId = "douyin-ops",
  pluginName = "抖音运营台",
  pluginVersion = "0.2.22";
const storageKey = `${pluginId}-token`;
let token = window.ipolloPortedHost ? 'host-proxy' : new URLSearchParams(location.hash.slice(1)).get("token") || "";
if (!window.ipolloPortedHost) try {
  if (token) sessionStorage.setItem(storageKey, token);
  else
    token =
      sessionStorage.getItem(storageKey) ||
      sessionStorage.getItem("channels-ops-token") ||
      "";
} catch {
  /* Launch token is sufficient. */
}
if (location.hash)
  history.replaceState(null, "", location.pathname + location.search);
let hostPromise,
  hostReady = false,
  nativeReadJobs = false,
  nativeCreatorBrowser = false,
  requestId = 0,
  ui,
  h,
  root;
const requests = new Map(),
  pending = new Set();
const dispatchedJobs = new Set();
function applyTheme(context) {
  if (!context?.theme) return;
  document.documentElement.dataset.theme = context.theme;
  document.documentElement.classList.toggle("dark", context.theme === "dark");
}
window.addEventListener("message", (event) => {
  if (event.source !== parent || event.data?.jsonrpc !== "2.0") return;
  if (event.data.method === "ui/notifications/host-context-changed") {
    applyTheme(event.data.params);
    return;
  }
  const item = requests.get(event.data.id);
  if (!item || event.data.method) return;
  requests.delete(event.data.id);
  clearTimeout(item.timer);
  event.data.error
    ? item.reject(new Error(event.data.error.message))
    : item.resolve(event.data.result);
});
function hostRequest(method, params) {
  if (window === parent)
    return Promise.reject(
      new Error("请从 iPolloWork 当前会话打开运营台以使用 AI 和账号浏览器。"),
    );
  const timeout = method === "ui/native-reply" ? 490_000
    : method === "ui/native-run-job" ? 270_000
    : method === "ui/account-login" ? 310_000 : 15_000;
  return new Promise((resolve, reject) => {
    const id = ++requestId,
      timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error("当前会话未响应，请重新打开运营台。"));
      }, timeout);
    requests.set(id, { resolve, reject, timer });
    parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  });
}
function getHost() {
  hostPromise ??= hostRequest("ui/initialize", {
    protocolVersion: "2025-11-21",
    appInfo: { name: pluginName, version: pluginVersion },
    appCapabilities: {},
  })
    .then((host) => {
      hostReady = true;
      nativeReadJobs = host.hostCapabilities?.experimental?.["ai.ipollo/douyin-direct-jobs"] === true;
      nativeCreatorBrowser = host.hostCapabilities?.experimental?.["ai.ipollo/douyin-creator-browser"] === true;
      applyTheme(host.hostContext);
      parent.postMessage(
        { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} },
        "*",
      );
      return host;
    })
    .catch((error) => {
      hostPromise = undefined;
      throw error;
    });
  return hostPromise;
}
async function bootstrap() {
  // The local service owns no React bundle. Only its parent host supplies code;
  // standalone development explicitly installs the bundled runtime before this module.
  if (!window.ipolloworkUi) {
    const host = await getHost(),
      source = host.hostContext?.["ai.ipollo/ui-runtime"];
    if (typeof source !== "string" || source.length > 8_000_000)
      throw new Error("请更新 iPolloWork 客户端后重新打开运营台。");
    const url = URL.createObjectURL(
      new Blob([source], { type: "text/javascript" }),
    );
    try {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = url;
        script.nonce = document.querySelector(
          'meta[name="ipollowork-ui-nonce"]',
        ).content;
        script.onload = resolve;
        script.onerror = () =>
          reject(new Error("主软件组件加载失败，请重新打开运营台。"));
        document.head.append(script);
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (typeof window.ipolloworkUi?.requireRuntime !== "function")
    throw new Error("客户端缺少组件契约，请更新客户端。");
  const { requireRuntime } = window.ipolloworkUi;
  ui = requireRuntime(
    1,
    [
      "Button",
      "Input",
      "Textarea",
      "Select",
      "SelectTrigger",
      "SelectValue",
      "SelectContent",
      "SelectItem",
      "Dialog",
      "DialogContent",
      "DialogHeader",
      "DialogTitle",
      "DialogDescription",
      "Tabs",
      "TabsList",
      "TabsTrigger",
      "TabsContent",
      "Badge",
      "Alert",
      "AlertDescription",
      "Field",
      "FieldLabel",
      "Icon",
      "Table",
      "TableHeader",
      "TableBody",
      "TableRow",
      "TableHead",
      "TableCell",
      "Collapsible",
      "CollapsibleTrigger",
      "CollapsibleContent",
    ],
    5,
  );
  h = ui.React.createElement;
  root = ui.createRoot(document.getElementById("app"));
  await refresh();
  render();
  if (window !== parent && !hostReady) void getHost().then(render).catch(() => {});
  const timer = setInterval(() => {
    if (!document.hidden && !pending.size) void refresh().catch(() => {});
  }, 5000);
  window.addEventListener(
    "pagehide",
    () => {
      clearInterval(timer);
      for (const item of requests.values()) clearTimeout(item.timer);
    },
    { once: true },
  );
}
async function request(path, options = {}) {
  if (!token) throw new Error("缺少本地凭证，请从插件入口重新打开。");
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...options.headers,
      },
      signal: AbortSignal.timeout(180000),
    });
  } catch {
    throw Object.assign(new Error("本地服务连接中断，请先刷新任务状态。"), {
      code: "NETWORK",
    });
  }
  const result = await response.json();
  if (!response.ok || result.error)
    throw Object.assign(new Error(result.error || "操作失败"), {
      code: result.code,
    });
  return result;
}
const action = (name, args = {}) =>
  request(`/api/actions/${name}`, {
    method: "POST",
    body: JSON.stringify(args),
  });
function notify(message, error = false) {
  model.notice = { message, error };
  render();
}
async function run(key, task) {
  if (pending.has(key)) return;
  pending.add(key);
  render();
  try {
    await task();
  } catch (error) {
    notify(error.message, true);
  } finally {
    pending.delete(key);
    render();
  }
}
let aiQueue = Promise.resolve();
function sendAI(text, context, foreground = false) {
  const delivery = aiQueue.then(async () => {
    const host = await getHost();
    const modelContext = {
      content: [],
      structuredContent: { extensionId: pluginId, ...context },
    };
    const background = host.hostCapabilities?.experimental?.["ai.ipollo/background-workbench-task"];
    if (!background) {
      const updated = await hostRequest("ui/update-model-context", modelContext);
      if (updated?.isError) throw new Error("页面上下文未送达，请重新打开运营台。");
    }
    const sent = await hostRequest("ui/message", {
      role: "user",
      content: [{ type: "text", text }],
      ...(background ? { modelContext, foreground } : {}),
    });
    if (sent?.isError) throw new Error("当前 AI 会话未接收命令，任务已保留。");
    notify(sent?.background ? "AI 已接收任务，可在工作台查看进度。" : "已发送到 AI 对话。");
  });
  aiQueue = delivery.catch(() => {});
  return delivery;
}
const date = (value) =>
  value
    ? new Date(
        typeof value === "number" && value < 1e12 ? value * 1000 : value,
      ).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "尚未同步";
const statusLabels = {
  prepared: "待执行",
  pending: "待执行",
  running: "执行中",
  submitting: "提交中",
  submitted: "已提交",
  reviewing: "审核中",
  published: "已发布",
  replied: "已回复",
  uncertain: "待核对",
  blocked: "已暂停",
  failed: "失败",
  cancelled: "已取消",
  succeeded: "已完成",
  connected: "已连接",
  verified: "已连接",
  connecting: "等待登录",
  unverified: "待登录",
  expired: "登录已失效",
  mismatch: "账号不匹配",
  conflict: "账号已绑定",
};
const statusVariant = (value) =>
  ["failed", "mismatch", "conflict"].includes(value)
    ? "destructive"
    : ["uncertain", "blocked", "expired", "unverified"].includes(value)
      ? "warning"
      : ["succeeded", "published", "replied", "verified", "connected"].includes(
            value,
          )
        ? "success"
        : "secondary";
function render() {
  if (root) root.render(h(App));
}

const model = {
  data: {
    accounts: [],
    drafts: [],
    assets: [],
    jobs: [],
    settings: {},
    capabilities: {},
  },
  accountId: "",
  draft: {},
  dirty: false,
  view: "studio",
  accountsOpen: false,
  settingsOpen: false,
  settings: {},
  callbackUrl: "",
  sourcePath: "",
  keyword: "",
  deviceId: "",
  commentItem: "",
  commentUrl: "",
  ownVideo: true,
  replies: {},
  videoComments: {},
  videos: [],
  comments: [],
  search: [],
  pages: {},
  appliedJobs: new Set(),
  queries: {},
  readJobs: {},
  resolving: {},
  notice: null,
};
const account = () =>
  model.data.accounts.find((item) => item.id === model.accountId);
const items = (kind) =>
  model.data[kind].filter((item) => item.accountId === model.accountId);
const jobNames = {
  "publish-draft": "发布视频",
  publish: "发布视频",
  "list-videos": "读取作品",
  "video-data": "读取作品数据",
  "list-comments": "读取评论",
  "reply-comment": "回复评论",
  reply: "回复评论",
  "search-videos": "搜索视频",
  "comment-video": "发表评论",
};
const readFields = { "list-videos": "videos", "list-comments": "comments", "search-videos": "search" };
const isBrowserRead = (job) => job.transport === "browser" &&
  (Object.hasOwn(readFields, job.browserAction) || job.browserAction === "video-data");
const lockedStatuses = [
  "pending",
  "running",
  "submitting",
  "uncertain",
  "succeeded",
  "published",
  "completed",
];
let operations = {},
  refreshing;
try {
  operations = JSON.parse(
    sessionStorage.getItem("douyin-ops-operations") || "{}",
  );
} catch {
  /* No local pending operation. */
}
const rememberOperations = () => {
  try {
    sessionStorage.setItem("douyin-ops-operations", JSON.stringify(operations));
  } catch {
    /* Server still deduplicates saved jobs. */
  }
};
function refresh() {
  refreshing ??= request("/api/state")
    .then((data) => {
      model.data = data;
      if (!data.accounts.some((item) => item.id === model.accountId))
        model.accountId = (data.accounts.find(item => item.webIdentity || item.capabilities?.listVideos?.transport === "api") ?? data.accounts[0])?.id || "";
      if (!model.dirty && !pending.has("draft") && !pending.has("publish"))
        model.draft =
          data.drafts.find(
            (item) =>
              item.id === model.draft.id && item.accountId === model.accountId,
          ) ||
          data.drafts.find((item) => item.accountId === model.accountId) ||
          {};
      for (const entry of Object.values(operations)) {
        const job = data.jobs.find(
          (item) => item.operationKey === entry.operationKey,
        );
        if (job) entry.status = job.status;
      }
      rememberOperations();
      const readJobs = items('jobs').slice().reverse();
      if (!model.videos.length && !model.readJobs.videos && !pending.has('videos')) {
        const previous = readJobs.findLast((job) =>
          job.status === 'succeeded' && job.browserAction === 'list-videos' && Array.isArray(job.result?.list),
        );
        if (previous) model.videos = previous.result.list;
      }
      const metricsByVideo = new Map();
      for (const job of readJobs) {
        if (job.status === 'succeeded' && job.browserAction === 'video-data') {
          for (const detail of job.result?.list || []) {
            const id = videoId(detail);
            if (id) metricsByVideo.set(id, mergeMetrics(metricsByVideo.get(id) || {}, detail));
          }
          continue;
        }
        if (
          job.status !== "succeeded" ||
          !job.result?.list ||
          model.appliedJobs.has(job.id)
        )
          continue;
        const field = readFields[job.browserAction || job.kind];
        if (field && model.readJobs[field] !== job.id) continue;
        model.appliedJobs.add(job.id);
        if (field) model[field] = job.result.list;
      }
      if (metricsByVideo.size) {
        model.videos = model.videos.map((item) => {
          const statistics = metricsByVideo.get(videoId(item));
          return mergeMetrics(item, statistics);
        });
      }
      render();
    })
    .finally(() => {
      refreshing = undefined;
    });
  return refreshing;
}
function requireAccount() {
  if (!account()) throw new Error("请先添加并登录抖音账号。");
  return model.accountId;
}
function capability(name) {
  const selected = account()?.capabilities?.[name] ?? model.data.capabilities[name];
  if (selected?.transport === "browser" && selected.status === "login_required") return { ...selected, available: false };
  return selected ?? { available: false, reason: "请先添加并登录账号。" };
}
function editDraft(key, value) {
  model.draft = { ...model.draft, [key]: value };
  model.dirty = true;
  render();
}
const draftLocked = () =>
  Boolean(
    model.draft.id &&
    (model.draft.status !== "draft" ||
      lockedStatuses.includes(
        operations[`publish:${model.accountId}:${model.draft.id}`]?.status,
      )),
  );
async function saveDraft(copyFailedDraft = false) {
  const { draft } = await action("save-draft", {
    ...(copyFailedDraft ? { runKey: `retry-draft:${model.draft.id}` } : { id: model.draft.id || undefined }),
    accountId: requireAccount(),
    title: model.draft.title || "未命名草稿",
    text: model.draft.text || "",
    assetId: model.draft.assetId || undefined,
    previewCoverId: model.draft.previewCoverId || "",
  });
  model.draft = draft;
  model.dirty = false;
  model.data.drafts = [
    draft,
    ...model.data.drafts.filter((item) => item.id !== draft.id),
  ];
  render();
  return draft;
}
async function selectAccount(id) {
  if (model.dirty && account() && !draftLocked()) await saveDraft();
  model.accountId = id;
  model.draft = items("drafts")[0] || {};
  model.dirty = false;
  model.videos = [];
  model.comments = [];
  model.search = [];
  model.pages = {};
  model.queries = {};
  model.readJobs = {};
  model.replies = {};
  model.videoComments = {};
  model.appliedJobs = new Set();
  model.commentItem = "";
  model.commentUrl = "";
  model.notice = null;
  render();
  await refreshing?.catch(() => {});
  await refresh();
}
async function openTarget(target) {
  const url = new URL(target.url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !/(^|\.)douyin\.com$/.test(url.hostname)
  )
    throw new Error("无法打开非抖音官方页面。");
  await getHost();
  if (window.ipolloPortedHost || url.origin === "https://www.douyin.com") {
    const result = await hostRequest("ui/open-link", {
      url: url.href,
      browserProfileId: target.browserProfileId || account()?.browserProfileId,
    });
    if (result?.isError)
      throw new Error("账号浏览器未打开，请重新打开运营台。");
    return result;
  } else
    await sendAI("打开抖音官方授权页面。", {
      action: "open-authorization",
      url: url.href,
    });
}
async function connect(id) {
  const host = await getHost();
  if (window.ipolloPortedHost && !host.hostCapabilities?.experimental?.["ai.ipollo/desktop-account-login"])
    throw new Error("请在支持账号登录的 iPolloWork 桌面版中打开运营台。");
  const target = await action("connect-browser", id ? { accountId: id } : {});
  if (model.accountId !== target.account.id) await selectAccount(target.account.id);
  await refresh();
  if (!window.ipolloPortedHost) {
    await openTarget(target);
    return;
  }
  notify("请在登录窗口扫码，完成后会自动连接。");
  const { status } = await hostRequest("ui/account-login", { browserProfileId: target.browserProfileId });
  await refresh();
  if (status === "connected") notify("抖音账号已连接。");
  else if (status === "closed") notify("登录窗口已关闭，可以重新扫码。");
  else throw new Error({
    duplicate: "这个抖音账号已经添加，请切换账号后再试。",
    mismatch: "登录账号与已绑定账号不同，请切换回原账号。",
    expired: "暂未识别到登录。请重新打开窗口，扫码后停留在「我的」主页。",
  }[status] || "登录窗口暂不可用，请关闭其他登录窗口后重试。");
}
async function openCreatorBrowser(item) {
  const { status } = await hostRequest("ui/account-login", {
    browserProfileId: item.browserProfileId,
    browseUrl: "https://creator.douyin.com/creator-micro/content/upload",
  });
  if (status !== "opened") throw new Error("创作者后台未打开，请关闭其他账号窗口后重试。");
  notify("请在创作者后台核对登录账号，返回后再发布。");
}
const dispatchKey = (job, reconcile = false) =>
  reconcile
    ? `reconcile:${job.id}:${job.status}:${job.updatedAt || job.finishedAt}`
    : job.id;
async function executeJob(job, reconcile = false) {
  const key = dispatchKey(job, reconcile);
  if (dispatchedJobs.has(key)) return;
  if (!reconcile && isBrowserRead(job)) {
    await getHost();
    if (nativeReadJobs) {
      if (dispatchedJobs.has(key)) return;
      dispatchedJobs.add(key);
      notify(`正在${jobNames[job.browserAction]}…`);
      try {
        const result = await hostRequest("ui/native-run-job", { accountId: job.accountId, jobId: job.id });
        await refresh();
        if (model.accountId !== job.accountId) return;
        const count = result?.observedCount;
        if (result?.status === "succeeded" && Number.isSafeInteger(count) && count >= 0)
          notify(`读取完成，共 ${count} 条。`);
        else notify(result?.message || "读取未完成，请从任务记录查看进度。", true);
        return result;
      } finally {
        dispatchedJobs.delete(key);
        render();
      }
      return;
    }
  }
  if (!reconcile && job.transport === "browser" && ["reply-comment", "comment-video"].includes(job.browserAction)) {
    const host = await getHost();
    if (host.hostCapabilities?.experimental?.["ai.ipollo/direct-reply"] === true) {
      notify("正在核对账号，请确认要发送的内容…");
      const result = await hostRequest("ui/native-reply", { accountId: job.accountId, jobId: job.id });
      await refresh();
      if (model.accountId !== job.accountId) return result;
      if (["succeeded", "replied"].includes(result?.status)) notify("评论已发送。");
      else if (result?.status === "waiting_approval") notify("本次未确认发送，可以从任务记录继续。");
      else notify(result?.message || "评论未取得回执，请查看任务记录。", true);
      return result;
    }
  }
  await sendAI(
    reconcile
      ? "帮我核对这条抖音任务的结果。"
      : `帮我${jobNames[job.browserAction || job.kind] || "处理这条抖音任务"}。`,
    {
      action: reconcile ? "reconcile-job" : "execute-job",
      accountId: job.accountId,
      jobId: job.id,
    },
    !reconcile && job.browserAction === "publish-draft",
  );
  dispatchedJobs.add(key);
}
async function resumeJob(job) {
  const field = readFields[job.browserAction];
  if (isBrowserRead(job) && field && job.accountId === model.accountId) {
    const { count, keyword, itemId, ownVideo } = job.payload;
    model.readJobs[field] = job.id;
    if (field === "search") {
      model.keyword = keyword;
      model.deviceId = "";
      model.search = [];
      model.queries.search = { accountId: job.accountId, count, keyword };
    } else if (field === "comments") {
      model.commentItem = itemId;
      model.commentUrl = /^https:\/\/www\.douyin\.com\/video\/\d+$/.test(job.targetUrl)
        ? job.targetUrl : "";
      if (!model.commentUrl && /^\d+$/.test(itemId)) model.commentUrl = `https://www.douyin.com/video/${itemId}`;
      model.ownVideo = ownVideo === true;
      model.comments = [];
      model.queries.comments = { accountId: job.accountId, count, itemId,
        targetUrl: model.commentUrl || undefined, ownVideo: model.ownVideo };
    }
    delete model.pages[field];
  }
  await executeJob(job);
}
async function perform(name, args) {
  if (
    !capability(
      {
        "list-videos": "listVideos",
        "video-data": "videoData",
        "list-comments": "comments",
        "search-videos": "searchVideos",
        "publish-draft": "publish",
      }[name] || "comments",
    ).available
  )
    throw new Error("当前账号无法使用该功能，请在账号管理中登录或检查授权。");
  const result = await action(name, args);
  const field = readFields[name];
  if (result.browserTask && field && model.accountId === args.accountId) model.readJobs[field] = result.job.id;
  await refresh();
  if (result.browserTask && result.job.status === "pending") {
    try {
      const executed = await executeJob(result.job);
      if (isBrowserRead(result.job) && executed?.status)
        result.job.status = executed.status;
    } catch (error) {
      notify(`${error.message} 可从任务记录继续。`, true);
    }
  }
  return result;
}
async function externalWrite(name, args, key) {
  const entry = (operations[key] ||= {
    operationKey: crypto.randomUUID(),
    status: "ready",
  });
  if (lockedStatuses.includes(entry.status))
    throw new Error("这项操作已提交或待核对，请查看任务记录。");
  entry.status = "pending";
  rememberOperations();
  try {
    const result = await perform(name, {
      ...args,
      operationKey: entry.operationKey,
    });
    entry.status = result.job?.status || "succeeded";
    rememberOperations();
    if (!result.browserTask && result.job)
      notify(
        result.job.message,
        ["failed", "uncertain"].includes(result.job.status),
      );
    return result;
  } catch (error) {
    entry.status =
      error.code === "NETWORK" || error.code === "UNCERTAIN"
        ? "uncertain"
        : "failed";
    rememberOperations();
    throw error;
  }
}
async function load(field, more = false) {
  const page = model.pages[field],
    args = {
      accountId: requireAccount(),
      count: 20,
      ...(more ? { cursor: page?.cursor } : {}),
    };
  let name;
  if (field === "videos") name = "list-videos";
  if (field === "search") {
    name = "search-videos";
    Object.assign(args, {
      keyword: model.keyword.trim(),
      deviceId: model.deviceId.trim() || undefined,
      ...(more ? { searchId: page?.search_id || page?.searchId } : {}),
    });
  }
  if (field === "comments") {
    name = "list-comments";
    Object.assign(args, {
      itemId: model.commentItem.trim(),
      targetUrl: model.commentUrl.trim() || undefined,
      ownVideo: model.ownVideo,
    });
  }
  if (more) {
    const cursor = args.cursor;
    Object.assign(args, model.queries[field], { cursor });
  } else model.queries[field] = { ...args, cursor: undefined };
  if (field === "search" && !args.keyword)
    throw new Error("请输入搜索关键词。");
  if (field === "comments" && !args.itemId)
    throw new Error("请输入作品 ID 或作品链接。");
  delete model.readJobs[field];
  if (!more && field !== "videos") {
    model[field] = [];
    delete model.pages[field];
  }
  const result = await perform(name, args);
  if (model.accountId !== args.accountId) return result;
  if (!result.browserTask) {
    const merged = new Map();
    for (const item of [
      ...(more ? model[field] : []),
      ...(result.list || []),
    ]) {
      const id =
        field === "comments"
          ? item.comment_id || item.commentId
          : videoId(item);
      merged.set(id || item, item);
    }
    model[field] = [...merged.values()];
    model.pages[field] = result;
    notify(result.list?.length ? "读取完成。" : "没有读取到结果。");
  } else if (field === "videos" && result.job.status === "succeeded") {
    delete model.pages.videos;
  }
  return result;
}

async function syncVideoData() {
  const accountId = requireAccount();
  const list = await load("videos");
  if (model.accountId !== accountId || (list.browserTask && list.job.status !== "succeeded")) return;
  const itemIds = [...new Set(model.videos.map(videoId).filter(Boolean))].slice(0, 20);
  if (!itemIds.length) return;
  if (!capability("videoData").available) {
    notify(capability("videoData").reason || "作品已同步，当前账号未提供作品详情指标。", true);
    return;
  }
  const result = await perform("video-data", { accountId, itemIds });
  if (model.accountId !== accountId || (result.browserTask && result.job.status !== "succeeded")) return;
  if (!result.browserTask) {
    const details = new Map((result.list || []).map(item => [videoId(item), item]));
    model.videos = model.videos.map(item => mergeMetrics(item, details.get(videoId(item))));
  }
  const measured = model.videos.filter(item => itemIds.includes(videoId(item)) &&
    metricDisplay(metricValue(item, "play_count")) !== "—").length;
  notify(`读取完成，${itemIds.length} 条作品中有 ${measured} 条显示播放量。`);
}
const coverTypes = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
async function upload(file, isCover = false) {
  if (!file) return;
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const contentType = isCover ? coverTypes[extension] : extension === "mp4" ? "video/mp4" : null;
  if (!contentType || file.size > (isCover ? 10 : 128) * 1024 * 1024)
    throw new Error(isCover ? "请选择不超过 10 MiB 的 PNG / JPG / WebP 封面。" : "请选择不超过 128 MiB 的 MP4 视频。");
  const { asset } = await request("/api/media", {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      "X-File-Name": encodeURIComponent(file.name),
    },
    body: file,
  });
  editDraft(isCover ? "previewCoverId" : "assetId", asset.id);
  await saveDraft();
  await refresh();
  notify(isCover ? "预览封面已保存到草稿。" : "视频已上传并保存到草稿。");
}
function Accounts() {
  return h(
    ui.Dialog,
    {
      open: model.accountsOpen,
      onOpenChange: (open) => {
        model.accountsOpen = open;
        render();
      },
    },
    h(
      ui.DialogContent,
      { className: "dialog-content", closeLabel: "关闭账号管理" },
      h(
        ui.DialogHeader,
        null,
        h(ui.DialogTitle, null, "账号管理"),
        h(
          ui.DialogDescription,
          null,
          "扫码登录后，账号会自动连接。",
        ),
      ),
      model.notice &&
        h(
          ui.Alert,
          { variant: model.notice.error ? "destructive" : "default" },
          h(ui.AlertDescription, null, model.notice.message),
        ),
      h(
        ui.Button,
        {
          id: "connect-browser",
          disabled: pending.size > 0,
          onClick: () => run("connect", () => connect()),
        },
        h(ui.Icon, { name: "Plus" }),
        pending.has("connect") ? "等待扫码…" : "扫码添加账号",
      ),
      h(
        "div",
        { className: "stack compact" },
        ...model.data.accounts.map((item) =>
          h(
            "article",
            { key: item.id, className: "record account-row" },
            h(
              "div",
              { className: "record-head" },
              h(
                "div",
                null,
                h("strong", null, item.nickname || "等待登录"),
                h(
                  "p",
                  { className: "caption" },
                  item.webIdentity || item.openId || null,
                ),
              ),
              h(
                ui.Badge,
                {
                  variant:
                    item.webIdentity || item.connection !== "browser"
                      ? "success"
                      : "warning",
                },
                item.webIdentity || item.connection !== "browser"
                  ? "已连接"
                  : "待登录",
              ),
            ),
            h(
              "div",
              { className: "actions" },
              h(
                ui.Button,
                {
                  variant: "outline",
                  size: "sm",
                  disabled: pending.size > 0,
                  onClick: () => run("connect", () => connect(item.id)),
                },
                item.webIdentity ? "检查登录" : "继续登录",
              ),
              nativeCreatorBrowser && item.browserProfileId && item.webIdentity &&
                h(ui.Button, {
                  variant: "outline", size: "sm", disabled: pending.size > 0,
                  onClick: () => run("connect", () => openCreatorBrowser(item)),
                }, "打开创作者后台"),
              !window.ipolloPortedHost && item.connection === "browser" &&
                h(
                  ui.Button,
                  {
                    variant: "ghost",
                    size: "sm",
                    disabled: pending.size > 0,
                    onClick: () =>
                      run("ai", () =>
                        sendAI("识别当前登录的抖音账号。", {
                          action: "account-check",
                          accountId: item.id,
                        }),
                      ),
                  },
                  "已登录，识别账号",
                ),
            ),
          ),
        ),
      ),
      h(
        ui.Collapsible,
        {
          open: model.settingsOpen,
          onOpenChange: (open) => {
            model.settingsOpen = open;
            render();
          },
        },
        h(
          ui.CollapsibleTrigger,
          { render: h(ui.Button, { variant: "ghost", size: "sm" }) },
          "开放平台 API 设置",
        ),
        h(
          ui.CollapsibleContent,
          { className: "stack" },
          h(
            "p",
            { className: "caption" },
            "已有获批应用可使用 API；普通网页登录无需配置。",
          ),
          h(
            "form",
            {
              className: "stack",
              onSubmit: (event) => {
                event.preventDefault();
                void run("settings", async () => {
                  await request("/api/settings", {
                    method: "POST",
                    body: JSON.stringify({
                      ...model.data.settings,
                      scopes: model.data.settings.scopes?.join(","),
                      ...model.settings,
                    }),
                  });
                  model.settings.clientSecret = "";
                  await refresh();
                  notify("API 配置已保存。");
                });
              },
            },
            ...[
              ["clientKey", "Client Key", "text"],
              ["clientSecret", "Client Secret", "password"],
              ["redirectUri", "HTTPS 回调地址", "url"],
              ["scopes", "已获批权限 scopes", "text"],
            ].map(([key, label, type]) =>
              h(
                ui.Field,
                { key },
                h(ui.FieldLabel, { htmlFor: key }, label),
                h(ui.Input, {
                  id: key,
                  type,
                  value:
                    model.settings[key] ??
                    (key === "scopes"
                      ? model.data.settings.scopes?.join(",")
                      : model.data.settings[key]) ??
                    "",
                  required:
                    key !== "clientSecret" ||
                    !model.data.settings.secretConfigured,
                  autoComplete: "off",
                  onChange: (event) => {
                    model.settings[key] = event.target.value;
                    render();
                  },
                }),
              ),
            ),
            h(
              ui.Button,
              {
                type: "submit",
                variant: "outline",
                disabled: pending.has("settings"),
              },
              "保存配置",
            ),
          ),
          h(
            ui.Button,
            {
              variant: "outline",
              disabled:
                !model.data.settings.secretConfigured || pending.size > 0,
              onClick: () =>
                run("authorize", async () =>
                  openTarget(await action("start-authorization")),
                ),
            },
            "发起官方授权",
          ),
          h(
            "form",
            {
              className: "stack compact",
              onSubmit: (event) => {
                event.preventDefault();
                void run("authorize", async () => {
                  const result = await action("finish-authorization", {
                    callbackUrl: model.callbackUrl,
                  });
                  model.callbackUrl = "";
                  await selectAccount(result.account.id);
                  await refresh();
                  notify("官方授权已完成。");
                });
              },
            },
            h(
              ui.Field,
              null,
              h(ui.FieldLabel, { htmlFor: "callback-url" }, "授权回调完整地址"),
              h(ui.Input, {
                id: "callback-url",
                type: "url",
                required: true,
                value: model.callbackUrl,
                onChange: (event) => {
                  model.callbackUrl = event.target.value;
                  render();
                },
              }),
            ),
            h(
              ui.Button,
              {
                type: "submit",
                variant: "outline",
                disabled: !model.callbackUrl || pending.size > 0,
              },
              "完成授权",
            ),
          ),
        ),
      ),
    ),
  );
}
function DraftMediaPreview({ video, cover }) {
  const [failed, setFailed] = ui.React.useState(false);
  if (failed) return h("p", { className: "caption", role: "status" }, "素材无法预览，请重新选择或导入。");
  if (video) return h("video", { controls: true, playsInline: true, preload: "metadata", src: video, poster: cover,
    "aria-label": "视频预览", onError: () => setFailed(true) });
  if (cover) return h("img", { src: cover, alt: "预览封面", onError: () => setFailed(true) });
  return h(ui.Icon, { name: "Play", size: "l" });
}

function Studio() {
  const draft = model.draft,
    asset = model.data.assets.find((item) => item.id === draft.assetId),
    cover = model.data.assets.find((item) => item.id === draft.previewCoverId),
    immutable = draftLocked(),
    busy =
      pending.has("draft") ||
      pending.has("publish") ||
      pending.has("upload") ||
      pending.has("ai"),
    locked = !account() || immutable || busy;
  const publishCapability = capability("publish");
  let publishHint = "";
  if (!immutable) {
    if (!account()) publishHint = "请先在账号管理中连接抖音账号";
    else if (!draft.assetId) publishHint = "请先上传或选择要发布的 MP4 视频";
    else if (!draft.text?.trim()) publishHint = "请先填写视频文案";
    else if (!publishCapability.available) publishHint = publishCapability.reason;
  }
  return h(
    "div",
    { className: "workspace" },
    h(
      "form",
      {
        className: "panel stack",
        id: "draft-form",
        onSubmit: (event) => {
          event.preventDefault();
          void run("draft", async () => {
            await saveDraft();
            notify("草稿已保存。");
          });
        },
      },
      h(
        "div",
        { className: "section-head" },
        h(
          "div",
          null,
          h("h2", null, "作品草稿"),
          h(
            "p",
            { className: "caption" },
            draft.status === "failed"
              ? "上次发布失败，可另存草稿后重试"
              : immutable
                ? "此草稿已提交，请查看任务结果或新建草稿"
                : model.dirty
                ? "有未保存的修改"
                : draft.id
                  ? "已保存到本地"
                  : "准备内容，核对账号和作品后发布",
          ),
        ),
        h(
          ui.Button,
          {
            variant: "ghost",
            size: "sm",
            disabled: !account() || busy,
            onClick: () =>
              run("draft", async () => {
                if (model.dirty && !immutable) await saveDraft();
                model.draft = {};
                model.dirty = true;
                render();
              }),
          },
          h(ui.Icon, { name: "Plus" }),
          "新建草稿",
        ),
      ),
      h(
        ui.Field,
        null,
        h(ui.FieldLabel, { htmlFor: "draft-title" }, "草稿名称"),
        h(ui.Input, {
          id: "draft-title",
          value: draft.title || "",
          maxLength: 100,
          disabled: locked,
          placeholder: "用于区分本地草稿",
          onChange: (event) => editDraft("title", event.target.value),
        }),
      ),
      h(
        ui.Field,
        null,
        h(ui.FieldLabel, { htmlFor: "draft-text" }, "视频文案"),
        h(ui.Textarea, {
          id: "draft-text",
          value: draft.text || "",
          rows: 6,
          maxLength: 1000,
          disabled: locked,
          placeholder: "写下这条视频要表达的内容",
          onChange: (event) => editDraft("text", event.target.value),
        }),
      ),
      h(
        ui.Field,
        null,
        h(ui.FieldLabel, { htmlFor: "draft-asset" }, "视频"),
        h(
          ui.Select,
          {
            value: draft.assetId || "",
            disabled: locked,
            onValueChange: (value) => editDraft("assetId", value),
          },
          h(
            ui.SelectTrigger,
            {
              id: "draft-asset",
              className: "full-width",
              "aria-label": "选择视频",
            },
            h(ui.SelectValue, null, asset?.name || "选择视频"),
          ),
          h(
            ui.SelectContent,
            null,
            h(ui.SelectItem, { value: "" }, "不选择视频"),
            ...model.data.assets.filter((item) => item.kind !== "image").map((item) =>
              h(ui.SelectItem, { key: item.id, value: item.id }, item.name),
            ),
          ),
        ),
        h(
          "div",
          { className: "actions" },
          h(
            ui.Button,
            {
              variant: "outline",
              size: "sm",
              disabled: locked || !account(),
              onClick: () => document.getElementById("file-video").click(),
            },
            h(ui.Icon, { name: "Upload" }),
            "上传视频",
          ),
          h("span", { className: "caption" }, "MP4 · 最大 128 MiB"),
        ),
        h("input", {
          id: "file-video",
          type: "file",
          className: "file-input",
          accept: ".mp4",
          onChange: (event) => {
            const file = event.target.files[0];
            event.target.value = "";
            void run("upload", () => upload(file));
          },
        }),
      ),
      h(
        ui.Field,
        null,
        h(ui.FieldLabel, { htmlFor: "draft-preview-cover" }, "预览封面"),
        h(
          ui.Select,
          {
            value: draft.previewCoverId || "",
            disabled: locked,
            onValueChange: (value) => editDraft("previewCoverId", value),
          },
          h(ui.SelectTrigger, { id: "draft-preview-cover", className: "full-width", "aria-label": "选择预览封面" },
            h(ui.SelectValue, null, cover?.name || "不选择封面")),
          h(
            ui.SelectContent,
            null,
            h(ui.SelectItem, { value: "" }, "不选择封面"),
            ...model.data.assets.filter((item) => item.kind === "image").map((item) =>
              h(ui.SelectItem, { key: item.id, value: item.id }, item.name),
            ),
          ),
        ),
        h("div", { className: "actions" },
          h(ui.Button, {
            variant: "outline", size: "sm", disabled: locked,
            onClick: () => document.getElementById("file-preview-cover").click(),
          }, h(ui.Icon, { name: "Upload" }), "上传封面"),
          h("span", { className: "caption" }, "PNG / JPG / WebP · 最大 10 MiB"),
        ),
        h("input", {
          id: "file-preview-cover", type: "file", className: "file-input", accept: ".png,.jpg,.jpeg,.webp",
          onChange: (event) => {
            const file = event.target.files[0];
            event.target.value = "";
            void run("upload", () => upload(file, true));
          },
        }),
      ),
      h(
        ui.Collapsible,
        null,
        h(
          ui.CollapsibleTrigger,
          { render: h(ui.Button, { variant: "ghost", size: "sm" }) },
          "从工作区导入素材",
        ),
        h(
          ui.CollapsibleContent,
          { className: "stack compact" },
          h(
            ui.Field,
            null,
            h(ui.FieldLabel, { htmlFor: "source-path" }, "素材路径"),
            h(ui.Input, {
              id: "source-path",
              value: model.sourcePath,
              placeholder: "当前工作区里的视频或图片路径",
              onChange: (event) => {
                model.sourcePath = event.target.value;
                render();
              },
            }),
          ),
          h(
            ui.Button,
            {
              variant: "outline",
              disabled: !model.sourcePath.trim() || locked || !account(),
              onClick: () =>
                run("upload", async () => {
                  const { asset: imported } = await action("import-media", {
                    sourcePath: model.sourcePath.trim(),
                  });
                  editDraft(imported.kind === "image" ? "previewCoverId" : "assetId", imported.id);
                  await saveDraft();
                  model.sourcePath = "";
                  await refresh();
                  notify("素材已导入。");
                }),
            },
            "导入素材",
          ),
        ),
      ),
      publishHint
        ? h("p", { id: "publish-hint", className: "caption" }, publishHint)
        : null,
      h(
        "div",
        { className: "actions spread" },
        h(
          "div",
          { className: "actions" },
          h(
            ui.Button,
            {
              type: "submit",
              variant: "outline",
              disabled: locked || !account(),
            },
            h(ui.Icon, { name: "Save" }),
            "保存草稿",
          ),
          draft.status === "failed"
            ? h(
                ui.Button,
                {
                  variant: "outline",
                  disabled: busy || !account(),
                  onClick: () => run("draft", async () => {
                    await saveDraft(true);
                    notify("已另存草稿，可以核对内容后重新发布。");
                  }),
                },
                "另存草稿后重试",
              )
            : null,
          h(
            ui.Button,
            {
              variant: "outline",
              disabled: locked || pending.has("ai") || !account(),
              onClick: () =>
                run("ai", async () => {
                  const saved = await saveDraft();
                  await sendAI("为当前抖音草稿起草文案。", {
                    action: "draft-copy",
                    accountId: saved.accountId,
                    draftId: saved.id,
                  });
                }),
            },
            "AI 起草",
          ),
        ),
        h(
          ui.Button,
          {
            disabled: locked || Boolean(publishHint) || !publishCapability.available,
            "aria-describedby": publishHint ? "publish-hint" : undefined,
            onClick: () =>
              run("publish", async () => {
                const saved = await saveDraft();
                await sendAI("帮我发布这条抖音草稿，并核对平台回执。", {
                  action: "publish-draft",
                  accountId: saved.accountId,
                  draftId: saved.id,
                  operationKey: `publish:${saved.id}`,
                }, true);
              }),
          },
          h(ui.Icon, { name: "Send" }),
          pending.has("publish") ? "正在处理…" : "发布作品",
        ),
      ),
    ),
    h(
      "aside",
      { className: "stack" },
      h(
        "section",
        { className: "panel stack" },
        h("h2", null, "内容预览"),
        h(
          "div",
          { className: "preview" },
          h(DraftMediaPreview, {
            key: [asset?.previewUrl, cover?.previewUrl].join("|"),
            video: asset?.previewUrl,
            cover: cover?.previewUrl,
          }),
          h("strong", null, draft.title || "未命名草稿"),
          h(
            "p",
            { className: "preview-copy" },
            draft.text || "文案将在这里显示",
          ),
          h("p", { className: "caption" }, asset?.name || "尚未选择视频"),
        ),
      ),
      h(
        "section",
        { className: "panel stack compact" },
        h("h2", null, "最近草稿"),
        items("drafts").length
          ? items("drafts")
              .slice(0, 5)
              .map((item) =>
                h(
                  "div",
                  { key: item.id, className: "record" },
                  h(
                    ui.Button,
                    {
                      variant: "ghost",
                      className: "long-copy",
                      disabled: busy,
                      onClick: () =>
                        run("draft", async () => {
                          if (model.dirty && !immutable) await saveDraft();
                          model.draft = item;
                          model.dirty = false;
                          render();
                        }),
                    },
                    item.title || "未命名草稿",
                  ),
                  h("p", { className: "caption" }, date(item.updatedAt)),
                ),
              )
          : h("p", { className: "caption" }, "保存后可在这里继续编辑"),
      ),
    ),
  );
}
const videoId = (item) => item.item_id || item.itemId || item.id || item.link;
function openWorkComments(item, own) {
  return run("comment-selection", async () => {
    model.commentItem = videoId(item);
    model.commentUrl = item.link || "";
    model.ownVideo = own;
    model.comments = [];
    model.view = "comments";
    render();
  });
}
const metricFields = [
  ["play_count", "播放"],
  ["digg_count", "点赞"],
  ["comment_count", "评论"],
  ["share_count", "分享"],
];
const metricValue = (item, key) => item.statistics?.[key] ?? item[key];
function mergeMetrics(item, detail) {
  if (!detail) return item;
  const statistics = { ...item.statistics };
  for (const [key] of metricFields) {
    const value = metricValue(detail, key);
    if (value != null && value !== "") statistics[key] = value;
  }
  return { ...item, statistics };
}
const metricNumber = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const digits = value.trim().replaceAll(",", "");
  return /^\d+(\.\d+)?$/.test(digits) && Number.isFinite(Number(digits))
    ? Number(digits)
    : null;
};
const metricDisplay = (value) => {
  const count = metricNumber(value);
  if (count !== null) return count.toLocaleString();
  return typeof value === "string" && /^\d[\d,.]*\s*[万亿kK]$/.test(value.trim()) ? value.trim() : "—";
};
function VideoActions({ item, own }) {
  const id = videoId(item);
  const key = `${own ? "own" : "search"}:${id}`;
  const reply = model.videoComments[key] || "";
  return h("div", { className: "stack compact" },
    h(
      "div",
      { className: "actions" },
      item.link &&
        h(
          ui.Button,
          {
            variant: "ghost",
            size: "sm",
            onClick: () =>
              run(`open:${id}`, () => openTarget({ url: item.link })),
          },
          "打开作品",
          h(ui.Icon, { name: "ExternalLink" }),
        ),
      h(
        ui.Button,
        {
          variant: "outline",
          size: "sm",
          disabled: !id || pending.has("comments"),
          onClick: () => openWorkComments(item, own),
        },
        "查看评论",
      ),
      own &&
        capability("videoData").available &&
        h(
          ui.Button,
          {
            variant: "outline",
            size: "sm",
            disabled: pending.has(`data:${id}`),
            onClick: () =>
              run(`data:${id}`, async () => {
                const result = await perform("video-data", {
                  accountId: requireAccount(),
                  itemIds: [id],
                });
                if (!result.browserTask) {
                  const detail = result.list?.[0];
                  if (detail) {
                    model.videos = model.videos.map(value =>
                      videoId(value) === id ? mergeMetrics(value, detail) : value);

                  }
                }
                render();
              }),
          },
          "读取数据",
        ),
    ),
    item.link &&
      h(
        ui.Collapsible,
        null,
        h(
          ui.CollapsibleTrigger,
          { render: h(ui.Button, { variant: "ghost", size: "sm" }) },
          "发表评论",
        ),
        h(
          ui.CollapsibleContent,
          { className: "stack compact" },
          h(ui.Textarea, {
            "aria-label": `评论 ${item.title || "作品"}`,
            rows: 2,
            maxLength: 300,
            value: reply,
            placeholder: "输入针对这条作品的评论",
            onChange: (event) => {
              model.videoComments[key] = event.target.value;
              render();
            },
          }),
          h(
            ui.Button,
            {
              variant: "outline",
              size: "sm",
              disabled: !reply.trim() || pending.has(`comment:${id}`),
              onClick: () =>
                run(`comment:${id}`, async () => {
                  await getHost();
                  await externalWrite(
                    "comment-video",
                    {
                      accountId: requireAccount(),
                      targetUrl: item.link,
                      content: reply.trim(),
                    },
                    JSON.stringify([
                      "comment-video",
                      model.accountId,
                      item.link,
                      reply.trim(),
                    ]),
                  );
                  model.view = "jobs";
                }),
            },
            "发送评论",
          ),
        ),
      ),
  );
}
function VideoRecords({ list, own }) {
  return list.length
    ? list.map((item) => {
        const id = videoId(item),
          key = `${own ? "own" : "search"}:${id}`;
        return h(
          "article",
          { key, className: "record stack compact" },
          h("strong", null, item.title || item.text || "作品"),
          item.nickname && h("p", { className: "caption" }, item.nickname),
          h(
            "p",
            { className: "caption" },
            date(item.create_time || item.createdAt),
          ),
          h(
            "p",
            { className: "caption" },
            metricFields
              .filter(([field]) => metricDisplay(metricValue(item, field)) !== "—")
              .map(([field, label]) => `${label} ${metricDisplay(metricValue(item, field))}`)
              .join(" · ") || "暂无可见指标",
          ),
          h(VideoActions, { item, own }),
        );
      })
    : h(
        "div",
        { className: "empty" },
        h(ui.Icon, { name: "Play", size: "l" }),
        h("p", null, "暂无结果，读取完成后会自动显示。"),
      );
}
function Videos() {
  const videos = model.videos;
  const synchronizedAt = items("jobs").find(job => job.status === "succeeded" && job.browserAction === "list-videos")?.finishedAt;
  const listCapability = capability("listVideos");
  const syncing = pending.has("videos");
  return h("section", { className: "stack social-overview", "aria-labelledby": "works-overview-title" },
    h("header", { className: "section-head social-overview-head" },
      h("div", null,
        h("h2", { id: "works-overview-title" }, "作品数据"),
        h("p", { className: "caption" }, synchronizedAt ? `最近同步 ${date(synchronizedAt)}` : "同步当前账号的作品和可见指标"),
      ),
      h("div", { className: "actions" },
        h(ui.Button, {
          variant: "outline",
          disabled: !account() || !listCapability.available || syncing,
          title: listCapability.available ? undefined : listCapability.reason,
          onClick: () => run("videos", syncVideoData),
        }, h(ui.Icon, { name: "RefreshCw" }), syncing ? "同步中…" : "同步作品和数据"),
        h(ui.Button, {
          variant: "outline",
          disabled: !videos.length || syncing || pending.has("ai"),
          onClick: () => run("ai", () =>
            sendAI("根据当前抖音账号已同步的指标复盘作品，指出数据缺口并给出改进建议。", {
              action: "review",
              accountId: requireAccount(),
              observations: videos.slice(0, 100).map(item => ({
                title: String(item.title || item.text || "作品").slice(0, 200),
                statistics: Object.fromEntries(metricFields.map(([key]) => [key, metricValue(item, key) ?? null])),
              })),
            })),
        }, "AI 复盘"),
      ),
    ),
    h("section", { className: "panel social-overview-panel", "aria-labelledby": "works-summary-title" },
      h("h3", { id: "works-summary-title" }, "整体数据"),
      h("div", { className: "metrics" },
        h("div", { className: "metric" },
          h("span", { className: "caption" }, "已同步作品"),
          h("strong", null, synchronizedAt || model.pages.videos || videos.length ? videos.length.toLocaleString() : "—"),
        ),
        ...metricFields.map(([key, label]) => {
          const known = videos.map(item => metricNumber(metricValue(item, key))).filter(Number.isFinite);
          return h("div", { key, className: "metric" },
            h("span", { className: "caption" }, label),
            h("strong", null, known.length ? known.reduce((sum, value) => sum + value, 0).toLocaleString() : "—"),
            h("p", { className: "caption" }, `${known.length} / ${videos.length} 条可汇总`),
          );
        }),
      ),
    ),
    h("section", { className: "panel social-overview-panel", "aria-labelledby": "works-list-title" },
      h("h3", { id: "works-list-title" }, "作品列表"),
      h("div", { className: "table-scroll social-overview-table", role: "region", tabIndex: 0, "aria-label": "作品指标" },
        h(ui.Table, null,
          h(ui.TableHeader, null, h(ui.TableRow, null,
            ...["作品", ...metricFields.map(([, label]) => label), "操作"].map(label => h(ui.TableHead, { key: label }, label)),
          )),
          h(ui.TableBody, null,
            ...videos.map(item => h(ui.TableRow, { key: videoId(item) },
              h(ui.TableCell, { className: "social-work-title" },
                h("strong", null, item.title || item.text || "作品"),
                (item.create_time || item.createdAt) && h("p", { className: "caption" }, date(item.create_time || item.createdAt)),
              ),
              ...metricFields.map(([key]) => h(ui.TableCell, { key }, metricDisplay(metricValue(item, key)))),
              h(ui.TableCell, { className: "social-work-controls" }, h(VideoActions, { item, own: true })),
            )),
            !videos.length && h(ui.TableRow, null,
              h(ui.TableCell, { colSpan: metricFields.length + 2 }, synchronizedAt ? "当前同步范围内没有作品。" : "同步后可查看作品和指标。"),
            ),
          ),
        ),
      ),
      model.pages.videos?.has_more && h(ui.Button, {
        variant: "outline",
        disabled: syncing,
        onClick: () => run("videos", () => load("videos", true)),
      }, "加载更多"),
    ),
  );
}
function Comments() {
  const commentText = (item) => item.content || item.text || "";
  const commentAuthor = (item) => item.nickname || item.user?.nickname || "";
  return h(
    "section",
    { className: "panel stack" },
    h("h2", null, "作品评论"),
    h(
      "form",
      {
        className: "stack",
        onSubmit: (event) => {
          event.preventDefault();
          void run("comments", () => load("comments"));
        },
      },
      h(
        "div",
        { className: "form-row" },
        h(
          ui.Field,
          null,
          h(ui.FieldLabel, { htmlFor: "comment-item" }, "作品 ID 或链接"),
          h(ui.Input, {
            id: "comment-item",
            required: true,
            disabled: pending.has("comments"),
            value: model.commentItem,
            onChange: (event) => {
              model.commentItem = event.target.value;
              model.commentUrl = event.target.value.startsWith("https://")
                ? event.target.value
                : "";
              model.comments = [];
              delete model.pages.comments;
              delete model.readJobs.comments;
              render();
            },
          }),
        ),
        h(
          ui.Field,
          null,
          h(ui.FieldLabel, null, "作品来源"),
          h(
            ui.Select,
            {
              value: model.ownVideo ? "own" : "public",
              disabled: pending.has("comments"),
              onValueChange: (value) => {
                model.ownVideo = value === "own";
                model.comments = [];
                delete model.pages.comments;
                delete model.readJobs.comments;
                render();
              },
            },
            h(
              ui.SelectTrigger,
              { "aria-label": "作品来源" },
              h(
                ui.SelectValue,
                null,
                model.ownVideo ? "自己的作品" : "公开作品",
              ),
            ),
            h(
              ui.SelectContent,
              null,
              h(ui.SelectItem, { value: "own" }, "自己的作品"),
              h(ui.SelectItem, { value: "public" }, "公开作品"),
            ),
          ),
        ),
      ),
      h(
        "div",
        { className: "actions" },
        h(
          ui.Button,
          {
            type: "submit",
            variant: "outline",
            disabled:
              !model.commentItem.trim() ||
              !account() ||
              pending.has("comments"),
          },
          pending.has("comments") ? "同步中…" : "同步评论",
        ),
      ),
    ),
    model.comments.length
      ? model.comments.map((item, index) => {
          const target = model.queries.comments,
            id = item.comment_id || item.commentId || item.id,
            body = commentText(item),
            author = commentAuthor(item),
            browserReply = capability("comments").transport === "browser" || (!target?.ownVideo && target?.targetUrl),
            exactTarget = author && body && (target?.targetUrl || /^\d+$/.test(target?.itemId || "")),
            uniqueTarget = exactTarget && !model.comments.some((other) => other !== item && commentText(other) === body && commentAuthor(other) === author),
            canReply = target && (browserReply ? uniqueTarget : id),
            key = id || JSON.stringify([target?.itemId, author, body]),
            reply = model.replies[key] || "";
          return h(
            "article",
            { key: id || `${key}:${index}`, className: "record stack compact" },
            h("strong", null, author || "用户"),
            h("p", { className: "record-body" }, body),
            canReply &&
              h(ui.Textarea, {
                "aria-label": `回复 ${author || "用户"}`,
                rows: 2,
                maxLength: 300,
                value: reply,
                placeholder: "输入针对这条评论的回复",
                onChange: (event) => {
                  model.replies[key] = event.target.value;
                  render();
                },
              }),
            canReply &&
              h(
                "div",
                { className: "actions" },
                h(
                  ui.Button,
                  {
                    variant: "outline",
                    size: "sm",
                    disabled: !reply.trim() || pending.has(`reply:${key}`),
                    onClick: () =>
                      run(`reply:${key}`, async () => {
                        await getHost();
                        await externalWrite(
                          "reply-comment",
                          {
                            accountId: requireAccount(),
                            itemId: target.itemId,
                            commentId: id || undefined,
                            content: reply.trim(),
                            targetUrl: target.targetUrl,
                            ownVideo: target.ownVideo,
                            targetComment: body || undefined,
                            targetAuthor: author || undefined,
                          },
                          JSON.stringify([
                            "reply",
                            model.accountId,
                            target.itemId,
                            key,
                            reply.trim(),
                          ]),
                        );
                      }),
                  },
                  "发送回复",
                ),
              ),
          );
        })
      : h(
          "div",
          { className: "empty" },
          h("p", null, "选择作品或粘贴链接后读取评论。"),
        ),
    model.pages.comments?.has_more &&
      h(
        ui.Button,
        {
          variant: "outline",
          disabled: pending.has("comments"),
          onClick: () => run("comments", () => load("comments", true)),
        },
        "加载更多",
      ),
  );
}
function PlatformSearch() {
  return h(
    "section",
    { className: "panel stack" },
    h("h2", null, "搜索平台作品"),
    h(
      "form",
      {
        className: "stack",
        onSubmit: (event) => {
          event.preventDefault();
          void run("search", () => load("search"));
        },
      },
      h(
        ui.Field,
        null,
        h(ui.FieldLabel, { htmlFor: "search-keyword" }, "关键词"),
        h(ui.Input, {
          id: "search-keyword",
          required: true,
          maxLength: 100,
          value: model.keyword,
          placeholder: "搜索感兴趣的话题或作品",
          onChange: (event) => {
            model.keyword = event.target.value;
            render();
          },
        }),
      ),
      model.data.settings.secretConfigured &&
        h(
          ui.Collapsible,
          null,
          h(
            ui.CollapsibleTrigger,
            { render: h(ui.Button, { variant: "ghost", size: "sm" }) },
            "API 搜索参数",
          ),
          h(
            ui.CollapsibleContent,
            null,
            h(ui.Input, {
              "aria-label": "设备标识",
              value: model.deviceId,
              placeholder: "设备标识（选填，留空使用网页登录）",
              onChange: (event) => {
                model.deviceId = event.target.value;
                render();
              },
            }),
          ),
        ),
      h(
        "div",
        { className: "actions" },
        h(
          ui.Button,
          {
            type: "submit",
            disabled:
              !model.keyword.trim() || !account() || pending.has("search"),
          },
          h(ui.Icon, { name: "Search" }),
          pending.has("search") ? "正在搜索…" : "搜索作品",
        ),
      ),
    ),
    h(VideoRecords, { list: model.search, own: false }),
    model.pages.search?.has_more &&
      h(
        ui.Button,
        {
          variant: "outline",
          disabled: pending.has("search"),
          onClick: () => run("search", () => load("search", true)),
        },
        "加载更多",
      ),
  );
}
function Jobs() {
  return h(
    "section",
    { className: "panel" },
    h(
      "div",
      { className: "section-head" },
      h("h2", null, "任务记录"),
      h("span", { className: "caption" }, "状态自动同步"),
    ),
    items("jobs").length
      ? items("jobs").map((job) => {
          const resolve = model.resolving[job.id] || {};
          let status = job.status;
          if (status === "succeeded" && job.browserAction === "publish-draft") {
            if (job.result?.publicationStatus === "under_review") status = "reviewing";
            if (job.result?.publicationStatus === "published") status = "published";
          }
          return h(
            "article",
            { key: job.id, className: "record stack compact" },
            h(
              "div",
              { className: "record-head" },
              h(
                "strong",
                null,
                jobNames[job.browserAction || job.kind] || job.kind,
              ),
              h(
                ui.Badge,
                { variant: statusVariant(status) },
                statusLabels[status] || status,
              ),
            ),
            h(
              "p",
              { className: "record-body" },
              job.message || job.result?.evidence || "按已保存的任务内容执行",
            ),
            h("p", { className: "caption" }, date(job.createdAt)),
            h(
              "div",
              { className: "actions" },
              job.transport === "browser" &&
                job.status === "pending" &&
                h(
                  ui.Button,
                  {
                    size: "sm",
                    disabled: pending.has("ai") || dispatchedJobs.has(job.id),
                    onClick: () => run("ai", () => resumeJob(job)),
                  },
                  nativeReadJobs && isBrowserRead(job)
                    ? (dispatchedJobs.has(job.id) ? "正在读取…" : "继续读取")
                    : (dispatchedJobs.has(job.id) ? "已发送到 AI" : "交给 AI 执行"),
                ),
              job.status === "uncertain" &&
                h(
                  ui.Button,
                  {
                    variant: "outline",
                    size: "sm",
                    disabled:
                      pending.has("ai") ||
                      dispatchedJobs.has(dispatchKey(job, true)),
                    onClick: () => run("ai", () => executeJob(job, true)),
                  },
                  dispatchedJobs.has(dispatchKey(job, true))
                    ? "已发送到 AI"
                    : "核对实际结果",
                ),
              job.canCancelRead &&
                h(
                  ui.Button,
                  {
                    variant: "ghost",
                    size: "sm",
                    disabled: pending.has(`cancel:${job.id}`),
                    onClick: () =>
                      run(`cancel:${job.id}`, async () => {
                        await action("cancel-read-job", {
                          jobId: job.id,
                          accountId: job.accountId,
                          evidence: "用户在运营台结束已中断的读取任务。",
                        });
                        await refresh();
                        notify("读取任务已结束。");
                      }),
                  },
                  "结束读取任务",
                ),
              /^https:\/\/www\.douyin\.com\/video\/\d+$/.test(
                job.result?.url || "",
              ) &&
                h(
                  ui.Button,
                  {
                    variant: "outline",
                    size: "sm",
                    onClick: () =>
                      run(`open:${job.id}`, () =>
                        openTarget({ url: job.result.url }),
                      ),
                  },
                  "查看作品",
                ),
            ),
            job.status === "uncertain" &&
              h(
                ui.Collapsible,
                null,
                h(
                  ui.CollapsibleTrigger,
                  { render: h(ui.Button, { variant: "ghost", size: "sm" }) },
                  "手动填写核对结果",
                ),
                h(
                  ui.CollapsibleContent,
                  null,
                  h(
                    "form",
                    {
                      className: "stack compact",
                      onSubmit: (event) => {
                        event.preventDefault();
                        void run(`resolve:${job.id}`, async () => {
                          await action("resolve-job", {
                            jobId: job.id,
                            outcome: resolve.outcome,
                            evidence: resolve.evidence,
                            resultUrl: resolve.resultUrl || undefined,
                          });
                          await refresh();
                          notify("实际核对结果已保存。");
                        });
                      },
                    },
                    h(
                      "p",
                      { className: "caption" },
                      "请先核对平台实际结果，再保存依据。",
                    ),
                    h(
                      ui.Select,
                      {
                        value: resolve.outcome || "",
                        onValueChange: (value) => {
                          model.resolving[job.id] = {
                            ...resolve,
                            outcome: value,
                          };
                          render();
                        },
                      },
                      h(
                        ui.SelectTrigger,
                        { "aria-label": "实际核对结果" },
                        h(
                          ui.SelectValue,
                          null,
                          resolve.outcome === "succeeded"
                            ? "确认已成功"
                            : resolve.outcome === "failed"
                              ? "确认未成功"
                              : "选择核对结果",
                        ),
                      ),
                      h(
                        ui.SelectContent,
                        null,
                        h(ui.SelectItem, { value: "" }, "选择核对结果"),
                        h(ui.SelectItem, { value: "succeeded" }, "确认已成功"),
                        h(ui.SelectItem, { value: "failed" }, "确认未成功"),
                      ),
                    ),
                    h(ui.Textarea, {
                      "aria-label": "核对依据",
                      required: true,
                      rows: 2,
                      value: resolve.evidence || "",
                      placeholder: "实际核对位置、时间和结果",
                      onChange: (event) => {
                        model.resolving[job.id] = {
                          ...resolve,
                          evidence: event.target.value,
                        };
                        render();
                      },
                    }),
                    resolve.outcome === "succeeded" &&
                      h(ui.Input, {
                        type: "url",
                        "aria-label": "实际作品链接",
                        required:
                          job.transport === "browser" &&
                          [
                            "publish-draft",
                            "reply-comment",
                            "comment-video",
                          ].includes(job.browserAction),
                        value: resolve.resultUrl || "",
                        placeholder: "https://www.douyin.com/video/...",
                        onChange: (event) => {
                          model.resolving[job.id] = {
                            ...resolve,
                            resultUrl: event.target.value,
                          };
                          render();
                        },
                      }),
                    h(
                      ui.Button,
                      {
                        type: "submit",
                        variant: "outline",
                        disabled:
                          !resolve.outcome ||
                          !resolve.evidence?.trim() ||
                          pending.has(`resolve:${job.id}`),
                      },
                      "保存核对结果",
                    ),
                  ),
                ),
              ),
          );
        })
      : h(
          "div",
          { className: "empty" },
          h("p", null, "发布、读取和评论任务会保存在这里。"),
        ),
  );
}
const socialViews = { publish: "studio", works: "videos", comments: "comments", search: "search", tasks: "jobs" };
function Search() {
  const shared = window.ipolloSocialWorkbench;
  if (!shared) return h(PlatformSearch);
  return h("div", { className: "social-stack" },
    h("div", { ref: node => {
      if (!node) return;
      shared.mountSearch(node, {
        account: model.accountId,
        works: model.videos.map(item => ({ title: item.title || item.text || "未命名作品",
          ...(item.link && { open: () => run("open:search", () => openTarget({ url: item.link })) }),
          ...(videoId(item) && { comments: () => openWorkComments(item, true) }),
        })),
        syncing: pending.has("videos"),
        sync: account() && capability("listVideos").available ? () => run("videos", () => load("videos")) : undefined,
        syncHint: capability("listVideos").reason,
      });
    } }),
    h("details", { className: "panel social-extra" }, h("summary", null, "搜索平台作品"), h(PlatformSearch)),
  );
}
function App() {
  const socialTabs = window.ipolloSocialWorkbench?.tabs.map(([key, label]) => [socialViews[key], label]) ?? [
          ["studio", "发布"],
          ["videos", "作品数据"],
          ["jobs", "任务"],
        ];
  const labels = Object.fromEntries(socialTabs);
  return h(
    "main",
    { className: "app-shell", "data-social-workbench": "" },
    h(
      "header",
      { className: "topbar" },
      h(
        "div",
        null,
        h("h1", null, pluginName),
      ),
      h(
        "div",
        { className: "account-tools" },
        h(
          ui.Select,
          {
            value: model.accountId,
            disabled: pending.size > 0,
            onValueChange: (id) =>
              run("account-switch", () => selectAccount(id)),
          },
          h(
            ui.SelectTrigger,
            { id: "account", "aria-label": "当前账号" },
            h(ui.SelectValue, null, account()?.nickname || "暂无账号"),
          ),
          h(
            ui.SelectContent,
            null,
            ...model.data.accounts.map((item) =>
              h(
                ui.SelectItem,
                { key: item.id, value: item.id },
                item.nickname || "等待登录",
              ),
            ),
          ),
        ),
        h(
          ui.Button,
          {
            id: "manage-account",
            variant: "outline",
            onClick: () => {
              model.accountsOpen = true;
              model.notice = null;
              render();
            },
          },
          h(ui.Icon, { name: "Settings" }),
          "账号管理",
        ),
        h(
          ui.Button,
          {
            id: "refresh",
            variant: "ghost",
            size: "icon",
            "aria-label": "刷新状态",
            disabled: pending.has("refresh"),
            onClick: () =>
              run("refresh", async () => {
                await refresh();
                notify("状态已刷新。");
              }),
          },
          h(ui.Icon, {
            name: "RefreshCw",
            className: pending.has("refresh") ? "loading-icon" : "",
          }),
        ),
      ),
    ),
    model.notice &&
      !model.accountsOpen &&
      h(
        ui.Alert,
        {
          className: "notice",
          variant: model.notice.error ? "destructive" : "default",
          role: model.notice.error ? "alert" : "status",
        },
        h(ui.AlertDescription, null, model.notice.message),
      ),
    !account() &&
      h(
        "section",
        { className: "panel empty notice" },
        h(ui.Icon, { name: "Plus", size: "l" }),
        h("h2", null, "连接抖音账号"),
        h("p", null, "扫码登录后即可管理内容和运营任务。"),
        h(
          ui.Button,
          {
            id: "add-account",
            onClick: () => {
              model.accountsOpen = true;
              render();
            },
          },
          "添加账号",
        ),
      ),
    h(
      ui.Tabs,
      {
        value: model.view,
        onValueChange: (value) => {
          if (value === model.view || pending.has("navigation")) return;
          void run("navigation", async () => {
            if (model.view === "studio" && model.dirty && account() && !draftLocked()) await saveDraft();
            model.view = value;
            model.notice = null;
            render();
          });
        },
      },
      h(
        ui.TabsList,
        { className: "navigation", "aria-label": "运营功能" },
        ...socialTabs.map(([value, label]) =>
          h(ui.TabsTrigger, { key: value, value, "data-view": value }, label),
        ),
      ),
      h(
        ui.TabsContent,
        {
          value: model.view,
          "aria-label": labels[model.view] ?? (model.view === "comments" ? "评论" : "搜索"),
        },
        h(
          {
            studio: Studio,
            videos: Videos,
            comments: Comments,
            search: Search,
            jobs: Jobs,
          }[model.view],
        ),
      ),
    ),
    h(Accounts),
  );
}
bootstrap().catch((error) => {
  document.getElementById("app").textContent = error.message;
});
