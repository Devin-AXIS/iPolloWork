import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { digest } from '../src/materials.ts';
import { runResearchGapPreview } from '../src/research-gap-preview.ts';
import { researchGapSnapshot, researchGapTargets } from '../src/research-gap.ts';
import { researchWorkflow, sopStages } from '../src/research-workflow.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import { WorkbenchStore } from '../src/store.ts';
import type { BriefDraft, Source } from '../src/types.ts';

const cases = [
  {
    topic: '围术期死亡',
    question: '手术安全性：围术期死亡、并发症和住院时间。',
    nctId: 'NCT00499330',
    main: 'Lobar or Sublobar Resection for Peripheral Stage IA Non-Small-Cell Lung Cancer',
    after: 'Perioperative outcomes after lobar and sublobar resection: a post-hoc analysis',
    pmid: '30442588',
    passage: [
      'Perioperative mortality was defined as death from any cause within 30 days and 90 days of surgical intervention in the two groups.',
      'Eight patients died by 30 days, five (1·5%) after lobar resection and three (0·8%) after sublobar resection; by 90 days, twelve patients had died, seven (2·1%) after lobar resection and five (1·4%) after sublobar resection.',
    ].join('\n'),
    expected: '亚肺叶切除组和肺叶切除组分别为0.8%和1.5%，术后90天分别为1.4%和2.1%',
  },
  {
    topic: '总体慢性 eGFR 斜率',
    question: 'eGFR 斜率：总体慢性斜率与无糖尿病亚组分别报告。',
    nctId: 'NCT03594110',
    main: 'Empagliflozin in Patients with Chronic Kidney Disease',
    after: 'Progression of kidney disease: a prespecified secondary analysis',
    pmid: '38061371',
    passage: [
      'We explored the effects of 10 mg oral empagliflozin once daily versus placebo on the annualised rate of change in estimated glomerular filtration rate (eGFR slope), a tertiary outcome. We studied the acute slope (from randomisation to 2 months) and chronic slope (from 2 months onwards) separately.',
      'Overall, allocation to empagliflozin caused an acute 2·10 mL/min per 1·73 m2 (95% CI 1·8-2·4) reduction in eGFR, measured in the first 2 months.',
      'After this, it halved the chronic slope from −2·80 to −1·40 mL/min per 1·73 m2 per year (relative difference 50%, 95% CI 42–58).',
    ].join('\n'),
    expected: '安慰剂组 -2.80 改善至恩格列净组 -1.40',
  },
] as const;

for (const example of cases) test('stages same-trial results, updates body and evidence, and retains unresolved fields: ' + example.topic, async t => {
  const path = await mkdtemp(join(tmpdir(), 'workbench-trial-gap-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => id === 'w' ? { id, title: '同题补证', path } : undefined);
  const passage = 'This report presented the primary results from the randomized controlled trial.';
  const primary: Source = { id: 'S1', name: example.main, text: passage, sha256: digest(passage), url: 'https://pubmed.ncbi.nlm.nih.gov/11111111/',
    acquired: 'abstract', research: { kind: 'paper', pmid: '11111111', design: 'Randomized Controlled Trial', nctIds: [example.nctId] } };
  const supplement: Omit<Source, 'id'> = { name: example.after, text: example.passage, sha256: digest(example.passage),
    url: 'https://pubmed.ncbi.nlm.nih.gov/' + example.pmid + '/', acquired: 'abstract',
    research: { kind: 'paper', pmid: example.pmid, nctIds: [example.nctId], publicationDate: '2018 Dec' } };
  const question = '请查同一随机试验的' + example.question;
  const created = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: question,
    notes: question, audience: '医生', duration: 5, sources: [primary] });
  const initial = await store.update('w', created.id, job => {
    Object.assign(job, { native: true, materialScope: 'public', sessionId: 'session', phase: 'running', nativeTurn: 1 });
    job.researchSop = { schemaVersion: 1, question, provider: 'test', model: 'test', startedAt: job.updatedAt,
      stages: sopStages.slice(0, 6).map((name, index) => ({ step: index + 1, name, at: job.updatedAt, status: '完成', summary: name })),
      card: { audience: '医生', purpose: '循证调研', depth: '专题', deliverable: '报告', population: '原试验纳入对象', intervention: '干预',
        comparison: '对照', outcomes: [example.question], period: '建库至2026-11-27', languages: '中英文', include: [], exclude: [], assumptions: [] },
      sourceSnapshot: researchGapSnapshot(job), screening: [{ sourceId: 'S1', decision: '纳入', reason: '原试验',
        basis: evidenceRef(primary, passage)!, extraction: [] }],
      coverage: [{ question: example.question, status: '部分回答', answer: '已核对原试验主要结果。', boundary: '按原研究的人群解读。',
        refs: [evidenceRef(primary, passage)!], fields: [{ label: '其他结局或分析分层', status: '待补原始材料', refs: [] }] }],
    };
  });
  const draft: BriefDraft = { kind: 'literature', title: '原试验循证报告', summary: '报告已记录原试验。',
    sections: [{ title: example.topic, content: '原截止版本保留已取得的主要结果。', refs: [] }],
    papers: [], checks: [], faqs: [], missing: ['其他结果仍需核对。'], reviewNotes: ['需复核原试验分析人群与组别。'] };
  const before = await store.publishBrief('w', created.id, draft, 0, 'assistant', 'session', undefined, undefined, {
    sourceSnapshot: researchGapSnapshot(initial), nativeTurn: 1,
    stage: { step: 7, name: sopStages[6], at: initial.updatedAt, status: '完成并有缺口', summary: '已保存原报告' },
  });
  const old = await store.artifact('w', created.id, 1, 'docx');
  const target = researchGapTargets(before).find(row => row.kind === 'field' && row.trial)!;
  assert.equal(researchWorkflow(before).evidence[0]?.target?.id, target.id);
  const never = async (): Promise<never> => { throw Error('only a directed abstract lookup is used'); };
  let calls = 0;
  const changed = { ...supplement, research: { ...supplement.research!, nctIds: ['NCT00000001'] } };
  const services = { fullText: never, trials: never, search: never, async lookup(input: { value: string }) {
    assert.ok(input.value.includes(example.nctId));
    if (calls++ === 0) throw Error('temporary network failure');
    return { sources: [changed, supplement] };
  } };
  const signal = new AbortController().signal;
  const first = await runResearchGapPreview(store, before, { targetId: target.id }, services, signal);
  assert.equal(first.trialSearch?.status, '检索未完成');
  assert.equal((await store.get('w', created.id)).sources.length, 1);
  const preview = await runResearchGapPreview(store, before, { targetId: target.id }, services, signal);
  assert.equal(preview.status, '已核对字段');
  assert.equal(preview.field?.after.finding?.includes(example.expected), true);
  assert.equal(preview.paragraph?.sectionTitle, example.topic);
  assert.equal(preview.stagedSource?.research?.pmid, example.pmid);
  assert.equal((await store.get('w', created.id)).sources.length, 1);
  assert.equal((await runResearchGapPreview(store, before, { targetId: target.id }, services, signal)).id, preview.id);
  assert.equal(calls, 2);
  const after = await store.confirmResearchGap('w', created.id, 'session', 1, preview.id);
  assert.equal(after.sources.length, 2);
  assert.equal(after.researchSop?.coverage?.[0]?.status, '部分回答');
  assert.ok(after.researchSop?.coverage?.[0]?.answer?.includes(example.expected));
  assert.deepEqual(await store.artifact('w', created.id, 1, 'docx'), old);
  assert.equal(researchGapTargets(after).some(row => row.id === target.id), false);
  const word = await store.artifact('w', created.id, 2, 'docx');
  const xml = strFromU8(unzipSync(word)['word/document.xml']!);
  assert.ok(xml.includes(example.expected) && xml.includes(example.topic));
  const archive = JSON.parse((await store.artifact('w', created.id, 2, 'json')).toString());
  assert.equal(archive.researchSop.gapChanges[0].stagedSource, undefined);
  assert.equal(archive.claimEvidence.at(-1).refs[0].sourceId, 'S2');
  assert.match((await store.artifact('w', created.id, 2, 'csv')).toString(), /定向补证/u);
});
