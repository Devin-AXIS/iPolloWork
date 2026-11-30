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
