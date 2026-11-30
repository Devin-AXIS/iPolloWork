import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest } from '../src/materials.ts';
import { runResearchGapPreview } from '../src/research-gap-preview.ts';
import { researchGapSnapshot, researchGapTargets } from '../src/research-gap.ts';
import { sopStages } from '../src/research-workflow.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import { WorkbenchStore } from '../src/store.ts';
import type { BriefDraft, Source } from '../src/types.ts';

test('confirmation publishes a single verified gap and preserves the old downloadable report', async t => {
  const path = await mkdtemp(join(tmpdir(), 'research-gap-commit-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => id === 'workspace' ? { id, title: id, path } : undefined);
  const question = '请调研成人比较试验并核对证据';
  const finding = '该试验预设样本的组间差为 2.0 分。';
  const passage = 'The between-group difference was 2.0 points in the prespecified sample.';
  const paper: Source = { id: 'S1', name: 'A randomized comparison', text: passage, sha256: digest(passage),
    acquired: 'abstract', research: { kind: 'paper', pmid: '11111111', nctIds: [] } };
  const created = await store.create({ workspaceId: 'workspace', kind: 'literature', flow: 'conversation', title: question,
    notes: question, audience: '医生', duration: 5, sources: [paper] });
  const initial = await store.update(created.workspaceId, created.id, current => {
    Object.assign(current, { native: true, materialScope: 'public', sessionId: 'session', phase: 'running', nativeTurn: 1,
      model: { provider: 'host-test', model: 'host-selected' } });
    current.researchSop = { schemaVersion: 1, question, provider: 'openai-codex', model: 'gpt-6.1-sol', startedAt: current.updatedAt,
      stages: sopStages.slice(0, 6).map((name, index) => ({ step: index + 1, name, at: current.updatedAt, status: '完成', summary: name })),
      card: { audience: '医生', purpose: '循证调研', depth: '专题', deliverable: '报告', population: '成人', intervention: '干预',
        comparison: '对照', outcomes: ['结局'], period: '近五年', languages: '中英文', include: ['成人比较试验'], exclude: [], assumptions: [] },
      sourceSnapshot: researchGapSnapshot(current), coverage: [{ question: '成人试验的结果如何', status: '已有依据待整理', boundary: '限已读资料。', refs: [],
        fields: [{ label: '预设样本组间差', status: '有材料待核对', needed: '核对原试验结果', refs: [evidenceRef(paper, passage)!] }] }],
    };
  });
  const draft: BriefDraft = { kind: 'literature', title: '成人比较试验证据', summary: '已取得试验摘要。',
    sections: [{ title: '研究范围', content: '评价限于已取得资料。', refs: [] }], papers: [], checks: [], faqs: [],
    missing: ['具体效应量需要核对。'], reviewNotes: ['请复核研究人群、分母和随访时点。'] };
  const first = await store.publishBrief(created.workspaceId, created.id, draft, 0, 'assistant', 'session', undefined, undefined, {
    sourceSnapshot: researchGapSnapshot(initial), nativeTurn: 1,
    stage: { step: 7, name: sopStages[6], at: initial.updatedAt, status: '完成', summary: '历史报告已保存' },
  });
  const oldFiles = await Promise.all(first.researchSop!.release!.formats.map(async ext =>
    [ext, await store.artifact(created.workspaceId, created.id, 1, ext)] as const));
  const target = researchGapTargets(first).find(row => row.kind === 'field')!;
  const unused = async (): Promise<never> => { throw Error('无需重新检索或获取文件'); };
  let modelCalls = 0;
  const preview = await runResearchGapPreview(store, first, { targetId: target.id }, { search: unused, fullText: unused, trials: unused, runtime: {
    async *stream(input) {
      assert.equal(input.model, 'host-selected');
      yield { type: 'text-delta' as const, text: JSON.stringify(modelCalls++ ? { verified: true } : { finding, evidence: ['E1'] }) };
      yield { type: 'finish' as const, reason: { kind: 'stop' } };
    },
  } }, new AbortController().signal);
  assert.equal(preview.status, '已核对字段');
  await assert.rejects(store.artifact(created.workspaceId, created.id, 2, 'json'), /尚未生成/);
  await assert.rejects(store.confirmResearchGap(created.workspaceId, created.id, 'another-session', 1, preview.id), /预览已失效/);
  const updated = await store.confirmResearchGap(created.workspaceId, created.id, 'session', 1, preview.id);
  assert.equal(updated.researchSop?.release?.version, 2);
  assert.equal(updated.researchSop?.coverage?.[0]?.fields?.[0]?.finding, finding);
  assert.equal(updated.researchSop?.gapChanges?.[0]?.version, 2);
  assert.equal(updated.researchGapPreview, undefined);
  const archive = JSON.parse((await store.artifact(created.workspaceId, created.id, 2, 'json')).toString());
  assert.equal(archive.researchSop.gapChanges[0].baseVersion, 1);
  assert.equal(archive.researchSop.gapChanges[0].version, 2);
  assert.doesNotMatch((await store.artifact(created.workspaceId, created.id, 2, 'md')).toString(), /定向补证与版本差异/);
  for (const [ext, bytes] of oldFiles) assert.deepEqual(await store.artifact(created.workspaceId, created.id, 1, ext), bytes);
  await assert.rejects(store.confirmResearchGap(created.workspaceId, created.id, 'session', 1, preview.id), /已有新版本/);
});
