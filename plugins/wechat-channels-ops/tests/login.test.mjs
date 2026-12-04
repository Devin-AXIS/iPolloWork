import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Operations } from '../business/service/operations.mjs';
import { Store } from '../business/service/store.mjs';
import createWorkbench from '../business/service/workbench.mjs';

test('a connected WeChat session replaces the pending account with its visible identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-channels-login-'));
  const store = new Store(directory);
  try {
    const operations = new Operations({ store, dataDir: directory, workspaceRoot: directory });
    const { account } = await operations.action('connect-account');
    const { browserProfileId } = account;
    const context = { trusted: true, sessionId: 'fixture-session' };
    const observe = (url, tree) => operations.action('observe-browser-session', { url, tree, browserProfileId }, context);
    const identity = 'StaticText "视频号 ID"\nStaticText "："\nStaticText "sph_fixture"\n'
      + 'StaticText "帐号名称："\nStaticText "样例视频号"';
    const homepage = 'https://channels.weixin.qq.com/platform/home/';

    assert.equal((await observe('https://weixin.qq.com/platform/home/', identity)).connected, false);
    assert.equal((await observe('https://channels.weixin.qq.com/login.html', identity)).connected, false);
    assert.equal((await observe(homepage, 'heading "视频号助手"\nStaticText "视频号 ID：sph_fixture"')).connected, false);
    assert.equal(operations.state().accounts[0].status, 'connecting');
    assert.deepEqual(await observe(homepage, identity), { connected: true, accountId: account.id });
    assert.deepEqual(operations.state().accounts.map(item => [item.id, item.browserProfileId, item.name, item.channelId, item.status]), [
      [account.id, browserProfileId, '样例视频号', 'sph_fixture', 'verified'],
    ]);
    assert.equal((await observe(homepage, 'heading "其他账号"\nStaticText "视频号ID：sph_other"')).reason, 'identity_mismatch');
    assert.equal(operations.state().accounts[0].channelId, 'sph_fixture');
    assert.equal((await observe(homepage, 'heading "样例视频号"\nStaticText "视频号ID：sph_fixture"')).connected, true);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('legacy empty scan rows collapse while named accounts and attached drafts stay visible', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-channels-legacy-scan-'));
  const store = new Store(directory);
  try {
    const operations = new Operations({ store, dataDir: directory, workspaceRoot: directory });
    const { account } = await operations.action('connect-account');
    store.put('account', { ...account, id: 'legacy-empty' });
    store.put('account', { ...account, id: 'legacy-conflict', status: 'conflict' });
    store.put('account', { ...account, id: 'legacy-with-draft' });
    store.put('draft', { id: 'retained-draft', accountId: 'legacy-with-draft' });
    const named = operations.saveAccount({ name: '我的视频号', channelId: 'sph_selected' }).account;
    const { accounts } = await operations.action('list-accounts');
    assert.deepEqual(new Set(accounts.map(item => item.id)), new Set([named.id, 'legacy-with-draft', 'legacy-empty']));
    assert.deepEqual(operations.state().accounts, accounts);
    assert.equal(store.get('account', account.id).id, account.id);
    assert.equal(store.get('draft', 'retained-draft').accountId, 'legacy-with-draft');
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('the native Channels login survives a store reopen and ignores observations from the old browser', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-channels-native-login-'));
  const runtime = { storage: { dataDir: directory }, workspace: { root: directory } };
  let workbench = createWorkbench(runtime);
  const action = (name, input, context) => workbench.actions[name](input, context);
  const saved = async () => (await action('list-accounts')).accounts[0];
  const desktop = { trusted: true, sessionId: 'fixture-session', nativeChannels: true };
  try {
    const { account } = await action('connect-account');
    const { browserProfileId } = account;
    const url = 'https://channels.weixin.qq.com/platform/';
    const tree = 'StaticText "视频号名称：样例视频号"\nStaticText "视频号ID：sph_fixture"';
    assert.deepEqual(await action('observe-browser-session', { url, tree, browserProfileId }, desktop),
      { connected: true, accountId: account.id });
    await workbench.dispose();
    workbench = createWorkbench(runtime);
    assert.equal((await saved()).nativeChannels, true);
    assert.equal((await saved()).status, 'verified');
    assert.equal((await saved()).browserProfileId, browserProfileId);
    await assert.rejects(action('prepare-job', {
      accountId: account.id, type: 'sync-videos', operationKey: 'same-native-profile',
    }, desktop), /没有该账号的 AI 浏览器工具/);
    assert.deepEqual((await action('studio-state')).jobs, []);
    const loginPage = { url: 'https://channels.weixin.qq.com/login.html', tree: 'heading "微信扫码登录"', browserProfileId };
    await action('observe-browser-session', loginPage, { trusted: true, sessionId: 'different-browser' });
    assert.equal((await saved()).status, 'verified');
    await action('observe-browser-session', loginPage, desktop);
    assert.equal((await saved()).status, 'expired');
    assert.equal((await saved()).channelId, 'sph_fixture');
    const retry = await action('connect-account', { accountId: account.id });
    assert.equal(retry.browserProfileId, browserProfileId);
    assert.equal((await action('observe-browser-session', { url, tree, browserProfileId }, desktop)).connected, true);
    const target = { accountId: account.id, type: 'reply', operationKey: 'native-reply',
      videoTitle: '发布的作品', targetAuthor: '评论者', targetComment: '原评论', body: '已保存的回复' };
    await assert.rejects(action('prepare-job', target, desktop), /没有该账号的 AI 浏览器工具/);
    const automation = { ...desktop, desktopBrowserAvailable: true };
    const { job } = await action('prepare-job', target, automation);
    assert.deepEqual(job.payload, { videoTitle: '发布的作品', author: '评论者', originalText: '原评论', body: '已保存的回复' });
    const ids = { jobId: job.id, actualChannelId: 'sph_fixture', profileId: 'wechat-channels-ops:' + browserProfileId };
    assert.equal(job.sessionId, null);
    await assert.rejects(action('claim-job', ids, desktop), /需要视频号账号浏览器/);
    const nextSession = { ...automation, sessionId: 'retry-session' };
    assert.equal((await action('claim-job', ids, nextSession)).job.sessionId, 'retry-session');
    await assert.rejects(action('mark-submitting', ids, automation), /不属于当前执行会话/);
    assert.equal((await action('mark-submitting', ids, nextSession)).job.status, 'submitting');
    const receipt = { ...ids, status: 'replied', evidence: '在指定原评论下看到已提交的回复', resultUrl: url };
    assert.equal((await action('report-job', receipt, nextSession)).job.status, 'replied');
    assert.equal((await action('prepare-job', target, automation)).job.id, job.id);
    await assert.rejects(action('claim-job', ids, automation), /不可重复领取/);
  } finally {
    await workbench.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('the sidebar binding replaces the old browser only after the same Channels identity is seen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-channels-sidebar-login-'));
  const runtime = { storage: { dataDir: directory }, workspace: { root: directory } };
  let workbench = createWorkbench(runtime);
  const action = (name, input, context) => workbench.actions[name](input, context);
  const saved = async () => (await action('list-accounts')).accounts[0];
  const native = { trusted: true, nativeChannels: true, sessionId: 'native-session' };
  const sidebar = { ...native, channelsSidebar: true, sessionId: 'sidebar-session' };
  try {
    const { account } = await action('connect-account');
    const { browserProfileId } = account;
    const official = { browserProfileId, url: 'https://channels.weixin.qq.com/platform/',
      tree: 'StaticText "视频号名称：样例视频号"\nStaticText "视频号ID：sph_fixture"' };
    const qr = { browserProfileId, url: 'https://channels.weixin.qq.com/login.html', tree: 'heading "微信扫码登录"' };
    assert.equal((await action('observe-browser-session', official, native)).connected, true);
    await action('observe-browser-session', qr, sidebar);
    assert.equal((await saved()).status, 'verified');
    assert.equal((await saved()).channelsSidebar, undefined);
    const mismatch = await action('observe-browser-session', { ...official, tree: official.tree.replace('sph_fixture', 'sph_other') }, sidebar);
    assert.equal(mismatch.reason, 'identity_mismatch');
    assert.equal((await saved()).channelsSidebar, undefined);
    assert.equal((await action('observe-browser-session', official, sidebar)).connected, true);
    await workbench.dispose();
    workbench = createWorkbench(runtime);
    await action('observe-browser-session', qr, native);
    assert.equal((await saved()).status, 'verified');
    assert.equal((await saved()).channelsSidebar, true);
    assert.equal((await saved()).browserProfileId, browserProfileId);
    await action('observe-browser-session', qr, sidebar);
    assert.equal((await saved()).status, 'expired');
  } finally {
    await workbench.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
