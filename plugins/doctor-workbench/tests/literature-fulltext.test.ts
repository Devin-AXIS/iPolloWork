import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { authorizedLiteratureFile, literatureAcquisition } from '../src/literature-fulltext.ts';
import { readJats } from '../src/literature-jats.ts';
import { evidenceInventory } from '../src/literature-composition.ts';
import { paperSource, researchSearch } from '../src/research.ts';
import { runResearchSop } from '../src/research-sop.ts';
import type { WritingRuntime } from '../src/research-writing.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import { WorkbenchStore } from '../src/store.ts';
import { registerConversationTools } from '../src/conversation-tools.ts';
import type { NativeContext, Source, ToolExecution } from '../src/types.ts';

const paperTitle = 'A public treatment review and sensitivity analysis';
const abstract = 'The abstract summarizes outcome direction and leaves the supplementary results unspecified.';
const methods = 'Paired reviewers prespecified the sensitivity analysis and compared the study populations.';
const eligibility = 'Studies were included if they were randomized trials in adults with the condition.';
const reviewLimitation = 'The small number of eligible trials restricts the precision of the pooled result.';
const doi = '10.1234/example';
const pmcid = 'PMC12345678';
const version = pmcid + '.1';
const openUrl = 'https://creativecommons.org/licenses/by/4.0/';
const title = (pmid: string) => pmid === '12345678' ? paperTitle : 'A separate treatment review';
const card = (pmid: string) => paperSource({
  title: title(pmid), abstract, pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/', europePmcUrl: '', doiUrl: '', pmcUrl: '', pmid, doi: pmid === '12345678' ? doi : '10.1234/separate',
  year: '2024', journal: 'Example', design: 'Systematic Review', pubTypes: [], sources: ['Example'],
}, '2026-01-01T00:00:00Z');

function fixture(license = openUrl, pmid = '12345678') {
  return '<article xmlns:xlink="http://www.w3.org/1999/xlink">' +
  '<front><article-meta><article-id pub-id-type="pmid">' + pmid + '</article-id><article-id pub-id-type="pmcid">' + pmcid + '</article-id>' +
  '<article-id pub-id-type="doi">' + doi + '</article-id><article-id pub-id-type="pmcid-ver">' + version + '</article-id>' +
  '<title-group><article-title>' + paperTitle + '</article-title></title-group>' +
  '<permissions><license xlink:href="' + license + '"/></permissions><abstract><p>' + abstract + '</p></abstract></article-meta></front>' +
  '<body><sec><title>Methods</title><p>' + methods + '</p><p>' + eligibility + '</p></sec>' +
  '<sec><title>Results</title><p>The prespecified outcome was observed under the recorded comparison.</p></sec>' +
  '<sec><title>Discussion</title><p>' + reviewLimitation + '</p></sec></body>' +
  '<back><app-group><app><title>Supplementary Materials</title><p>The supporting data are available to download.</p>' +
  '<supplementary-material><media xlink:href="supplement.zip"/></supplementary-material></app></app-group></back>' +
  '<floats-group><table-wrap><label>Table 2</label><caption><p>Prespecified comparative outcome.</p></caption>' +
  '<table><tbody><tr><th>Outcome</th><th>Difference (kg)</th></tr><tr><td>Weight change</td><td>−5.2</td></tr></tbody></table>' +
  '</table-wrap></floats-group></article>';
}

test('PMC JATS license_ref text grants only a recognized open license', () => {
  function pmcLicense(url: string) {
    return fixture().replace(`<license xlink:href="${openUrl}"/>`,
      `<license><license_ref specific-use="textmining">${url}</license_ref></license>`);
  }
  assert.equal(readJats(pmcLicense(openUrl)).license, 'CC BY 4.0');
  assert.equal(readJats(pmcLicense('https://creativecommons.org/licenses/by-nc/4.0/')).license, undefined);
});

test('open article and verified supplement remain separately citable while unavailable papers keep their abstracts', async t => {
  const path = await mkdtemp(join(tmpdir(), 'literature-fulltext-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => ({ id, title: id, path }));
  const saved = await store.create({ workspaceId: 'w', kind: 'literature', title: 'Evidence', audience: '医生', notes: '公开医学调研', duration: 5,
    sources: [card('12345678'), card('87654321')].map((paper, index) => ({ ...paper, id: 'S' + (index + 1) })) });
  const task = await store.update('w', saved.id, job => { Object.assign(job, { sessionId: 's', phase: 'running', native: true, activeNative: true, materialScope: 'public' }); });
  const zip = Buffer.from(zipSync({ 'appendix.txt': strToU8('The subgroup sensitivity analysis used the prespecified outcome definition.') }));
  const checksum = createHash('md5').update(zip).digest('hex');
  const requested: string[] = [];
  const fetcher: typeof fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    requested.push(url.pathname);
    if (url.pathname.includes('/idconv/')) return Response.json({ records: url.searchParams.get('ids') === '12345678' ? [{ pmid: 12345678, doi, pmcid }] : [{ pmid: 87654321 }] });
    if (url.pathname === '/api/oai/v1/mh/') return new Response(fixture());
    if (url.pathname === '/metadata/' + version + '.json') return Response.json({ pmcid, pmid: 12345678, doi, version: 1, license_code: 'CC BY',
      is_manuscript: false, is_retracted: false, media_urls: ['s3://pmc-oa-opendata/' + version + '/supplement.zip?md5=' + checksum] });
    if (url.pathname === '/' + version + '/supplement.zip') return new Response(zip);
    throw Error('unexpected source');
  };
  const acquire = literatureAcquisition(store, async () => ({}), fetcher);
  const job = await acquire(task, ['S1', 'S2'], AbortSignal.timeout(3000));
  assert.deepEqual(job.sources.slice(0, 2), task.sources);
  const [body, supplement] = job.sources.slice(2);
  assert.equal(body?.id, 'S3');
  assert.equal(supplement?.id, 'S4');
  assert.equal(body.literatureDocument?.paperSourceId, 'S1');
  assert.equal(body.literatureDocument?.license, 'CC BY 4.0');
  assert.equal(supplement.literatureDocument?.part, 'supplement');
  const ref = evidenceRef(body, 'Weight change | −5.2');
  assert.equal(ref?.location?.table, 'Table 2');
  assert.equal(ref?.location?.tableRow, 2);
  assert.equal(ref?.location?.snapshotSha256, body.sha256);
  assert.ok(evidenceInventory([body]).some(item => item.ref.location?.heading === 'Methods' && item.ref.quote === methods));
  assert.deepEqual(job.fullTextAttempts?.map(item => [item.status, item.sourceIds]), [['取得正文', ['S3', 'S4']], ['未查到公开全文', []]]);
  assert.equal(job.fullTextAttempts?.[0]?.supplements?.[0]?.status, '已取得');
  type ReadTool = { execute(args: { sourceIds: string[]; blockIds: string[] }, exec: ToolExecution): Promise<{ sources: { text: string }[] }> };
  const tools = new Map<string, ReadTool>();
  const context = { effect() {}, workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ id: 'w', title: 'Evidence', sessionIds: ['fixture'], defaultEnvironmentId: path }] },
    tools: { register(tool: ReadTool & { name: string }) { tools.set(tool.name, tool); } },
  } as unknown as NativeContext;
  const signal = AbortSignal.timeout(2000);
  registerConversationTools(context, store, signal, async () => ({ job }));
  const table = await tools.get('medical_sources_read')!.execute({ sourceIds: ['S3'], blockIds: [ref!.location!.blockId] }, {
    signal, agent: { id: 's', session: { id: 'fixture', header: { cwd: path } } },
  });
  assert.match(table.sources[0]!.text, /Table 2 第2行[\s\S]*Weight change \| −5\.2/);
  assert.doesNotMatch(table.sources[0]!.text, /Paired reviewers/);

  const count = requested.length;
  await acquire(task, ['S1', 'S2'], AbortSignal.timeout(3000));
  assert.equal(requested.length, count);
  const latest = JSON.parse(await readFile(join(path, '.ipollo-medical', 'jobs', job.id, 'job.json'), 'utf8'));
  assert.equal(latest.sources.length, 4);
});

test('missing permission, mismatched IDs and unsafe document destinations do not enter the task', async t => {
  const path = await mkdtemp(join(tmpdir(), 'literature-permission-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => ({ id, title: id, path }));
  const saved = await store.create({ workspaceId: 'w', kind: 'literature', title: 'Evidence', audience: '医生', notes: '公开医学调研', duration: 5,
    sources: [{ ...card('12345678'), research: { ...card('12345678').research!, pmcid }, id: 'S1' }] });
  const task = await store.update('w', saved.id, job => { Object.assign(job, { sessionId: 's', phase: 'running', native: true, activeNative: true, materialScope: 'public' }); });
  let scenario = 'wrong';
  let unrelatedFetches = 0;
  const fetcher: typeof fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'www.ebi.ac.uk') return new Response('', { status: 404 });
    if (url.pathname !== '/api/oai/v1/mh/') { unrelatedFetches++; return new Response(''); }
    if (scenario === 'wrong') return new Response(fixture(openUrl, '99999999'));
    if (scenario === 'permission') return new Response(fixture('https://creativecommons.org/licenses/by-nc/4.0/'));
    return Response.redirect('https://example.org/redirected.xml');
  };
  const acquire = literatureAcquisition(store, async () => ({}), fetcher);
  for (const [name, status] of [['wrong', '读取失败'], ['permission', '未确认自动读取许可'], ['redirect', '读取失败']]) {
    scenario = name!;
    const job = await acquire(task, ['S1'], AbortSignal.timeout(9000), true);
    assert.equal(job.sources.length, 1);
    assert.equal(job.fullTextAttempts?.[0]?.status, status);
  }
  assert.equal(unrelatedFetches, 0);
  assert.equal(readJats(fixture()).supplements.length, 1);
  assert.throws(() => readJats('<!DOCTYPE article [<!ENTITY secret SYSTEM "file:///example">]><article>&secret;</article>'));
  const material = { id: 'S0', name: 'authorized.txt', text: 'A distinct file that does not carry the paper identity. '.repeat(40), sha256: 'test' };
  assert.throws(() => authorizedLiteratureFile(task.sources[0]!, material, 'article', Buffer.from(material.text)), /核对论文标识/);
});

test('an OA manuscript supplement can be attached on retry without replacing the original article', async t => {
  const path = await mkdtemp(join(tmpdir(), 'literature-manuscript-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => ({ id, title: id, path }));
  const source = card('12345678');
  const saved = await store.create({ workspaceId: 'w', kind: 'literature', title: 'Evidence', audience: '医生', notes: '公开医学调研', duration: 5,
    sources: [{ ...source, research: { ...source.research!, pmcid }, id: 'S1' }] });
  const task = await store.update('w', saved.id, job => { Object.assign(job, { sessionId: 's', phase: 'running', native: true, activeNative: true, materialScope: 'public' }); });
  const manuscript = 'EMS123456';
  const appendix = zipSync({ 'appendix.txt': strToU8('Supplementary Table 6 tabulates safety outcomes by the primary diagnosis.') });
  const checksum = createHash('md5').update(appendix).digest('hex');
  let requests = 0;
  let fileRequests = 0;
  let authorized = false;
  const fetcher: typeof fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests++;
    if (url.pathname === '/api/oai/v1/mh/') {
      const article = fixture().replace('<article-meta>', '<article-meta><article-id pub-id-type="manuscript-id">' + manuscript + '</article-id>');
      return new Response('<OAI-PMH><responseDate>' + requests + '</responseDate>' + article + '</OAI-PMH>');
    }
    if (url.pathname === '/metadata/' + version + '.json') return Response.json({ pmcid, pmid: 12345678, doi, version: 1, license_code: 'CC BY',
      is_pmc_openaccess: true, is_manuscript: true, mid: authorized ? manuscript : 'EMS999999',
      media_urls: ['s3://pmc-oa-opendata/' + version + '/supplement.zip?md5=' + checksum] });
    if (url.pathname === '/' + version + '/supplement.zip') { fileRequests++; return new Response(Buffer.from(appendix)); }
    throw Error('unexpected source');
  };
  const acquire = literatureAcquisition(store, async () => ({}), fetcher);
  const signal = AbortSignal.timeout(6000);
  const before = await acquire(task, ['S1'], signal);
  assert.equal(before.sources.length, 2);
  assert.equal(before.fullTextAttempts?.[0]?.supplements?.[0]?.status, '未取得');
  assert.equal(fileRequests, 0);
  authorized = true;
  const previousRequests = requests;
  await acquire(task, ['S1'], signal);
  assert.equal(requests, previousRequests);
  const after = await acquire(task, ['S1'], signal, true);
  assert.equal(fileRequests, 1);
  assert.deepEqual(after.sources.slice(0, 2), before.sources);
  assert.deepEqual(after.fullTextAttempts?.[0]?.sourceIds, ['S2', 'S3']);
  assert.equal(after.fullTextAttempts?.[0]?.supplements?.[0]?.status, '已取得');
  assert.equal(after.sources[2]?.literatureDocument?.version, version);
  assert.match(after.sources[2]?.text ?? '', /safety outcomes by the primary diagnosis/);
});

test('an accepted full-text source supersedes abstract screening and owns the new report citations', async t => {
  const path = await mkdtemp(join(tmpdir(), 'literature-fulltext-sop-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => ({ id, title: id, path }));
  const question = '请完整调研慢病干预，只查系统综述，输出 Excel 和证据时间线';
  const first = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: question, audience: '医生',
    notes: question, duration: 5, sources: [] });
  let job = await store.update('w', first.id, row => { Object.assign(row, { sessionId: 's', native: true, activeNative: true,
    phase: 'running', materialScope: 'public', sopEnabled: true, nativeTurn: 1, model: { provider: 'test', model: 'test' } }); });
  const search = researchSearch(store, async () => ({ sources: [card('12345678')], total: 1 }));
  const taskCard = { audience: '医生', purpose: '核对结局', depth: '完整调研', deliverable: '报告', population: '成年慢病患者',
    intervention: '受评干预', comparison: '对照干预', outcomes: ['结局方向'], period: '全部', languages: '英文', include: ['成人综述'], exclude: ['儿童研究'], assumptions: [] };
  const runtime: WritingRuntime = { async *stream(input) {
    const { data } = JSON.parse(input.messages[0].content[0].text);
    let value: unknown;
    if (input.system.includes('拟定任务卡')) value = taskCard;
    else if (input.system.includes('转换成可实际提交的词')) value = { disease: ['chronic disorder'], intervention: ['treatment'], china: '慢性病研究', international: 'chronic disorder review' };
    else if (input.system.includes('按PICO、年代')) {
      const record = data.records[0];
      const basis = record.acquired === 'fulltext' ? methods : abstract;
      if (record.acquired === 'fulltext') assert.match(record.text, /Methods/);
      value = [{ sourceId: record.id, decision: '纳入', reason: '主题相关的系统综述', extraction: { '主要终点或研究问题': basis }, basis }];
    } else if (input.system.includes('逐篇评价')) {
      const record = data.records[0];
      assert.equal(record.reading, '正文');
      const passages = record.passages as { id: string; quote: string; kind: string }[];
      const method = passages.find(piece => piece.kind === '方法' && piece.quote === eligibility);
      const boundary = passages.find(piece => piece.kind === '边界' && piece.quote === reviewLimitation);
      assert.ok(method && boundary, '全文可回查研究纳入方法与原作者局限');
      value = [{ sourceId: record.id, design: '随机试验系统综述', role: '用于综合目标疾病成人的随机试验证据。',
        limitation: '原作者指出，合格试验数较少，限制了汇总估计的精度。', methodIds: [method.id], limitationIds: [boundary.id] }];
    } else if (input.system.includes('按titles顺序写中文章节')) {
      const selection = data.evidence.find((row: { quote: string }) => row.quote === methods || row.quote === abstract);
      assert.ok(selection);
      value = { reportTitle: '慢病干预综述', sections: data.titles.map((title: string) => ({ title,
        sentences: [{ text: selection.quote === methods ? '研究预先设计了敏感性分析。' : '摘要给出了结局方向。', outcomeIndex: null, paragraph: 1, evidence: [selection.id] }] })), missing: [] };
    } else throw Error('unexpected model call');
    yield { type: 'text-delta', text: JSON.stringify(value) };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } };
  const signal = AbortSignal.timeout(9000);
  job = await runResearchSop(store, search, runtime, job, 's', signal);
  assert.equal(job.researchSop?.quality?.[0]?.status, '资料不足');
  const previous = new Map<string, Buffer>();
  for (const fmt of ['md', 'docx', 'csv', 'json', 'xlsx', 'html']) previous.set(fmt, await store.artifact('w', job.id, 1, fmt));
  job = await store.update('w', job.id, row => { row.nativeTurn = 2; row.pendingTurnId = 'next'; row.turns!.push({
    id: 'next', text: '补取全文并更新报告', createdAt: row.updatedAt }); });
  const fetcher: typeof fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.includes('/idconv/')) return Response.json({ records: [{ pmid: 12345678, doi, pmcid }] });
    if (url.pathname.includes('/oai/')) return new Response(fixture());
    return new Response('', { status: 404 });
  };
  const refreshed = await runResearchSop(store, search, runtime, job, 's', signal, undefined, {
    acquire: literatureAcquisition(store, async () => ({}), fetcher), refresh: true,
  });
  assert.equal(refreshed.researchSop?.release?.version, 2);
  assert.equal(refreshed.researchSop?.preliminaryScreening?.[0]?.sourceId, 'S1');
  assert.deepEqual(refreshed.researchSop?.screening?.map(row => row.sourceId), ['S2']);
  const quality = refreshed.researchSop?.quality?.[0];
  assert.ok(quality);
  assert.equal(quality.status, '已完成初评');
  assert.equal(quality.certainty, '正文支持初评');
  assert.equal(quality.methodRefs?.[0]?.quote, eligibility);
  assert.equal(quality.methodRefs?.[0]?.sourceId, 'S2');
  assert.equal(quality.methodRefs?.[0]?.location?.heading, 'Methods');
  assert.equal(quality.limitationRefs?.[0]?.quote, reviewLimitation);
  assert.equal(quality.limitationRefs?.[0]?.sourceId, 'S2');
  assert.equal(quality.limitationRefs?.[0]?.location?.heading, 'Discussion');
  assert.equal(refreshed.researchSop?.searches?.length, job.researchSop?.searches?.length);
  const report = JSON.parse((await store.artifact('w', job.id, 2, 'json')).toString());
  assert.ok(report.claimEvidence.some((item: { refs: { sourceId: string; location: { heading?: string } }[] }) =>
    item.refs.some(ref => ref.sourceId === 'S2' && ref.location.heading === 'Methods')));
  assert.equal(report.fullTextAttempts[0].status, '取得正文');
  assert.ok(report.sources.find((item: Source) => item.id === 'S2')?.evidence?.blocks.some((item: { table?: string }) => item.table));
  assert.doesNotMatch((await store.artifact('w', job.id, 2, 'md')).toString(), /正文、表格与补充材料取得情况/);
  for (const [fmt, bytes] of previous) assert.deepEqual(await store.artifact('w', job.id, 1, fmt), bytes);
});
