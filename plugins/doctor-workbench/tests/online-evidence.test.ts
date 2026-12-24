import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { importPublicSource } from '../src/public-sources.ts';
import { PublicReadCache } from '../src/public-cache.ts';
import { readOfficialCandidates, searchOfficial } from '../src/official-search.ts';
import { blockText, textBlocks, selectedBlocks, evidenceRef } from '../src/source-evidence.ts';
import { sourceEvidenceLink, sourceReadingLevel } from '../src/source-access.ts';
import { validateBrief } from '../src/briefs.ts';
import { renderBriefArtifacts } from '../src/brief-exports.ts';
import { WorkbenchStore } from '../src/store.ts';
import type { Source, Job, BriefDraft, NativeContext } from '../src/types.ts';
import { registerConversationTools } from '../src/conversation-tools.ts';

const signal = () => new AbortController().signal;
const snapshot = (): Source => {
  const blocks = textBlocks('【PDF 第4页】\n公开夹具：成人示例中的食盐用量每日不宜超过5g。\n例外条件需要结合原文件核对。');
  return { id: 'S1', name: '公开测试夹具（非临床资料）', text: blockText(blocks), sha256: 'snapshot-a', url: 'https://www.nhc.gov.cn/test.pdf', acquired: 'fulltext', evidence: { publisher: '夹具', region: '中国', currentness: 'unconfirmed', originalSha256: 'original-a', selection: 'complete', blocks } };
};
const job = (): Job => ({ id: 'j', workspaceId: 'w', flow: 'conversation', kind: 'patient', title: '公开说明', notes: '请写一篇公众号文章', audience: '成年读者', duration: 5, sources: [snapshot()], phase: 'running', revisions: [], createdAt: '', updatedAt: '' });
const draft = (): BriefDraft => ({ kind: 'patient', title: '公开资料说明', summary: '测试证据追溯，非临床建议。', sections: [{ title: '说明', content: '测试材料中的记录是每日5克。', refs: [{ sourceId: 'S1', quote: '食盐用量每日不宜超过5g' }] }], papers: [], checks: [], faqs: [], missing: [], reviewNotes: ['医务人员复核'], evidenceReview: { coverage: [{ requirement: '说明记录', sectionTitles: ['说明'], status: 'covered', note: '对应测试正文' }], quantities: [{ claim: '测试记录值', valueText: '不宜超过5g', conditions: '仅为成人示例；按日计，单位克', exceptions: '需要核对原文件', refs: [{ sourceId: 'S1', quote: '食盐用量每日不宜超过5g' }] }], warnings: [] } });

test('official search filters aliases, spoofed domains, duplicates and distinguishes candidates from evidence', async () => {
  let requested = '';
  const web: NativeContext['web'] = { async search(input) { requested = input.query; return { truncated: false, sources: [
    { title: '官方夹具', url: 'https://nhc.gov.cn/example', publishedAt: '2026-01-01' },
    { url: 'https://nhc.gov.cn/example#part' }, { url: 'https://www.nhc.gov.cn.evil.test/document' },
    { url: 'http://www.nhc.gov.cn/document' }, { url: 'https://www.niddk.nih.gov/document' },
  ] }; } };
  const value = await searchOfficial(web, '糖尿病 饮食', 'china', 5, undefined, signal());
  assert.equal(value.candidates.length, 1); assert.match(requested, /site:www.nhc.gov.cn/);
  assert.equal(value.candidates[0]!.readingLevel, '候选结果，尚未读取原文');
  assert.equal(value.candidates[0]!.searchDateHint, '2026-01-01');
  await assert.rejects(() => searchOfficial(web, '姓名：李某 手机号：13800138000', 'china', 2, undefined, signal()), /通用医学主题词/);
  await assert.rejects(() => searchOfficial(undefined, '饮食', 'china', 2, undefined, signal()), /暂未连接/);
});

test('official search checks and executes against the same model provider route', async () => {
  const routes: (string | undefined)[] = [];
  const web: NativeContext['web'] = {
    async searchReady(provider) { routes.push(provider); return provider !== 'unavailable'; },
    async search(request) { routes.push(request.llmProvider); return { sources: [], truncated: false }; },
  };
  await searchOfficial(web, '公开资料', 'china', 2, 'deepseek-account', signal());
  await searchOfficial(web, '公开资料', 'china', 2, undefined, signal());
  await assert.rejects(searchOfficial(web, '公开资料', 'china', 2, 'unavailable', signal()), /尚未取得可用授权/);
  assert.deepEqual(routes, ['deepseek-account', 'deepseek-account', undefined, undefined, 'unavailable']);
});

test('official research keeps entry links separate and reads the next candidate after a timeout', async () => {
  const entry = 'https://www.nice.org.uk/guidance/relevant';
  const timedOut = 'https://www.who.int/example-guideline';
  const alternate = 'https://kdigo.org/example-guideline.pdf';
  const tried: string[] = [];
  const result = await readOfficialCandidates([{ url: entry }, { url: timedOut }, { url: alternate }], [], 'international', async url => {
    tried.push(url);
    if (url === timedOut) throw Error('读取超时');
    return { name: '示例指南', acquired: 'fulltext', url, text: '可核对的原文', sha256: 'snapshot',
      evidence: { publisher: '官方示例', region: '国际', originalSha256: 'original', currentness: 'unconfirmed', selection: 'excerpts', blocks: [] } };
  }, signal());
  assert.deepEqual(tried, [timedOut, alternate]);
  assert.deepEqual(result.entries, [entry]);
  assert.match(result.failures[0] ?? '', /读取超时/);
  assert.equal(result.source?.url, alternate);
  assert.equal(result.source?.evidence?.currentness, 'unconfirmed');
});

test('imports official Word attachments and keeps publisher previews at the abstract level', async () => {
  const abstract = '公开摘要用于定位题目和概要信息，详细方法、结果与推荐条文需要另行核对。';
  const journal = 'https://rs.yiigle.com/cmaid/1305825';
  const preview = '<title>公开期刊页</title><meta name="eprints.abstract" content="null ' + abstract + '">' +
    '<p>试读结束，您可以通过登录机构账户或个人账户后获取全文阅读权限。</p>';
  const entry = await importPublicSource(journal, signal(), async () => new Response(preview));
  assert.equal(entry.acquired, 'abstract');
  assert.equal(entry.evidence?.selection, 'excerpts');
  assert.ok(entry.text.includes(abstract) && !entry.text.includes('试读结束'));
  const document = '药品说明书修订附件是发布机构的独立原始材料。';
  const file = zipSync({ 'word/document.xml': strToU8('<w:document><w:p><w:t>' + document + '</w:t></w:p></w:document>') });
  const result = await importPublicSource('https://www.nmpa.gov.cn/public/example.docx', signal(), async () => new Response(new Uint8Array(file)));
  assert.equal(result.acquired, 'fulltext');
  assert.ok(result.text.includes(document));
  const cde = 'https://www.cde.org.cn/main/news/viewInfoCommon/example';
  await assert.rejects(importPublicSource(cde, signal(), async () => new Response('<script>window.page={}</script>')), /已定位官方入口/);
  await assert.rejects(importPublicSource('https://www.nmpa.gov.cn/public/example.html', signal(), async () => new Response('blocked', { status: 412 })), /官方页只保留入口/);
});

test('bibliographic results pages remain discovery only and individual PubMed records remain abstracts', async () => {
  const entry = 'https://pubmed.ncbi.nlm.nih.gov/?term=HFpEF';
  const legacy = { ...snapshot(), url: entry };
  assert.equal(sourceReadingLevel(legacy), '检索入口，仅供定位');
  assert.equal(sourceEvidenceLink(legacy), undefined);
  assert.equal(evidenceRef(legacy, '食盐用量每日不宜超过5g'), undefined);
  for (const link of [entry, 'https://europepmc.org/search?query=HFpEF', 'https://pmc.ncbi.nlm.nih.gov/search/?term=HFpEF']) {
    await assert.rejects(importPublicSource(link, signal(), async () => { throw Error('a listing must never be downloaded as evidence'); }), /检索入口或结果列表/);
  }
  const article = 'https://pubmed.ncbi.nlm.nih.gov/123/';
  const result = await importPublicSource(article, signal(), async input => {
    assert.equal(String(input), article);
    return new Response('<meta name="citation_pmid" content="123"><meta name="citation_title" content="Public trial">' +
      '<meta name="citation_doi" content="10.1234/trial"><div id="eng-abstract"><p>Actual abstract text.</p></div>' +
      '<p>Related result example must not be part of the abstract.</p>');
  });
  assert.equal(result.research?.doi, '10.1234/trial');
  assert.equal(sourceReadingLevel({ id: 'S2', ...result }), '摘要');
  assert.equal(sourceEvidenceLink({ id: 'S2', ...result }), article);
  assert.match(result.text, /实际取得摘要[\s\S]+Actual abstract text/);
  assert.doesNotMatch(result.text, /Related result/);
  assert.equal(sourceEvidenceLink(snapshot(), 4), 'https://www.nhc.gov.cn/test.pdf#page=4');
});

test('volatile cache enforces bytes, LRU and TTL without deleting retained snapshots', () => {
  let now = 0; const cache = new PublicReadCache<{ bytes: Uint8Array }>(6, 10, () => now, 2);
  const source = snapshot(); cache.set('a', { bytes: new Uint8Array(3) }); cache.set('b', { bytes: new Uint8Array(3) });
  assert.ok(cache.get('a')); cache.set('c', { bytes: new Uint8Array(3) }); assert.equal(cache.get('b'), undefined);
  now = 10; assert.equal(cache.get('a'), undefined); cache.clear();
  assert.equal(evidenceRef(source, '不宜超过5g')?.location?.page, 4);
});

test('focused selection includes matching late pages, preserves coordinates and stays bounded', () => {
  const blocks = textBlocks(Array.from({ length: 65 }, (_, i) => `【PDF 第${i + 1}页】\n` + '一般段落。'.repeat(300) + (i === 60 ? '\n水果份量与可食部重量出现在此页。' : '')).join('\n'));
  const chosen = selectedBlocks(blocks, '水果份量 可食部');
  assert.ok(chosen.some(b => b.page === 61 && /水果份量/.test(b.text)));
  assert.ok(blockText(chosen).length < 40_000);
  const s = { ...snapshot(), text: blockText(chosen), evidence: { ...snapshot().evidence!, blocks: chosen, selection: 'excerpts' as const } };
  assert.equal(evidenceRef(s, '水果份量与可食部重量')?.location?.page, 61);
});

test('imports cache actual bytes, preserve acquisition time and refresh changed originals', async () => {
  let calls = 0; const cache = new PublicReadCache<any>();
  const fetcher = (async () => { calls++; return new Response('<title>官方夹具 2023年版</title><p>' + '公开资料正文。'.repeat(30) + calls + '</p>', { headers: { 'content-type': 'text/html' } }); }) as typeof fetch;
  const a = await importPublicSource('https://www.chinacdc.cn/fixture', signal(), fetcher, { cache });
  const b = await importPublicSource('https://www.chinacdc.cn/fixture', signal(), fetcher, { cache });
  assert.equal(calls, 1); assert.equal(a.retrievedAt, b.retrievedAt); assert.equal(a.evidence?.edition, '2023年版');
  assert.equal(a.evidence?.currentness, 'unconfirmed');
  const c = await importPublicSource('https://www.chinacdc.cn/fixture', signal(), fetcher, { cache, refresh: true });
  assert.equal(calls, 2); assert.notEqual(a.evidence?.originalSha256, c.evidence?.originalSha256);
});

test('publisher DOI imports require an exact public PMC record and readable article', async () => {
  const doi = '10.1056/nejmoa2212663';
  const called: URL[] = [];
  const fetcher = (async input => {
    const url = new URL(String(input)); called.push(url);
    if (url.pathname.includes('/idconv/')) {
      assert.equal(url.searchParams.get('ids'), doi);
      return Response.json({ records: [{ doi, pmcid: 'PMC10685906', pmid: 36688507 }] });
    }
    return new Response('<title>Trial report</title><article><h2>Methods</h2><p>' + 'Methods fixture. '.repeat(10) + '</p><h2>Results</h2><p>Published trial results.</p></article>', { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  const loaded = await importPublicSource('https://www.nejm.org/doi/full/10.1056/NEJMoa2212663', signal(), fetcher);
  assert.equal(loaded.acquired, 'fulltext');
  assert.equal(loaded.research?.doi, doi);
  assert.equal(loaded.url, 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10685906/');
  assert.ok(called.every(url => url.hostname === 'pmc.ncbi.nlm.nih.gov'));
  await assert.rejects(importPublicSource('https://www.nejm.org/doi/full/10.1056/NEJMoa2212663', signal(), async () =>
    Response.json({ records: [{ doi: '10.1234/different', pmcid: 'PMC10685906' }] })), /未返回此 DOI/);
});

test('publication computes locations itself, rejects fabricated numbers and preserves incomplete coverage', () => {
  const value = validateBrief(draft(), job());
  assert.equal(value.sections[0]!.refs[0]!.location?.page, 4);
  assert.equal(value.evidenceReview!.quantities[0]!.refs[0]!.location?.snapshotSha256, 'snapshot-a');
  const changed = draft(); changed.evidenceReview!.quantities[0]!.valueText = '不宜超过10g';
  assert.throws(() => validateBrief(changed, job()), /必须逐字见于/);
  const missing = draft(); missing.evidenceReview!.coverage.push({ requirement: '水果份量', sectionTitles: [], status: 'gap', note: '尚未取得对应依据' });
  assert.ok(validateBrief(missing, job()).evidenceReview!.warnings.some(w => /待补充：水果份量/.test(w)));
  const invalid = draft(); invalid.evidenceReview!.coverage[0]!.sectionTitles = ['不存在'];
  assert.throws(() => validateBrief(invalid, job()), /不存在的章节/);
  const debug = draft(); debug.sections[0]!.content += '本工具白名单限制。';
  assert.throws(() => validateBrief(debug, job()), /内部工具说明/);
});

test('audit artifact contains used evidence and never claims medical validation', () => {
  const j = job(); j.sources.push({ ...snapshot(), id: 'S2', name: '未引用的资料' });
  const value = validateBrief(draft(), j); const files = renderBriefArtifacts(value, j, 1);
  const archive = JSON.parse(new TextDecoder().decode(files.json));
  assert.equal(archive.medicalFactsValidated, false);
  assert.deepEqual(archive.sources.map((s: Source) => s.id), ['S1']);
  assert.equal(archive.citations[0].location.page, 4);
});

test('refreshing one source never rewrites old source identity or citation snapshots', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-evidence-')); t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => id === 'w' ? { id, title: '公开夹具', path } : undefined);
  const j = await store.create({ workspaceId: 'w', flow: 'conversation', kind: 'patient', title: '公开说明', notes: '写公众号文章', audience: '成年人', duration: 5, sources: [snapshot()] });
  await store.update('w', j.id, x => { x.sessionId = 's'; x.phase = 'running'; });
  const changed = { ...snapshot(), evidence: { ...snapshot().evidence!, originalSha256: 'original-b' } };
  const { id: _id, ...source } = changed;
  const added = await store.addSources('w', j.id, [source], 's');
  assert.equal(added[0]!.id, 'S2');
  assert.equal((await store.get('w', j.id)).sources[0]!.evidence?.originalSha256, 'original-a');
});

test('registered official search enforces native session ownership before any outbound lookup', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-search-binding-')); t.after(() => rm(path, { recursive: true, force: true }));
  const workspace = { id: 'w', title: '公开夹具', path };
  const store = new WorkbenchStore(id => id === 'w' ? workspace : undefined);
  const j = await store.create({ workspaceId: 'w', flow: 'conversation', kind: 'patient', title: '公开说明', notes: '写公众号文章', audience: '成年人', duration: 5, sources: [] });
  await store.update('w', j.id, x => { x.sessionId = 'allowed'; x.phase = 'running'; });
  const tools = new Map<string, any>(); let calls = 0;
  const ctx = { effect() {}, get() {}, workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }] }, tools: { register(tool: any) { tools.set(tool.name, tool); } }, web: { async search() { calls++; return { sources: [{ title: '官方夹具', url: 'https://www.nhc.gov.cn/fixture' }], truncated: false }; } } } as unknown as NativeContext;
  registerConversationTools(ctx, store, signal());
  const search = tools.get('medical_official_search');
  const args = { jobId: j.id, query: '糖尿病饮食', region: 'china', limit: 2 };
  const execution = (id: string) => ({ agent: { id, session: { id: 'fixture', header: { cwd: path } } }, signal: signal() });
  await assert.rejects(() => search.execute(args, execution('other')), /本次任务/); assert.equal(calls, 0);
  const value = await search.execute(args, execution('allowed')); assert.equal(calls, 1); assert.equal(value.candidates.length, 1);
  assert.equal((await store.get('w', j.id)).sources.length, 0);
  await store.update('w', j.id, x => { x.cancelled = true; });
  await assert.rejects(() => search.execute(args, execution('allowed')), /任务已停止/); assert.equal(calls, 1);
});

test('acquisition and reread return lossless JSON accepted by the native output boundary', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-output-contract-')); t.after(() => rm(path, { recursive: true, force: true }));
  const workspace = { id: 'w', title: '公开夹具', path }; const tools = new Map<string, any>();
  const store = new WorkbenchStore(id => id === 'w' ? workspace : undefined);
  const j = await store.create({ workspaceId: 'w', flow: 'conversation', kind: 'patient', title: '公开说明', notes: '写文章', audience: '成年人', duration: 5, sources: [] });
  await store.update('w', j.id, x => { x.sessionId = 's'; x.phase = 'running'; });
  const ctx = { effect() {}, workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }] }, tools: { register(x: any) { tools.set(x.name, x); } } } as unknown as NativeContext;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response('<title>公开测试夹具2023年版</title><p>' + '仅验证工具返回格式。'.repeat(25) + '</p>', { headers: { 'content-type': 'text/html' } })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  registerConversationTools(ctx, store, signal());
  const exec = { agent: { id: 's', session: { id: 'fixture', header: { cwd: path } } }, signal: signal() };
  const acquired = await tools.get('medical_source_import').execute({ jobId: j.id, url: 'https://www.nhc.gov.cn/fixture', focus: '工具格式' }, exec);
  assert.deepEqual(JSON.parse(JSON.stringify(acquired)), acquired);
  assert.equal(acquired.sources[0].evidence.publisher, '国家卫生健康委');
  assert.equal('blocks' in acquired.sources[0].evidence, false);
  const read = await tools.get('medical_sources_read').execute({ jobId: j.id, sourceIds: [acquired.sources[0].sourceId] }, exec);
  assert.deepEqual(JSON.parse(JSON.stringify(read)), read);
  assert.equal(read.sources[0].text, acquired.sources[0].text);
});
