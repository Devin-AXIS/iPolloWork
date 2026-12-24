import test from 'node:test';
import assert from 'node:assert/strict';
import { modernHarnessApi } from '../vendor/dsh-im/plugin-src/host/modern-harness-api.mjs';

test('IM model listing and session models read the Host models Remote', async () => {
  const calls = [];
  const catalog = { default: { provider: 'p', model: 'm' }, routableProviders: ['p'], groups: [{ id: 'p', models: [{ id: 'm' }] }], failures: [] };
  const invoke = async ({ namespace, method }) => {
    calls.push(`${namespace}.${method}`);
    if (namespace === 'models' && method === 'catalog') return catalog;
    if (namespace === 'session' && method === 'list') return { items: [{ sessionId: 's1', projections: { values: {} } }] };
    throw new Error(`removed Remote ${namespace}.${method}`);
  };
  const api = modernHarnessApi({ typertGateway: { invoke, stream: async function* () {} } });
  try {
    const listed = await api.llm.models({ rpcId: 'a', payload: {} });
    assert.deepEqual(listed.result, { ok: true, value: { groups: catalog.groups, failures: [] } });
    const session = await api.sessions.models({ rpcId: 'b', payload: { sessionId: 's1' } });
    assert.equal(session.result.ok, true);
    assert.deepEqual(session.result.value.current, catalog.default);
    assert.equal(session.result.value.routable, true);
    assert(!calls.includes('session.modelCatalog'));
  } finally { await api.dispose(); }
});
