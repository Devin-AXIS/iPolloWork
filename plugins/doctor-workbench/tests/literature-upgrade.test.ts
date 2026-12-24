import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error Existing public-index module has no TypeScript declaration.
import { searchLiterature } from '../legacy/lib/literature.js';
// @ts-expect-error Existing public-index module has no TypeScript declaration.
import { apply as registerLookups } from '../legacy/index.js';
// @ts-expect-error Existing public-index module has no TypeScript declaration.
import { request, reserveHost } from '../legacy/lib/http.js';
import { ncbiSettings } from '../src/ncbi-settings.ts';
import { WorkbenchStore } from '../src/store.ts';
import { registerConversationTools } from '../src/conversation-tools.ts';
import { renderBriefArtifacts } from '../src/brief-exports.ts';
import { researchSearch } from '../src/research.ts';
import { publicQuery } from '../src/official-search.ts';
import type { BriefDraft, LiteratureSearch, NativeContext } from '../src/types.ts';

const sig = () => new AbortController().signal;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const summary = { articleids: [{ idtype: 'doi', value: '10.1234/fixture' }], title: 'Public fixture', pubdate: '2025', authors: [{ name: 'A Author' }], pubtype: ['Review'] };
const epmc = { hitCount: 1, resultList: { result: [{ id: '123', source: 'MED', pmid: '123', doi: '10.1234/fixture', title: 'Public fixture', abstractText: 'Observed abstract.', pubYear: '2025' }] } };
const pubmed = { esearchresult: { count: '1', idlist: ['123'], querytranslation: 'translated fixture' } };
const emptyPubmed = { esearchresult: { count: '0', idlist: [], querytranslation: 'zero fixture' } };
const emptyEpmc = { hitCount: 0, resultList: { result: [] } };
const xml = '<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>123</PMID><Article><Abstract><AbstractText>Observed abstract.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>';
function responseFor(url: URL): Response {
  if (url.hostname === 'www.ebi.ac.uk') return json(epmc);
  if (url.pathname.endsWith('esearch.fcgi')) return json(pubmed);
  if (url.pathname.endsWith('esummary.fcgi')) return json({ result: { '123': summary } });
  return new Response(xml, { headers: { 'content-type': 'application/xml' } });
}
async function withFetch<T>(fn: (url: URL) => Response | Promise<Response>, run: () => Promise<T>): Promise<T> {
  const old = globalThis.fetch;
  globalThis.fetch = (async input => fn(new URL(String(input)))) as typeof fetch;
  try { return await run(); } finally { globalThis.fetch = old; }
}

test('public index tools satisfy the native output contract and reject private topic fields before network access', async () => {
  const { validateJsonSchemaValue } = await import(new URL('../../../.upstream/dsh/packages/core/tools/lib/index.js', import.meta.url).href);
  type Lookup = { name: string; output: { schema: unknown }; execute(args: Record<string, unknown>, ctx: { signal: AbortSignal }): Promise<unknown> };
  const tools = new Map<string, Lookup>();
  registerLookups({ tools: { register(tool: Lookup) { tools.set(tool.name, tool); } } }, { validateQuery: publicQuery });
  const literature = tools.get('medical_literature')!;
  await withFetch(responseFor, async () => {
    const value = await literature.execute({ pmid: '123' }, { signal: sig() });
    assert.deepEqual(validateJsonSchemaValue(literature.output.schema, value), []);
  });
  await withFetch(url => json(url.hostname === 'www.ebi.ac.uk' ? emptyEpmc : emptyPubmed), async () => {
    const value = await literature.execute({ query: 'public topic' }, { signal: sig() });
    assert.deepEqual(validateJsonSchemaValue(literature.output.schema, value), []);
  });
  let requests = 0;
  await withFetch(() => { requests++; throw Error('unexpected external request'); }, async () => {
    const privateTopic = '病历号：synthetic-example';
    const invalid: [string, Record<string, unknown>][] = [
      ['medical_literature', { query: privateTopic }], ['clinical_guidelines', { mode: 'who', topic: privateTopic }],
      ...['term', 'condition', 'intervention'].map((field): [string, Record<string, unknown>] => ['clinical_trials', { mode: 'search', [field]: privateTopic }]),
    ];
    for (const [name, args] of invalid) await assert.rejects(() => tools.get(name)!.execute(args, { signal: sig() }), /通用医学主题词/);
    assert.equal(requests, 0);
  });
});

test('rate-limit retries stop after one attempt and honor a longer provider cooldown', async () => {
  let attempts = 0;
  await withFetch(() => ++attempts === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '0' } }) : json({ ok: true }), async () => {
    assert.deepEqual(await request('https://retry.fixture.invalid/', { signal: sig() }), { ok: true });
    assert.equal(attempts, 2);
  });
  attempts = 0;
  await withFetch(() => { attempts++; return new Response('', { status: 429, headers: { 'Retry-After': '60' } }); }, async () => {
    for (let i = 0; i < 2; i++) await assert.rejects(request('https://cooldown.fixture.invalid/', { signal: sig() }), /429/);
    assert.equal(attempts, 1);
  });
});

test('shared literature lookup records real query and source counts without exposing credentials', async () => {
  const seen: URL[] = [];
  await withFetch(url => { seen.push(url); return responseFor(url); }, async () => {
    const value = await searchLiterature({ query: 'lung cancer trial', limit: 1 }, sig(), { email: 'tester@hospital.invalid', apiKey: 'sample-test-key' });
    assert.equal(value.records.length, 1); assert.equal(value.records[0].hasAbstract, true);
    assert.deepEqual(value.records[0].sources, ['PubMed', 'Europe PMC']);
    assert.equal(value.searchTrace.query, 'lung cancer trial');
    assert.equal(value.searchTrace.services[0].translated, 'translated fixture');
    assert.deepEqual(value.searchTrace.services.map((x: { hitCount: number }) => x.hitCount), [1, 1]);
    assert.equal(value.totalSource, 'PubMed');
    assert.doesNotMatch(JSON.stringify(value), /tester@hospital|sample-test-key/);
  });
  const ncbi = seen.filter(u => u.hostname === 'eutils.ncbi.nlm.nih.gov');
  assert.equal(ncbi.length, 3); assert.ok(ncbi.every(u => u.searchParams.get('email') === 'tester@hospital.invalid'));
  assert.ok(ncbi.every(u => u.searchParams.get('api_key') === 'sample-test-key'));
  assert.equal(ncbi[0]!.searchParams.get('retmax'), '1');
});

test('uses the matched Europe PMC author list when PubMed provides no authors', async () => {
  await withFetch(url => {
    if (url.hostname === 'www.ebi.ac.uk') return json({ ...epmc, resultList: { result: [{ ...epmc.resultList.result[0], authorString: 'First A, Second B' }] } });
    if (url.pathname.endsWith('esummary.fcgi')) return json({ result: { '123': { ...summary, authors: [] } } });
    return responseFor(url);
  }, async () => {
    const result = await searchLiterature({ pmid: '123', limit: 1 }, sig(), {});
    assert.deepEqual(result.records[0].authors, ['First A', 'Second B']);
    assert.equal(result.records[0].authorCount, 2);
  });
});

test('only a failed endpoint is retried and the working index continues to supply abstracts', async () => {
  const calls = new Map<string, number>();
  const timeout = () => { throw new DOMException('simulated single endpoint timeout', 'TimeoutError'); };
  await withFetch(url => {
    const endpoint = url.pathname.split('/').at(-1)!;
    calls.set(endpoint, (calls.get(endpoint) ?? 0) + 1);
    if (endpoint === 'efetch.fcgi' && calls.get(endpoint) === 1) return timeout();
    return responseFor(url);
  }, async () => {
    const found = await searchLiterature({ query: 'semaglutide HFpEF' }, sig(), {});
    assert.deepEqual(Object.fromEntries(calls), { 'esearch.fcgi': 1, search: 1, 'esummary.fcgi': 1, 'efetch.fcgi': 2 });
    assert.deepEqual(found.searchTrace.services[0].steps.slice(-2), [
      {stage: 'EFetch', attempt: 1, status: 'timeout'}, {stage: 'EFetch', attempt: 2, status: 'ok'},
    ]);
    assert.equal(found.records.length, 1);
    assert.equal(found.records[0].abstractSource, 'PubMed');
  });
  calls.clear();
  await withFetch(url => {
    const endpoint = url.pathname.split('/').at(-1)!;
    calls.set(endpoint, (calls.get(endpoint) ?? 0) + 1);
    return endpoint === 'search' ? timeout() : responseFor(url);
  }, async () => {
    const found = await searchLiterature({ query: 'tranexamic acid gastrointestinal bleeding' }, sig(), {});
    assert.equal(calls.get('search'), 2);
    assert.equal(calls.get('esearch.fcgi'), 1);
    assert.equal(calls.get('efetch.fcgi'), 1);
    assert.deepEqual(found.searchTrace.services.map((s: { status: string }) => s.status), ['ok', 'timeout']);
    assert.equal(found.records[0].abstractUrl, 'https://pubmed.ncbi.nlm.nih.gov/123/');
  });
});

test('merges duplicate DOI rows once while keeping the actual index carrying the abstract', async () => {
  await withFetch(url => url.hostname === 'www.ebi.ac.uk' ? json({ ...epmc, resultList: { result: [epmc.resultList.result[0],
    { ...epmc.resultList.result[0], pmid: '789', id: '789', doi: '10.1234/FIXTURE' }] } })
    : url.pathname.endsWith('/efetch.fcgi') ? new Response(xml.replace(/<Abstract>.*?<\/Abstract>/u, '')) : responseFor(url), async () => {
    const found = await searchLiterature({ query: 'public topic' }, sig(), {});
    assert.equal(found.records.length, 1);
    assert.equal(found.records[0].pmid, '123');
    assert.equal(found.records[0].abstract, 'Observed abstract.');
    assert.equal(found.records[0].abstractUrl, 'https://europepmc.org/article/MED/123');
  });
});

test('empty lookup and unknown numeric PMID are successful zero-hit results, invalid identifiers make no request', async () => {
  let calls = 0;
  await withFetch(url => { calls++; return json(url.hostname === 'www.ebi.ac.uk' ? emptyEpmc : emptyPubmed); }, async () => {
    const result = await searchLiterature({ pmid: '999999999', limit: 2 }, sig(), {});
    assert.equal(result.returned, 0); assert.deepEqual(result.searchTrace.services.map((s: { status: string }) => s.status), ['ok', 'ok']);
    assert.deepEqual(result.searchTrace.services.map((s: { hitCount: number }) => s.hitCount), [0, 0]);
    assert.ok(result.warnings.some((s: string) => /contact email/.test(s)));
    await assert.rejects(() => searchLiterature({ pmid: 'bad-pmid' }, sig(), {}), /not a valid PMID/);
    await assert.rejects(() => searchLiterature({ doi: 'not-a-doi' }, sig(), {}), /not a valid DOI/);
    assert.equal(calls, 2);
  });
});

test('fallback counts come from the working service, failures and malformed payloads are not empty results', async () => {
  await withFetch(url => url.hostname === 'www.ebi.ac.uk' ? json(epmc) : new Response('', { status: 429 }), async () => {
    const result = await searchLiterature({ query: 'public topic', limit: 2 }, sig(), {});
    assert.equal(result.totalSource, 'Europe PMC'); assert.equal(result.total, 1);
    assert.deepEqual(result.searchTrace.services.map((s: { status: string }) => s.status), ['rate-limit', 'ok']);
  });
  await withFetch(url => url.hostname === 'www.ebi.ac.uk' ? json({ hitCount: 0 }) : json({ unexpected: true }), async () => {
    await assert.rejects(() => searchLiterature({ query: 'public topic' }, sig(), {}), (error: unknown) => {
      const e = error as { searchTrace: { services: { status: string }[] } };
      assert.deepEqual(e.searchTrace.services.map(s => s.status), ['unavailable', 'unavailable']); return true;
    });
  });
  await withFetch(() => { throw new DOMException('timeout fixture', 'TimeoutError'); }, async () => {
    await assert.rejects(() => searchLiterature({ query: 'public topic' }, sig(), {}), (error: unknown) => {
      const e = error as { searchTrace: { services: { status: string }[] } };
      assert.deepEqual(e.searchTrace.services.map(s => s.status), ['timeout', 'timeout']); return true;
    });
  });
});

test('failure URLs redact contact and key; shared gate observes cancellation', async () => {
  await withFetch(() => new Response('', { status: 429 }), async () => {
    await assert.rejects(() => request('https://eutils.ncbi.nlm.nih.gov/fixture?email=tester%40hospital.invalid&api_key=sample-test-key', { service: 'fixture' }), (error: unknown) => {
      assert.doesNotMatch(JSON.stringify(error), /tester|sample-test-key/); return true;
    });
  });
  await reserveHost('test-gate.invalid', sig());
  const abort = new AbortController(); const pending = reserveHost('test-gate.invalid', abort.signal); abort.abort();
  await assert.rejects(() => pending, (e: Error) => e.name === 'AbortError');
});

test('provider settings are resolved at call time and invalid placeholder contacts are rejected', async () => {
  const ctx = { get: () => ({ resolve: async (ref: string) => ref === 'NCBI_EMAIL' ? { value: 'tester@hospital.invalid' } : undefined }) };
  assert.equal((await ncbiSettings(ctx)).email, 'tester@hospital.invalid');
  await assert.rejects(() => ncbiSettings({ get: () => ({ resolve: async (ref: string) => ref === 'NCBI_EMAIL' ? { value: 'name@example.com' } : undefined }) }), /示例值/);
});

test('native search saves empty, successful and failed traces only to the bound job and exports the audit', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-literature-trace-')); t.after(() => rm(path, { recursive: true, force: true }));
  const workspace = { id: 'w', title: 'fixture', path }; const store = new WorkbenchStore(id => id === 'w' ? workspace : undefined);
  const job = await store.create({ workspaceId: 'w', flow: 'conversation', kind: 'literature', title: '文献测试', notes: '仅使用公开主题', audience: '医务人员', duration: 5, sources: [] });
  await store.update('w', job.id, j => { j.sessionId = 'allowed'; j.phase = 'running'; });
  const tools = new Map<string, any>();
  const ctx = { get: () => undefined, effect() {}, workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }] }, tools: { register(tool: any) { tools.set(tool.name, tool); } } } as unknown as NativeContext;
  registerConversationTools(ctx, store, sig());
  const search = tools.get('medical_workbench_search');
  const args = { jobId: job.id, source: 'literature', query: 'lung cancer', limit: 1 };
  const exec = (id: string) => ({ agent: { id, session: { id: 'fixture', header: { cwd: path } } }, signal: sig() });
  await withFetch(url => json(url.hostname === 'www.ebi.ac.uk' ? emptyEpmc : emptyPubmed), async () => {
    await assert.rejects(() => search.execute(args, exec('other')), /本次任务/);
    const value = await search.execute(args, exec('allowed')); assert.equal(value.sources.length, 0); assert.equal(value.searchTrace.query, 'lung cancer');
  });
  await withFetch(responseFor, async () => { const value = await search.execute(args, exec('allowed')); assert.equal(value.searchTrace.sourceIds[0], 'S1'); });
  await withFetch(() => new Response('', { status: 429 }), async () => { await assert.rejects(() => search.execute(args, exec('allowed')), /均未能完成/); });
  const saved = await store.get('w', job.id);
  assert.deepEqual(saved.literatureSearches?.map(s => s.sourceIds), [[], ['S1'], []]);
  assert.deepEqual(saved.literatureSearches?.[2]?.services.map(s => s.status), ['rate-limit', 'rate-limit']);
  const draft: BriefDraft = { kind: 'literature', title: 'fixture', summary: 'fixture', sections: [], papers: [], checks: [], faqs: [], missing: [], reviewNotes: [] };
  const files = renderBriefArtifacts(draft, saved, 1); const md = new TextDecoder().decode(files.md); const archive = JSON.parse(new TextDecoder().decode(files.json));
  assert.doesNotMatch(md, /文献检索记录|lung cancer/);
  assert.equal(archive.literatureSearches.length, 3);
  assert.ok(archive.literatureSearches.every((trace: LiteratureSearch) => trace.query === 'lung cancer'));
});

test('research workflow retains the 2.3.2 ledger, configured NCBI contact and per-source trace', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-integrated-research-')); t.after(() => rm(path, { recursive: true, force: true }));
  const workspace = { id: 'w', title: 'fixture', path }; const store = new WorkbenchStore(id => id === 'w' ? workspace : undefined);
  const initial = await store.create({ workspaceId: 'w', flow: 'conversation', kind: 'literature', title: '文献测试', notes: '公开主题', audience: '医务人员', duration: 5, sources: [] });
  const job = await store.update('w', initial.id, j => { j.sessionId = 's'; j.phase = 'running'; });
  let calls = 0;
  const search = researchSearch(store, undefined, async () => ({ email: 'tester@hospital.invalid' }));
  await withFetch(url => {
    calls++;
    if (url.hostname === 'eutils.ncbi.nlm.nih.gov') assert.equal(url.searchParams.get('email'), 'tester@hospital.invalid');
    return json(url.hostname === 'www.ebi.ac.uk' ? emptyEpmc : emptyPubmed);
  }, async () => {
    const result = await search(job, 's', [{ field: 'literature', value: 'lung cancer' }], sig());
    assert.equal(result.results[0]!.status, 'empty'); assert.equal(result.results[0]!.searchTrace!.services[0]!.hitCount, 0);
    const again = await search(job, 's', [{ field: 'literature', value: 'lung cancer' }], sig());
    assert.equal(again.results[0]!.status, 'empty'); assert.equal(calls, 2);
  });
  await withFetch(url => url.hostname === 'www.ebi.ac.uk' ? json(emptyEpmc) : new Response('', { status: 429 }), async () => {
    const value = await search(job, 's', [{ field: 'literature', value: 'thoracic surgery' }], sig());
    assert.equal(value.results[0]!.status, 'failed');
    assert.deepEqual(value.results[0]!.searchTrace!.services.map(s => s.status), ['rate-limit', 'ok']);
  });
  const saved = await store.get('w', job.id);
  assert.equal(saved.researchAttempts!.length, 2); assert.equal(saved.researchAttempts![0]!.searchTrace!.query, 'lung cancer');
  assert.doesNotMatch(JSON.stringify(saved), /tester@hospital/);
});
