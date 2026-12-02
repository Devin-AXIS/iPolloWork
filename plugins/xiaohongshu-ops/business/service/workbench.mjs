import { spawn } from 'node:child_process';
import { cp, mkdir, access, mkdtemp, readFile, rename, rm, writeFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workers = new Map();

async function preparePackagedRuntime(source, storage) {
  const vendor = resolve(source, 'vendor');
  const binary = `sharp-${process.platform}-${process.arch}`;
  const files = await Promise.all(['dist/server.mjs', 'public/app.js', 'public/app.css',
    `vendor/@img/${binary}/lib/${binary}.node`].map(path => readFile(resolve(source, path))));
  const fingerprint = createHash('sha256');
  for (const file of files) fingerprint.update(createHash('sha256').update(file).digest());
  const key = fingerprint.digest('hex').slice(0, 24);
  const root = resolve(storage, 'runtime');
  const target = resolve(root, `bundle-${key}`);
  if (await access(resolve(target, 'dist/server.mjs')).then(() => true, () => false)) return target;
  await mkdir(root, { recursive: true });
  const staging = await mkdtemp(resolve(root, 'install-'));
  try {
    await cp(resolve(source, 'dist'), resolve(staging, 'dist'), { recursive: true });
    await cp(resolve(source, 'public'), resolve(staging, 'public'), { recursive: true });
    await cp(vendor, resolve(staging, 'node_modules'), { recursive: true });
    await cp(resolve(source, 'package.json'), resolve(staging, 'package.json'));
    try { await rename(staging, target); }
    catch (error) {
      if (!await access(resolve(target, 'dist/server.mjs')).then(() => true, () => false)) throw error;
    }
    return target;
  } finally { await rm(staging, { recursive: true, force: true }); }
}

function stopChild(child, graceful = false) {
  if (!child?.pid || child.exitCode !== null || child.signalCode != null) return;
  if (graceful && child.stdin?.writable) {
    const force = setTimeout(() => stopChild(child), 2000);
    force.unref();
    child.once('exit', () => clearTimeout(force));
    child.stdin.end();
    return;
  }
  if (process.platform === 'win32') {
    const stop = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    stop.on('error', () => child.kill());
  } else child.kill();
}

function readWorkerOrigin(child) {
  return new Promise((resolveReady, reject) => {
    let buffer = '';
    const timer = setTimeout(() => failed(new Error('运营台启动超时，请关闭后重试。')), 15_000);
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.off('data', output);
      child.off('error', failed);
      child.off('exit', exited);
      child.stdout.resume?.();
    };
    function failed(error) { cleanup(); reject(error); }
    function exited() { failed(new Error('运营台进程提前退出，请检查插件运行日志。')); }
    function output(chunk) {
      buffer = (buffer + chunk.toString()).slice(-4096);
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const match = /^IPW_XHS_READY ([0-9]{1,5})\r?$/.exec(line);
        if (!match) continue;
        const port = Number(match[1]);
        if (port < 1 || port > 65535) return failed(new Error('运营台返回的本机端口无效。'));
        cleanup();
        resolveReady(`http://127.0.0.1:${port}`);
        return;
      }
    }
    child.stdout.on('data', output);
    child.once('error', failed);
    child.once('exit', exited);
  });
}

function createWorker(dataDir, version) {
  let child;
  let starting;
  let origin;
  let disposed = false;
  const appRoot = resolve(dataDir, 'runtime', version);
  const node = process.env.IPOLLOWORK_NODE_BIN?.trim()
    || (process.versions.bun ? (process.platform === 'win32' ? 'node.exe' : 'node') : process.execPath);

  async function start() {
    if (disposed) throw new Error('插件已关闭，请重新打开工作台。');
    const bundled = resolve(packageRoot, 'runtime');
    const packaged = await access(resolve(bundled, 'dist/server.mjs')).then(() => true, () => false);
    const packagedRoot = packaged ? await preparePackagedRuntime(bundled, dataDir).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      throw Object.assign(new Error('小红书运营台的安装包缺少本机运行组件，请更新插件包后重试。'), { code: 'IPW_PORTED_RUNTIME_MISSING' });
    }) : bundled;
    if (!packaged) await mkdir(appRoot, { recursive: true });
    if (!packaged) await cp(resolve(packageRoot, 'skills/xhs-ops-worker/app'), appRoot, { recursive: true });
    const ready = resolve(appRoot, '.dependencies-ready');
    if (!packaged && !await access(ready).then(() => true, () => false)) {
      // Install into the plugin's private runtime, never into the host workspace.
      await new Promise((resolveInstall, reject) => {
        const command = 'pnpm install --ignore-workspace --frozen-lockfile --ignore-scripts --registry=https://registry.npmjs.org';
        const installer = process.platform === 'win32'
          ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], { cwd: appRoot, windowsHide: true, stdio: 'ignore' })
          : spawn('pnpm', ['install', '--ignore-workspace', '--frozen-lockfile', '--ignore-scripts', '--registry=https://registry.npmjs.org'], { cwd: appRoot, stdio: 'ignore' });
        child = installer;
        const timer = setTimeout(() => { stopChild(installer); reject(new Error('准备运营台依赖超时，请检查网络后重试。')); }, 45_000);
        installer.once('error', error => { clearTimeout(timer); reject(new Error('无法准备运营台依赖，请确认 pnpm 可用。', { cause: error })); });
        installer.once('exit', code => { clearTimeout(timer); code === 0 ? resolveInstall() : reject(new Error('运营台依赖安装失败，请检查网络和 pnpm 后重试。')); });
      });
      await writeFile(ready, version);
    }
    if (disposed) throw new Error('插件已关闭。');
    const env = { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      ...(packaged && process.versions.bun ? { BUN_BE_BUN: '1' } : {}), XHS_OPS_APP_ROOT: packaged ? packagedRoot : appRoot,
      XHS_OPS_MANAGED_WORKER: '1', XHS_OPS_DATA_DIR: dataDir, XHS_OPS_HOST: '127.0.0.1', XHS_OPS_PORT: '0',
      XHS_OPS_EMBED_ORIGINS: 'http://localhost:* http://127.0.0.1:* file:',
    };
    delete env.XHS_OPS_ORIGIN;
    delete env.XHS_OPS_API_TOKEN;
    const worker = spawn(packaged && process.versions.bun ? process.execPath : node,
      [packaged ? resolve(packagedRoot, 'dist/server.mjs') : resolve(packageRoot, 'skills/xhs-ops-worker/scripts/start.mjs')], {
      cwd: packaged ? packagedRoot : appRoot, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env,
    });
    child = worker;
    worker.stderr.resume?.();
    worker.stdin.on?.('error', () => {});
    worker.once('exit', () => { if (child === worker) { child = undefined; origin = undefined; } });
    try {
      const bound = await readWorkerOrigin(worker);
      if (disposed || child !== worker) throw new Error('运营台已关闭，请重新打开工作台。');
      origin = bound;
      return origin;
    } catch (error) {
      if (!disposed) stopChild(worker, true);
      throw error;
    }
  }

  return { references: 0,
    origin() { return origin ? Promise.resolve(origin) : (starting ??= start().finally(() => { starting = undefined; })); },
    dispose() { disposed = true; origin = undefined; stopChild(child, true); },
  };
}

export default function createWorkbench(runtime) {
  const dataDir = resolve(runtime.storage.dataDir);
  let worker = workers.get(dataDir);
  if (!worker) { worker = createWorker(dataDir, runtime.plugin.version); workers.set(dataDir, worker); }
  worker.references++;
  const leases = new Map();
  let disposed = false;
  function ensureStarted() {
    if (disposed) throw new Error('插件已关闭，请重新打开工作台。');
    return worker.origin();
  }

  async function operationRequest(path, body) {
    const origin = await ensureStarted();
    const token = (await readFile(resolve(dataDir, 'api-token'), 'utf8')).trim();
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '小红书操作失败');
    return browserJobResult(result);
  }

  async function browserJobResult(result) {
    if (result.jobs) return { ...result, jobs: await Promise.all(result.jobs.map(async job => (await browserJobResult({ job })).job)) };
    const job = result.job;
    if (!job?.payload?.mediaPaths?.length) return result;
    if (!/^[a-f0-9-]{36}$/i.test(job.id)) throw new Error('任务 ID 无效');
    // The host browser accepts uploads from this workspace's plugin storage.
    // Keep the shared account database in place and expose only rendered images.
    const mediaDir = resolve(runtime.storage.dataDir, 'media', job.id);
    await mkdir(mediaDir, { recursive: true });
    const mediaPaths = await Promise.all(job.payload.mediaPaths.map(async source => {
      const sourcePath = resolve(source);
      const local = relative(resolve(dataDir, 'assets'), sourcePath);
      if (!local || local.startsWith('..') || isAbsolute(local) || !/\.(png|jpe?g|webp|mp4)$/i.test(sourcePath)) throw new Error('任务素材不在插件素材目录');
      const destination = resolve(mediaDir, basename(sourcePath));
      await cp(sourcePath, destination);
      return destination;
    }));
    return { ...result, job: { ...job, payload: { ...job.payload, mediaPaths } } };
  }

  async function executor(action, input, context) {
    if (!context.sessionId) throw new Error('执行操作需要当前会话');
    if (typeof input.jobId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.jobId)) throw new Error('任务 ID 无效');
    const origin = await ensureStarted();
    const token = (await readFile(resolve(dataDir, 'api-token'), 'utf8')).trim();
    const lease = leases.get(input.jobId);
    if (action !== 'claim' && (!lease || lease.sessionId !== context.sessionId)) throw new Error('请先在当前会话领取任务，或在运营台重新发起验证');
    const body = action === 'claim' ? { accountId: input.accountId, workerSessionId: context.sessionId, pluginSession: true, actualAccount: input.actualAccount, actualProfileId: input.actualProfileId }
      : { ...input, leaseToken: lease.token };
    const response = await fetch(`${origin}/api/executor/jobs/${input.jobId}/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '执行任务失败');
    if (action === 'claim') {
      for (const [id, held] of leases) if (Date.now() - held.createdAt > 10 * 60_000) leases.delete(id);
      leases.set(input.jobId, { token: result.leaseToken, sessionId: context.sessionId, createdAt: Date.now() });
    }
    else leases.delete(input.jobId);
    return browserJobResult({ job: result.job });
  }

  return {
    // Credentials and leases stay in the service; model tools receive only job data.
    actions: {
      ...Object.fromEntries(['studio-state', 'save-post-draft', 'create-post-search', 'save-search-results', 'update-comment-candidates', 'set-search-error', 'prepare-draft-publish', 'prepare-comment-batch'].map(action => [action, (input, context) => {
        // Drafting is local workspace data; only execution needs a session lease.
        if (!context.workspaceId) throw new Error('主软件未传入工作区信息，请重新打开运营台');
        if (action.startsWith('prepare-') && !context.sessionId) throw new Error('主软件未传入当前对话信息，请更新主软件后在当前对话重试，无需创建日程');
        return operationRequest(`/api/executor/studio/${action}`, { ...input, sessionId: context.sessionId });
      }])),
      'import-media': async input => {
        if (typeof input.sourcePath !== 'string' || !input.sourcePath.trim()) throw new Error('请提供工作区内的素材路径');
        const root = await realpath(runtime.workspace.root);
        const source = await realpath(resolve(root, input.sourcePath));
        const local = relative(root, source);
        if (!local || local.startsWith('..') || isAbsolute(local)) throw new Error('只能导入当前工作区内的素材');
        const mimeType = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4' }[extname(source).toLowerCase()];
        const metadata = await stat(source);
        if (!mimeType || !metadata.isFile() || metadata.size > (mimeType === 'video/mp4' ? 200 : 15) * 1024 * 1024) throw new Error('不支持的素材格式或文件过大');
        const origin = await ensureStarted();
        const token = (await readFile(resolve(dataDir, 'api-token'), 'utf8')).trim();
        const form = new FormData();
        form.set('file', new Blob([await readFile(source)], { type: mimeType }), basename(source));
        const response = await fetch(`${origin}/api/assets`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(60_000) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '导入素材失败');
        return result;
      },
      'list-accounts': () => operationRequest('/api/executor/accounts'),
      'prepare-analytics-sync': (input, context) => {
        if (!context.trusted || !context.desktopBrowserAvailable || !context.sessionId || !Number.isSafeInteger(input.accountId) || input.accountId < 1)
          throw new Error('同步数据需要主软件的账号浏览器');
        return operationRequest(`/api/accounts/${input.accountId}/verify`, { sessionId: context.sessionId, syncAnalytics: true });
      },
      'save-inbox-comments': (input, context) => {
        if (!context.trusted || !context.desktopBrowserAvailable || !context.workspaceId || !context.sessionId)
          throw new Error('收到的评论需要由主软件账号浏览器同步');
        return operationRequest('/api/executor/studio/save-inbox-comments', input);
      },
      'prepare-inbox-reply': (input, context) => {
        if (!context.desktopBrowserAvailable || !context.workspaceId || !context.sessionId)
          throw new Error('回复评论需要主软件当前会话的账号浏览器');
        return operationRequest('/api/executor/studio/prepare-inbox-reply', { ...input, sessionId: context.sessionId });
      },
      'prepare-job': (input, context) => {
        if (!context.workspaceId) throw new Error('主软件未传入工作区信息，请重新打开运营台');
        if (!context.sessionId) throw new Error('主软件未传入当前对话信息，请更新主软件后在当前对话重试，无需创建日程');
        return operationRequest('/api/executor/operations', {
          ...input, sessionId: context.sessionId,
          runKey: input.runKey || `${context.workspaceId}:${context.sessionId}`,
        });
      },
      'get-job': input => {
        if (typeof input.jobId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.jobId)) throw new Error('任务 ID 无效');
        return operationRequest(`/api/executor/jobs/${input.jobId}`);
      },
      'observe-browser-session': async (input, context) => {
        if (!context.sessionId) throw new Error('请先打开一个会话');
        const origin = await ensureStarted();
        const token = (await readFile(resolve(dataDir, 'api-token'), 'utf8')).trim();
        const response = await fetch(`${origin}/api/executor/browser-session`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ ...input, sessionId: context.sessionId, desktopObservation: context.trusted === true }), signal: AbortSignal.timeout(5000),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '自动连接账号失败');
        return result;
      },
      'claim-job': (input, context) => executor('claim', input, context),
      'complete-job': (input, context) => executor('complete', input, context),
      'block-job': (input, context) => executor('block', input, context),
      'fail-job': (input, context) => executor('fail', input, context),
      'uncertain-job': (input, context) => executor('uncertain', { ...input, code: 'result_uncertain' }, context),
      'rebind-session': async (input, context) => {
      if (typeof input.previousSessionId !== 'string' || typeof input.sessionId !== 'string' || input.sessionId !== context.sessionId) throw new Error('会话绑定参数不匹配');
      const origin = await ensureStarted();
      const token = (await readFile(resolve(dataDir, 'api-token'), 'utf8')).trim();
      const response = await fetch(`${origin}/api/executor/rebind-session`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(input), signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('更新账号绑定会话失败，请重新打开运营台检查绑定状态');
      return { ok: true };
    }, 'open-workbench': async () => ({ url: `${await ensureStarted()}/accounts` }) },
    dispose() {
      if (disposed) return;
      disposed = true;
      leases.clear();
      if (--worker.references === 0) { workers.delete(dataDir); worker.dispose(); }
    },
  };
}
