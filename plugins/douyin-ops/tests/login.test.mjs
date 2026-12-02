import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Operations } from '../business/service/operations.mjs';
import { Store } from '../business/service/store.mjs';

test('binds a pending Douyin account from either supported own-profile layout', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-douyin-login-'));
  const store = new Store(directory);
  try {
    const operations = new Operations({ store, dataDir: directory, workspaceRoot: directory });
    const { account, browserProfileId, url } = operations.browser.connect({});
    const identity = 'heading "样例抖音账号" level=1\nStaticText "抖音号："\nStaticText "fixture_dy"';
    const history = '\ntab "观看历史"';
    const privateWorks = '\ntab "私密作品"';
    const observe = tree => operations.browser.observe({ browserProfileId, url, tree });

    assert.equal(observe(identity + history).reason, 'identity_not_visible');
    assert.equal(observe(identity + privateWorks).reason, 'identity_not_visible');
    assert.equal(store.get('account', account.id).webIdentity, undefined);
    // The current profile exposes the two private tabs while Batch Manage is plain text.
    assert.equal(observe(identity + history + privateWorks).connected, true);
    const saved = store.get('account', account.id);
    assert.equal(saved.browserProfileId, browserProfileId);
    assert.equal(saved.webIdentity, 'fixture_dy');
    assert.equal(saved.nickname, '样例抖音账号');

    assert.equal(observe(identity + '\nbutton "编辑资料"' + privateWorks).connected, true);
    assert.equal(observe(identity.replace('fixture_dy', 'other_dy') + history + privateWorks).reason, 'account_mismatch');
    assert.equal(store.get('account', account.id).webIdentity, 'fixture_dy');
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('missing session browser blocks only the browser fallback before making a job', async () => {
  const operations = new Operations({ store: { list: () => [] }, dataDir: '', workspaceRoot: '' });
  const context = { profileBrowserAvailable: false };
  operations.settings = () => ({ secretConfigured: false });
  await assert.rejects(operations.action('search-videos', { keyword: 'fixture' }, context), { code: 'browser_executor_unavailable' });
  operations.settings = () => ({ secretConfigured: true });
  operations.apiAction = async () => ({ videos: [] });
  assert.deepEqual(await operations.action('search-videos', { keyword: 'fixture', deviceId: 'fixture' }, context), { videos: [] });
});

test('renewing the same OAuth account preserves its verified browser binding', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-douyin-renewal-'));
  const store = new Store(directory);
  const api = {
    async exchangeCode({ code }) {
      return { open_id: 'fixture-open-id', access_token: `access-${code}`, refresh_token: `refresh-${code}`,
        expires_in: 7200, refresh_expires_in: 86400, scope: 'user_info' };
    },
    async userInfo() { return { open_id: 'fixture-open-id', nickname: '测试账号' }; },
  };
  try {
    const operations = new Operations({ store, dataDir: directory, workspaceRoot: directory, api });
    const redirectUri = 'https://example.test/callback';
    operations.saveSettings({ clientKey: 'fixture-key', clientSecret: 'fixture-secret', redirectUri, scopes: 'user_info' });
    async function authorize(code) {
      const { url } = await operations.startAuthorization();
      const callback = new URL(redirectUri);
      callback.searchParams.set('state', new URL(url).searchParams.get('state'));
      callback.searchParams.set('code', code);
      return (await operations.finishAuthorization({ callbackUrl: callback.href })).account;
    }
    const first = await authorize('first');
    const profileUrl = 'https://www.douyin.com/user/fixture';
    const { account: verified } = operations.browser.verify({ accountId: first.id,
      actualProfileId: `douyin-ops:${first.browserProfileId}`, actualAccount: 'fixture_dy',
      nickname: '测试账号', profileUrl, evidence: '本人主页显示抖音号 fixture_dy' });
    const renewed = await authorize('renewed');
    assert.equal(renewed.id, first.id);
    assert.equal(renewed.browserProfileId, first.browserProfileId);
    assert.equal(renewed.webIdentity, verified.webIdentity);
    assert.equal(renewed.profileUrl, profileUrl);
    assert.equal(renewed.webVerifiedAt, verified.webVerifiedAt);
    assert.equal(store.secret(`account:${renewed.id}`).accessToken, 'access-renewed');
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('saved browser comment reads retain the selected target and explicit ownership', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-douyin-comment-target-'));
  const store = new Store(directory);
  try {
    const operations = new Operations({ store, dataDir: directory, workspaceRoot: directory });
    const { account } = operations.browser.connect({});
    const targetUrl = 'https://www.douyin.com/video/1234567';
    const params = { accountId: account.id, itemId: '1234567', targetUrl, count: 20 };
    const context = { profileBrowserAvailable: true };
    const { job: publicJob } = await operations.action('list-comments', params, context);
    const { job: ownJob } = await operations.action('list-comments', { ...params, ownVideo: true }, context);
    assert.equal(publicJob.targetUrl, targetUrl);
    assert.deepEqual(publicJob.payload, { itemId: params.itemId, count: 20, ownVideo: false });
    assert.deepEqual(ownJob.payload, { ...publicJob.payload, ownVideo: true });
    assert.deepEqual(store.get('job', ownJob.id).payload, ownJob.payload);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
