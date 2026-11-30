import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { validateBrief } from '../src/briefs.ts';
import { renderBriefArtifacts } from '../src/brief-exports.ts';
import { buildPrompt } from '../src/draft.ts';
import { WorkbenchStore } from '../src/store.ts';
import { approvedPublicUrl, importPublicSource, searchPublicSources } from '../src/public-sources.ts';
import { requestedCount } from '../src/output-limits.ts';
import type { BriefDraft, BriefKind, Job } from '../src/types.ts';

const source = { id: 'S1', name: '公开资料测试夹具', sha256: 'fixture', text: 'The A1C test reflects average blood glucose over the past 3 months.', acquired: 'fulltext' as const, url: 'https://www.niddk.nih.gov/health-information/diagnostic-tests/a1c-test' };
const job = (kind: BriefKind): Job => ({ id: '10000000-0000-4000-8000-000000000000', workspaceId: 'w1', flow: 'conversation', kind, title: '测试问题', notes: '按任务交付成果', audience: '医务工作者', duration: 5, sources: [source], phase: 'running', revisions: [], briefRevisions: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
const citation = [{ sourceId: 'S1', quote: 'over the past 3 months' }];
const draft = (kind: BriefKind): BriefDraft => ({ kind, title: '测试成果', summary: '公开资料整理，待专业复核。', sections: [{ title: '说明', content: '仅复述已经取得的资料。', refs: citation }], papers: kind === 'literature' ? [{ title: '=危险公式测试', year: '2026', studyType: '官方资料示例', finding: '测试引用与导出，不作医学结论。', limitation: '夹具不能代表临床研究。', refs: citation }] : [], checks: ['clinical', 'medication'].includes(kind) ? [{ item: '资料适用性', detail: '需要专业人员结合地区与具体情况核对。', status: '待核对', refs: citation }] : [], faqs: kind === 'patient' ? [{ question: '检查反映多久？', answer: '资料反映的是过去一段时间的平均情况。', refs: citation }] : [], missing: ['需要核对实际适用范围'], reviewNotes: ['使用前由医务人员审核'] });

test('routes each conversation to its own deliverable without imposing teaching slides', () => {
  for (const kind of ['literature', 'clinical', 'medication', 'patient'] as const) {
    const prompt = buildPrompt(job(kind), 0);
    assert.match(prompt, /medical_workbench_publish/);
    assert.match(prompt, new RegExp(`当前任务类型=${kind}`));
    assert.match(prompt, /不要生成slides/);
    assert.doesNotMatch(prompt, /完成后调用medical_case_publish/);
  }
  assert.match(buildPrompt({ ...job('literature'), kind: 'teaching' }, 0), /medical_case_publish/);
});

test('rejects mismatched deliverables, fabricated evidence and automatic prescription approval', () => {
  const value = draft('medication'); assert.equal(validateBrief(value, job('medication')).kind, 'medication');
  assert.throws(() => validateBrief(value, job('clinical')), /类型/);
  const invented = structuredClone(value); invented.sections[0]!.refs[0]!.quote = 'safe to combine without monitoring';
  assert.throws(() => validateBrief(invented, job('medication')), /没有该原文/);
  const approved = structuredClone(value) as unknown as { checks: { status: string }[] }; approved.checks[0]!.status = '安全通过';
  assert.throws(() => validateBrief(approved, job('medication')), /不能自动批准/);
  const wrong = draft('patient'); wrong.papers = draft('literature').papers;
  assert.throws(() => validateBrief(wrong, job('patient')), /不应输出文献/);
  const empty = draft('literature'); empty.papers = []; empty.missing = [];
  assert.throws(() => validateBrief(empty, job('literature')), /检索限制/);
  assert.throws(() => validateBrief({ ...draft('patient'), title: '测试', summary: '测试' }, job('patient')), /占位稿/);
  assert.throws(() => validateBrief(draft('literature'), job('literature')), /原文题名/);
});

test('honors explicit output counts without confusing a slide edit with a new page limit', () => {
  const patient = { ...job('patient'), notes: '写3个简短问答' };
  assert.throws(() => validateBrief(draft('patient'), patient), /3个问答/);
  const teaching = { ...job('literature'), kind: 'teaching' as const, notes: '做三页教学PPT', turns: [{ id: 't', text: '修改第3页的讲稿', createdAt: '' }] };
  assert.equal(requestedCount(teaching, 'slides'), 3);
  teaching.turns.push({ id: 't2', text: '压缩成两页', createdAt: '' });
  assert.equal(requestedCount(teaching, 'slides'), 2);
  assert.match(buildPrompt(teaching, 0), /总共2页/);
});

test('reports wrong task arrays together before citation checks and identifies an exact missing reference field', () => {
  const wrong = draft('patient');
  wrong.papers = draft('literature').papers;
  wrong.checks = [{ item: '应由医生确认', detail: '缺少个体资料。', status: '核查线索', refs: [] }];
  assert.throws(() => validateBrief(wrong, job('patient')), error => error instanceof Error && /papers/.test(error.message) && /checks/.test(error.message) && /missing/.test(error.message));
  const clinical = draft('clinical'); clinical.checks[0]!.status = '核查线索'; clinical.checks[0]!.refs = [];
  assert.throws(() => validateBrief(clinical, job('clinical')), /draft\.checks\[0\]\.refs不能为空/);
});

test('delivers a requested patient article without mandatory FAQs while preserving explicit FAQ counts', () => {
  const article = { ...job('patient'), notes: '请写一篇微信公众号文章，附权威来源' };
  const value = draft('patient'); value.faqs = [];
  assert.equal(validateBrief(value, article).faqs.length, 0);
  assert.equal(validateBrief(value, job('patient')).faqs.length, 0);
  assert.throws(() => validateBrief(value, { ...article, notes: '写一篇科普文章并附3个问答' }), /患者问答|3个问答/);
  const converted = { ...article, notes: '给3个问答', turns: [{ id: 'latest', text: '改成一篇公众号文章', createdAt: '' }] };
  assert.equal(validateBrief(value, converted).faqs.length, 0);
  assert.equal(validateBrief(value, { ...article, notes: '依据卫健委官方问答制作一篇公众号文章' }).faqs.length, 0);
  assert.equal(validateBrief(value, { ...article, notes: '写公众号文章，不要附问答' }).faqs.length, 0);
});

test('exports editable Word tables, appropriate CSV and clean patient text without PPT', () => {
  const literature = renderBriefArtifacts(draft('literature'), job('literature'), 1);
  assert.deepEqual(Object.keys(literature).sort(), ['csv', 'docx', 'json', 'md']);
  assert.match(strFromU8(literature.csv!), /"'=危险公式测试"/);
  const document = strFromU8(unzipSync(literature.docx!)['word/document.xml']!);
  assert.match(document, /<w:tbl>/); assert.match(document, /文献与类型/);
  const patient = renderBriefArtifacts(draft('patient'), job('patient'), 1);
  assert.deepEqual(Object.keys(patient).sort(), ['docx', 'json', 'md']);
  assert.doesNotMatch(strFromU8(patient.md!), /\[S1\]/);
  assert.doesNotMatch(strFromU8(unzipSync(patient.docx!)['word/document.xml']!), /###/);
});

test('binds chat publication and sources to the active native session; keeps manual versions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'medical-chat-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => id === 'w1' ? { id, title: '夹具', path: directory } : undefined);
  const created = await store.create({ workspaceId: 'w1', kind: 'patient', flow: 'conversation', title: '通用患教', audience: '成年读者', duration: 5, notes: '解释公开资料', sources: [source] });
  await store.update('w1', created.id, j => { j.sessionId = 'session'; j.phase = 'running'; j.pendingTurnId = j.turns![0]!.id; });
  await assert.rejects(() => store.publishBrief('w1', created.id, draft('patient'), 0, 'assistant', 'other'), /原生会话/);
  await assert.rejects(() => store.addSources('w1', created.id, [source], 'other'), /原生会话/);
  const saved = await store.publishBrief('w1', created.id, draft('patient'), 0, 'assistant', 'session');
  assert.equal(saved.briefRevisions![0]!.turnId, saved.turns![0]!.id);
  assert.equal((await store.addSources('w1', created.id, [source], 'session')).length, 1);
  await assert.rejects(() => store.artifact('w1', created.id, 1, 'pptx'), /没有该类/);
  await assert.rejects(() => store.artifact('w1', created.id, 1, 'csv'), /没有该类/);
  await store.update('w1', created.id, j => { j.cancelled = true; });
  await assert.rejects(() => store.addSources('w1', created.id, [source], 'session'), /已停止/);
  await assert.rejects(() => store.publishBrief('w1', created.id, draft('patient'), 1, 'assistant', 'session'), /已停止/);
  await store.publishBrief('w1', created.id, { ...draft('patient'), title: '医生手动修订' }, 1, 'doctor');
  assert.equal((await store.get('w1', created.id)).briefRevisions!.length, 2);
  await assert.rejects(() => store.publishBrief('w1', created.id, draft('patient'), 1, 'doctor'), /已有新版本/);
  assert.equal((await store.artifact('w1', created.id, 1, 'docx')).subarray(0, 2).toString(), 'PK');
});

test('allows official HTTPS data only and checks every redirect before fetching', async () => {
  for (const url of ['http://www.niddk.nih.gov/x', 'https://127.0.0.1/', 'https://www.niddk.nih.gov.evil.test/', 'https://user:secret@www.niddk.nih.gov/x', 'https://www.niddk.nih.gov:8443/x']) assert.throws(() => approvedPublicUrl(url));
  let calls = 0;
  const fetcher = (async () => { calls++; return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/secret' } }); }) as typeof fetch;
  await assert.rejects(() => importPublicSource('https://www.niddk.nih.gov/x', new AbortController().signal, fetcher), /白名单/);
  assert.equal(calls, 1);
  const timeout = (async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }) as typeof fetch;
  await assert.rejects(() => importPublicSource('https://www.niddk.nih.gov/x', new AbortController().signal, timeout), /读取超时.*不要反复/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(() => importPublicSource('https://www.niddk.nih.gov/x', abort.signal, timeout), error => error instanceof Error && error.name === 'AbortError');
});

test('distinguishes real abstracts from metadata and reports absent label fields honestly', async () => {
  const fetcher = (async () => new Response(JSON.stringify({ resultList: { result: [{ title: 'Study A', pmid: '123', abstractText: '<p>Observed public abstract.</p>', pubYear: '2026' }, { title: 'Study B', pmid: '124' }] } }), { headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const rows = await searchPublicSources('literature', 'public topic', 2, new AbortController().signal, fetcher);
  assert.deepEqual(rows.map(r => r.acquired), ['abstract', 'metadata']);
  assert.match(rows[1]!.text, /不能推断具体研究结果/);
  const labels = (async () => new Response(JSON.stringify({ results: [{ openfda: { generic_name: ['EXAMPLE'] }, effective_time: '20260101', warnings: ['Public label fixture'] }] }))) as typeof fetch;
  const result = await searchPublicSources('drug-labels', 'example', 1, new AbortController().signal, labels);
  assert.equal(result[0]!.acquired, 'label'); assert.match(result[0]!.text, /不是中国本地审方/); assert.match(result[0]!.text, /不代表无相关风险/);
  const none = (async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })) as typeof fetch;
  assert.deepEqual(await searchPublicSources('drug-labels', 'example', 1, new AbortController().signal, none), []);
});

test('keeps existing 1.1.2 case job and its Office exports readable', async () => {
  const path = '/Users/zzoxd/ipollowork/ipollo-codex/output/medical-plugin-20261123/native-case-run';
  // This integration regression runs when the earlier local synthetic fixture is present.
  const fixture = join(path, '.ipollo-medical/jobs/29e27739-d80e-4efa-9e40-8500e87c6c88/job.json');
  const before = await readFile(fixture).catch(() => null); if (!before) return;
  const old = JSON.parse(before.toString()) as Job;
  const store = new WorkbenchStore(id => id === old.workspaceId ? { id, title: '旧版虚构病例', path } : undefined);
  const value = await store.get(old.workspaceId, old.id);
  assert.equal(value.revisions.length, 4);
  assert.equal((await store.artifact(old.workspaceId, old.id, 4, 'pptx')).subarray(0, 2).toString(), 'PK');
  assert.deepEqual(await readFile(fixture), before);
  assert.ok((await readdir(join(path, '.ipollo-medical/jobs', old.id))).includes('v1.docx'));
});
