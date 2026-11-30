import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canReviseResearchSnapshot, researchWorkflow, savedResearchReceipt, sopStages } from '../src/research-workflow.ts';
import { activeLiteratureIntent, selectedResearchReport } from '../src/research-intent.ts';
import type { Job, Source } from '../src/types.ts';

const at = '2026-11-26T01:00:00Z';
const paper: Source = { id: 'S1', name: 'Public trial report', text: 'Indexed abstract', sha256: 'abstract', acquired: 'abstract', url: 'https://example.org/article' };
const article: Source = { id: 'S2', name: 'Open article', text: 'Article', sha256: 'full', acquired: 'fulltext',
  literatureDocument: { paperSourceId: 'S1', part: 'article', provider: 'PMC', license: 'CC BY' } };
const ref = { sourceId: paper.id, quote: 'Indexed abstract' };

function task(): Job {
  return { id: 'job', workspaceId: 'workspace', kind: 'literature', title: 'Public question', audience: '医生', duration: 5,
    notes: '', sources: [paper], phase: 'draft', createdAt: at, updatedAt: at, revisions: [],
    native: true, materialScope: 'public', sessionId: 'session',
    researchSop: { schemaVersion: 1, question: 'Public question', model: 'model', provider: 'provider', startedAt: at, stages: [] } };
}

test('workflow follows only saved checkpoints and uses the original source snapshot for revisions', () => {
  const job = task();
  const sop = job.researchSop!;
  const progress = researchWorkflow(job);
  assert.equal(progress.completed, 0);
  assert.equal(progress.next?.step, 1);
  assert.deepEqual(progress.actions, ['resume']);
  sop.stages = sopStages.slice(0, 5).map((name, index) => ({ name, status: index === 1 ? '完成并有缺口' : '完成', step: index + 1, at, summary: 'Saved' }));
  assert.equal(researchWorkflow(job).next?.name, '结构化写作');
  assert.equal(researchWorkflow(job).stages[1]?.record?.status, '完成并有缺口');
  assert.equal(canReviseResearchSnapshot(job), false);
  Object.assign(sop, { screening: [], quality: [], comparisons: [], sourceSnapshot: [{ id: 'S1', sha256: 'abstract' }], release: { version: 1, formats: ['docx'] } });
  assert.deepEqual(researchWorkflow(job).actions, ['revise']);
  job.sources = [article, paper];
  assert.equal(canReviseResearchSnapshot(job), false);
  assert.equal(researchWorkflow(job).snapshotChanged, true);
  assert.deepEqual(researchWorkflow(job).actions, ['acquire']);
  sop.release = undefined;
  assert.deepEqual(researchWorkflow(job).actions, ['acquire']);
  job.materialScope = 'synthetic';
  assert.deepEqual(researchWorkflow(job).actions, []);
});

test('the native save receipt and continuation distinguish the saved draft from an unfinished turn', () => {
  const job = task();
  assert.equal(savedResearchReceipt(job), undefined);
  const sop = job.researchSop!;
  sop.intent = { mode: 'report', scope: 'all', chinaOnly: false, framework: 'PICOTS', dualSeparate: false, patient: false };
  job.notes = '继续按七步流程完成这份报告。';
  assert.equal(activeLiteratureIntent(job).mode, 'report');
  job.notes = '继续用一句话告诉我结果。';
  assert.equal(activeLiteratureIntent(job).mode, 'quick');
  sop.release = { version: 1, formats: ['docx', 'md'] };
  sop.editorialIssue = '正文有待核章节';
  job.briefRevisions = [{ version: 1, author: 'assistant', createdAt: at, turnId: 'saved', draft: {
    kind: 'literature', title: '标题', summary: '', sections: [], papers: [], checks: [], faqs: [], missing: [], reviewNotes: [],
  } }];
  job.pendingTurnId = 'saved';
  assert.equal(savedResearchReceipt(job)?.text, '本轮已保存 v1 · 可核查底稿');
  assert.match(savedResearchReceipt(job)?.wordUrl ?? '', /\/job\/export\?workspaceId=workspace&version=1&format=docx$/);
  job.pendingTurnId = 'next';
  job.notes = '继续';
  assert.equal(savedResearchReceipt(job)?.text, '最近保存 v1 · 可核查底稿');
  assert.equal(selectedResearchReport(job)?.question, sop.question);
  assert.equal(researchWorkflow(job).actions[0], 'resume');
  job.activeNative = false;
  assert.equal(savedResearchReceipt(job), undefined);
});

test('workflow distinguishes unresolved evidence, original materials and acquired full text', () => {
  const job = task();
  const sop = job.researchSop!;
  sop.coverage = [{ question: '临床结局', status: '部分回答', boundary: '分组资料未齐', refs: [ref], fields: [
    { label: '效应量', status: '已核对', refs: [ref] },
    { label: '分组结果', status: '待补原始材料', needed: '原始结果表', refs: [] },
    { label: '临床结局的随访时间', status: '有材料待核对', refs: [ref] },
  ] }, { question: '长期随访', status: '未形成直接依据', boundary: '无直接依据', refs: [] }];
  sop.fullTextTargets = [{ paperSourceId: paper.id, fields: ['分组结果'] }];
  job.fullTextAttempts = [{ paperSourceId: paper.id, status: '未确认自动读取许可', checkedAt: at, detail: '待确认', sourceIds: [], publisherUrl: 'javascript:alert(1)' }];
  job.trialMaterialAttempts = [{ nctId: 'NCT00000001', checkedAt: at, entries: [
    { part: 'sap', status: '未发布', detail: '登记尚未公开', url: 'https://example.org/registry' },
  ] }];
  const first = researchWorkflow(job);
  assert.deepEqual(first.materials.map(gap => gap.status), ['待补原始材料', '未确认自动读取许可', '未发布']);
  assert.equal(first.materials[1]?.url, paper.url);
  assert.deepEqual(first.evidence.map(gap => gap.status), ['有材料待核对', '未形成直接依据']);
  assert.equal(first.evidence[0]?.title, '临床结局的随访时间');
  assert.deepEqual(first.evidence[0]?.sourceIds, [paper.id]);
  job.sources.push(article);
  assert.deepEqual(researchWorkflow(job).materials.map(gap => gap.status), ['待补原始材料', '未发布']);
});
