import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { WorkbenchStore } from '../src/store.ts';
// @ts-expect-error The existing connector is JavaScript.
import { cleanText } from '../legacy/lib/http.js';
import { researchSearch } from '../src/research.ts';
import type { Job, Source } from '../src/types.ts';

const prompt = '请系统调研 GLP-1 受体激动剂治疗肥胖合并射血分数保留型心力衰竭的研究，梳理近五年系统综述与关键随机试验，比较体重、症状、运动能力和心血管结局，指出证据空白，附 DOI 或 PMID。';
const paper: Omit<Source, 'id'> = { name: 'STEP trial fixture', text: 'STEP trial fixture\nWeight outcome was collected at the study visit.', sha256: 'paper', acquired: 'abstract', research: { kind: 'paper', pmid: '37622681', nctIds: ['NCT04788511'] } };
const trial: Omit<Source, 'id'> = { name: 'STEP trial registry fixture', text: 'Registry entry. Results were not read.', sha256: 'registry', acquired: 'metadata', research: { kind: 'trial', nctIds: ['NCT04788511'] } };

test('research queries serialize, reuse normalized results after reload and stop repeated misses', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-research-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const workspace = { id: 'w', title: 'Fixture', path };
  const store = new WorkbenchStore(id => id === 'w' ? workspace : undefined);
  const initial = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: prompt, notes: prompt, audience: '医务人员', duration: 5, sources: [] });
  const job = await store.update('w', initial.id, row => { row.phase = 'running'; row.sessionId = 's'; });
  const signal = new AbortController().signal;
  let calls = 0;
  const lookup = async (q: { field: string; value: string }) => {
    calls++;
    if (q.field === 'nct') return { sources: [trial] };
    if (q.field === 'pmid' || q.value.toLowerCase() === 'step trial') return { sources: [paper] };
    return { sources: [] };
  };
  const search = researchSearch(store, lookup);
  const first = { field: 'literature', value: 'STEP trial' } as const;
  await assert.rejects(search(job, 'wrong-session', [first], signal), /本次文献任务/);
  await Promise.all([search(job, 's', [first], signal), search(job, 's', [{ ...first, value: '  step   TRIAL  ' }], signal)]);
  assert.equal(calls, 1);
  const reloaded = researchSearch(new WorkbenchStore(() => workspace), lookup);
  const results = await reloaded(job, 's', [
    { field: 'pmid', value: '37622681' }, { field: 'nct', value: 'nct04788511' },
    { field: 'literature', value: 'unmatched 1' }, { field: 'literature', value: 'unmatched 2' }, { field: 'literature', value: 'unmatched 3' },
  ], signal);
  assert.deepEqual(results.results.map(row => row.status), ['duplicate', 'found', 'empty', 'empty', 'stopped']);
  assert.equal(calls, 4);
  assert.deepEqual((await store.get('w', job.id)).sources.map(s => [s.id, s.research?.kind]), [['S1', 'paper'], ['S2', 'trial']]);

  const makeDraft = (sourceId: string, quote: string) => ({
    kind: 'literature', title: '原题证据报告', summary: '未取得全部结局资料。',
    sections: [{ title: '范围', content: '已核对一篇摘要和一份登记。', refs: [] }],
    papers: [], checks: [], faqs: [], missing: ['尚需核对其余研究'], reviewNotes: ['供医生复核'],
    outcomes: [{ outcome: '体重', status: '已取得依据', studyType: '随机试验', population: '研究纳入者', followUp: '研究访视', finding: '研究采集了体重。', refs: [{ sourceId, quote }] }],
  });
  await assert.rejects(store.publishBrief('w', job.id, makeDraft('S2', 'Results were not read.'), 0, 'assistant', 's'), /试验登记只用于/);
  const saved: Job = await store.publishBrief('w', job.id, makeDraft('S1', 'Weight outcome was collected at the study visit.'), 0, 'assistant', 's');
  assert.deepEqual(saved.briefRevisions?.[0].draft.outcomes?.map(row => [row.outcome, row.status]), [
    ['体重', '已取得依据'], ['症状', '资料不足'], ['运动能力', '资料不足'], ['心血管结局', '资料不足'],
  ]);
  const memo = strFromU8((unzipSync(await store.artifact('w', job.id, 1, 'docx')))['word/document.xml']);
  assert.match(memo, /四项结局证据表/);
  assert.match((await store.artifact('w', job.id, 1, 'csv')).toString(), /心血管结局/);
  const archive = JSON.parse((await store.artifact('w', job.id, 1, 'json')).toString());
  assert.equal(archive.citations[0].location.paragraph, 2);
  assert.equal(archive.researchAttempts.length, 5);
  assert.equal(archive.sources.find((s: Source) => s.id === 'S2').research.nctIds[0], 'NCT04788511');
});

test('saves the original research request after the first evidence without a publish payload', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-report-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(() => ({ id: 'w', title: 'Fixture', path }));
  const initial = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: prompt, notes: prompt, audience: '医务人员', duration: 5, sources: [] });
  const { conversationPrompt } = await import('../src/briefs.ts');
  const { saveResearchReport } = await import('../src/research-report.ts');
  const job = await store.update('w', initial.id, row => { row.phase = 'running'; row.sessionId = 's'; });
  assert.ok(conversationPrompt(job).includes(prompt));
  assert.match(conversationPrompt(job), /medical_research_write\(\{\}\)/);
  const signal = new AbortController().signal;
  const abstract = { ...paper, text: paper.name + '\n研究类型：Randomized Controlled Trial\n实际取得摘要，未读取全文：\nMETHODS: Patients with HFpEF and obesity completed a 6-minute walk test at 52 weeks. RESULTS: The between-group difference in body weight was 5 kg.' };
  const search = researchSearch(store, async query => {
    if (query.field === 'pmid') return { sources: [abstract] };
    const saved = await store.get('w', job.id);
    assert.equal(saved.briefRevisions?.length, 1);
    const differentPopulation = {
      ...abstract, name: 'Chronic kidney disease trial', sha256: 'unrelated',
      text: 'Chronic kidney disease trial\nBACKGROUND: HFpEF outcomes are of interest. METHODS: Adults with diabetes and chronic kidney disease were enrolled. RESULTS: Cardiovascular death was less common (hazard ratio, 0.7).',
      research: { kind: 'paper' as const, pmid: '1234', nctIds: ['NCT12345678'] },
    };
    return { sources: [trial, differentPopulation] };
  });
  const checkpoint = () => saveResearchReport(store, job, 's', signal);
  await search(job, 's', [{ field: 'pmid', value: '37622681' }, { field: 'nct', value: 'NCT04788511' }], signal, checkpoint);
  const saved = await checkpoint();
  assert.equal((await checkpoint()).briefRevisions?.length, 2);
  const revision = saved.briefRevisions!.at(-1)!;
  assert.deepEqual(revision.draft.outcomes?.map(row => row.status), ['资料不足', '资料不足', '资料不足', '资料不足']);
  assert.match(revision.draft.sections[0].content, /尚未全部核对/);
  const markdown = strFromU8(await store.artifact('w', job.id, 2, 'md'));
  assert.deepEqual([...markdown.matchAll(/^## (.+)$/gm)].map(match => match[1]), [
    '一、报告要点', '二、总结改变了什么', '三、证据脉络与研究联系', '四、指南与专家共识', '五、系统综述与关键试验', '六、其他相关研究',
    '七、证据空白与研究方向', '八、临床落地与科研协作建议', '九、检索策略与证据范围', '十、完整参考文献', '十一、免责声明',
    '十二、中外指南对照', '十三、试验综述与指南证据时间线', '十四、四项结局证据表', '十五、待核对事项',
  ]);
  assert.match(markdown, /合并分析尚未核对/);
  assert.doesNotMatch(markdown, /逐项引文对应|原文核对片段/);
  const archive = JSON.parse(strFromU8(await store.artifact('w', job.id, 2, 'json')));
  assert.equal(archive.outcomes.length, 4);
  assert.ok(archive.citations.length > 0);
  assert.match(revision.draft.missing.join('\n'), /综述缺口[\s\S]*全文缺口/);
  for (const format of ['md', 'docx', 'csv', 'json']) assert.ok((await store.artifact('w', job.id, 2, format)).length > 0);
  await store.publishBrief('w', job.id, revision.draft, 2, 'doctor');
  assert.equal((await checkpoint()).briefRevisions?.at(-1)?.author, 'doctor');
});

test('wide paper searches leave room for trial registrations in the same evidence library', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-report-capacity-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(() => ({ id: 'w', title: 'Fixture', path }));
  const initial = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: prompt, notes: prompt, audience: '医务人员', duration: 5, sources: [] });
  await store.update('w', initial.id, row => { row.phase = 'running'; row.sessionId = 's'; });
  const papers = Array.from({ length: 24 }, (_, i) => ({ ...paper, sha256: 'paper-' + i, research: { ...paper.research!, pmid: String(i + 1) } }));
  const registrations = Array.from({ length: 3 }, (_, i) => ({ ...trial, sha256: 'trial-' + i, research: { ...trial.research!, nctIds: ['NCT0000000' + i] } }));
  assert.equal((await store.addSources('w', initial.id, papers, 's', true)).length, 21);
  assert.equal((await store.addSources('w', initial.id, registrations, 's', true)).length, 3);
  assert.equal((await store.get('w', initial.id)).sources.length, 24);
});

test('literal lower-than signs in abstracts do not erase results between HTML tags', () => {
  assert.equal(cleanText('<p>Primary: P<0.001, weight and walk results follow.</p><p>Conclusion</p>'), 'Primary: P<0.001, weight and walk results follow. Conclusion');
});

test('the HFpEF guideline packet keeps scope, grades and version provenance with the evidence timeline', async t => {
  const { hfpefGuidelineSources, hfpefGuidelineSections } = await import('../src/hfpef-guidelines.ts');
  const path = await mkdtemp(join(tmpdir(), 'hfpef-guidelines-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(() => ({ id: 'w', title: 'Fixture', path }));
  const job = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: prompt, notes: prompt, audience: '医务人员', duration: 5, sources: [] });
  assert.deepEqual(hfpefGuidelineSources({ ...job, notes: '其他病种', turns: [] }), []);
  const sources = hfpefGuidelineSources(job);
  assert.equal(sources.length, 5);
  const withGuides = { ...job, sources: sources.map((source, i) => ({ ...source, id: 'S' + (i + 1) })) };
  const [comparison, timeline] = hfpefGuidelineSections(withGuides);
  assert.equal(comparison.claimEvidence?.length, 5);
  assert.ok(comparison.claimEvidence.every(claim => claim.refs.every(ref => ref.location)));
  assert.match(comparison.content, /条件推荐、证据质量 B/);
  assert.match(comparison.content, /IIa 类、B1 级/);
  assert.match(comparison.content, /正式版正文/);
  assert.match(timeline.content, /未取得可读摘要或全文/);
  assert.match(timeline.content, /315–317/);
});

test('GPT-written sentences require a located quote and reject numbers borrowed from a different sentence', async () => {
  const { verifyWrittenGroup } = await import('../src/research-writing.ts');
  const section = { title: '总结改变了什么', content: '覆盖提示', refs: [] };
  const cards = [
    { id: 'E1', ref: { sourceId: 'S1', quote: 'between-group difference, −11.6 percentage points' }, title: 'SUMMIT', level: 'fulltext' },
    { id: 'E2', ref: { sourceId: 'S2', quote: 'hazard ratio, 0.62; 95% CI, 0.41 to 0.95' }, title: 'SUMMIT', level: 'abstract' },
    { id: 'E3', ref: { sourceId: 'S3', quote: 'The tumor was 2 cm or less.' }, title: 'SIZE', level: 'abstract' },
    { id: 'E4', ref: { sourceId: 'S4', quote: 'Six randomized trials with 5564 total participants showed a hazard ratio of 0.68 [0.51-0.89].' }, title: 'META', level: 'abstract' },
    { id: 'E5', ref: { sourceId: 'S5', quote: 'The 6-minute walk test was an outcome in a single trial.' }, title: 'WALK', level: 'abstract' },
    { id: 'E6', ref: { sourceId: 'S6', quote: 'Hazard ratios (HRs) with 95% confidence intervals (CIs) were pooled by using a random-effects model.' }, title: 'META2', level: 'abstract' },
    { id: 'E7', ref: { sourceId: 'S6', quote: 'The composite outcome was lower (HR: 0.68 [0.51-0.89]; P = 0.006).' }, title: 'META2', level: 'abstract' },
    { id: 'E8', ref: { sourceId: 'S7', quote: 'Hazard ratios (HRs) with 95% confidence intervals (CIs) were pooled by using a random-effects model.' }, title: 'OTHER', level: 'abstract' },
  ];
  const first = { text: '体重变化组间差为 −11.6 个百分点。', evidence: ['E1'], paragraph: 1 };
  const second = { text: '试验的复合终点 HR 为 0.62。', evidence: ['E2'], paragraph: 2 };
  const check = (sentences: unknown[]) => verifyWrittenGroup([{ title: section.title, sentences }], [section], cards);
  assert.equal(check([first, second]).sections[0].claimEvidence?.length, 2);
  assert.throws(() => check([first, { ...second, evidence: ['E1'] }]), /0.62 未见所列原文/);
  assert.throws(() => check([{ ...first, text: '体重变化组间差为 +11.6 个百分点。' }, second]), /11.6.*未见所列原文/);
  assert.equal(check([{ ...first, text: '肿瘤的直径不超过20 mm。', evidence: ['E3'] }, second]).sections[0].claimEvidence?.length, 2);
  assert.equal(check([{ ...first, text: '该综述纳入6项随机试验，共5564例受试者。', evidence: ['E4'] }, second]).sections[0].claimEvidence?.length, 2);
  assert.throws(() => check([{ ...first, text: '该综述的HR为0.68，95% CI为0.51至0.89。', evidence: ['E4'] }, second]), /未见所列原文/);
  assert.throws(() => check([{ ...first, text: '该综述共纳入6项随机试验。', evidence: ['E5'] }, second]), /未见所列原文/);
  const pooled=check([{ ...first, text: '复合结局HR为0.68，95%置信区间为0.51至0.89。', evidence: ['E7'] }, second]);
  assert.deepEqual(pooled.sections[0].claimEvidence![0].refs.map(ref=>ref.sourceId), ['S6','S6']);
  assert.throws(() => verifyWrittenGroup([{title:section.title,sentences:[{...first,text:'复合结局HR为0.68，95%置信区间为0.51至0.89。',evidence:['E7','E8']},second]}],[section],cards.filter(card=>card.id!=='E6')), /未见所列原文/);
  assert.throws(() => check([{ ...first, text: '体重变化组间差为 −11.6%。' }, second]), /未见所列原文/);
  assert.throws(() => check([first, { ...second, text: '复合终点 HR 为 0.62，90% CI 为 0.41 至 0.95。' }]), /未见所列原文/);
  assert.throws(() => check([{ ...first, evidence: ['E999'] }, second]), /未提供的原文编号/);
  assert.throws(() => check([{ ...first, evidence: [] }, second]), /引文 数量不符/);
});
