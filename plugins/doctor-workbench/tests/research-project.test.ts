import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest } from '../src/materials.ts';
import { buildProjectDraft } from '../src/research-project.ts';
import { ResearchProjectStore } from '../src/research-project-store.ts';
import { WorkbenchStore } from '../src/store.ts';
import type { Source } from '../src/types.ts';

test('stages reuse recorded progress without changing earlier drafts, and reject concurrent stale writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'medical-project-tests-'));
  try {
    const a = join(dir, 'a'); const b = join(dir, 'b');
    await Promise.all([mkdir(a), mkdir(b)]);
    const jobs = new WorkbenchStore(id => ({ id, title: id, path: id === 'a' ? a : b }));
    const store = new ResearchProjectStore(jobs);
    const plan = { title: '模拟课题', question: '如何复核访视时间？', goals: ['完成访视表核对'] };
    await assert.rejects(store.create('a', plan), /仅使用公开或虚构/);
    const created = await store.create('a', { ...plan, confirmed: true });
    const entry = { baseVersion: created.version, kind: 'progress', stage: 'progress', goalId: created.goals[0].id,
      status: 'ongoing', date: '2026-11-24', title: '第一次讨论', detail: '确认初版核对清单' };
    await assert.rejects(store.addEntry('a', created.id, { ...entry, date: '2026-02-30' }), /有效的记录日期/);
    const competing = await Promise.allSettled([store.addEntry('a', created.id, entry), store.addEntry('a', created.id, entry)]);
    assert.deepEqual(competing.map(row => row.status), ['fulfilled', 'rejected']);
    const read = await new ResearchProjectStore(jobs).get('a', created.id);
    assert.equal(read.entries.length, 1);
    assert.match(buildProjectDraft(read, 'midterm'), /第一次讨论/);
    assert.doesNotMatch(buildProjectDraft(read, 'kickoff'), /第一次讨论/);
    assert.deepEqual(await store.list('b'), []);
    await assert.rejects(store.get('b', created.id), /当前工作区未找到/);
    const saved = await store.addDraft('a', created.id, { baseVersion: read.version, stage: 'midterm', text: buildProjectDraft(read, 'midterm') });
    const revised = await store.updatePlan('a', created.id, { ...plan, baseVersion: saved.version,
      goals: [{ ...created.goals[0], text: '完成复核和模拟复评' }] });
    assert.equal(revised.planHistory[0].goals[0].text, '完成访视表核对');
    assert.match(buildProjectDraft(revised, 'midterm'), /完成复核和模拟复评 · 待核对进度/);
    assert.deepEqual(revised.drafts[0], saved.drafts[0]);
    await assert.rejects(store.updatePlan('a', created.id, { ...plan, baseVersion: revised.version, goals: [{ text: '替换原目标' }] }), /已关联进展/);
    const closed = await store.addEntry('a', created.id, { ...entry, baseVersion: revised.version, stage: 'closeout',
      kind: 'result', status: 'complete', date: '2026-11-25', title: '成果提交' });
    assert.match(buildProjectDraft(closed, 'closeout'), /完成复核和模拟复评 · 已完成/);
    assert.doesNotMatch(buildProjectDraft(closed, 'midterm'), /成果提交/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('research projects pin a real literature revision and retain the public reference snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'medical-project-evidence-tests-'));
  try {
    const store = new WorkbenchStore(id => ({ id, title: id, path: dir }));
    const projects = new ResearchProjectStore(store);
    const quote = 'The study protocol defines a prespecified visit.';
    const source: Source = { id: 'S1', name: '公开论文测试', text: quote, sha256: digest(quote), acquired: 'abstract',
      url: 'https://example.org/paper', research: { kind: 'paper', pmid: '12345', nctIds: [] } };
    const literature = await store.create({ workspaceId: 'a', title: '文献测试', kind: 'literature', flow: 'conversation',
      audience: '医务人员', duration: 5, notes: '核对公开论文', sources: [source] });
    const draft = { kind: 'literature', title: '已核对报告', summary: '研究方法摘要',
      sections: [{ title: '研究方法', content: '原文说明预设访视。', refs: [{ sourceId: source.id, quote }] }],
      papers: [], checks: [], faqs: [], missing: ['只使用一份公开摘要核对方法'], reviewNotes: ['供医生复核'] };
    await store.publishBrief('a', literature.id, draft, 0, 'doctor');
    const project = await projects.create('a', { title: '案例研究', question: '查核访视记录', goals: ['核查报告'], confirmed: true });
    assert.equal((await projects.evidenceOptions('a'))[0].version, 1);
    const linked = await projects.linkEvidence('a', project.id, { baseVersion: project.version, jobId: literature.id, version: 1 });
    await store.publishBrief('a', literature.id, { ...draft, title: '后来修订的文献报告' }, 1, 'doctor');
    assert.equal((await projects.evidenceOptions('a'))[0].version, 2);
    assert.equal(linked.evidence[0].references[0].url, 'https://example.org/paper');
    assert.deepEqual((await projects.get('a', project.id)).evidence, linked.evidence);
    const saved = await projects.addDraft('a', project.id, { baseVersion: linked.version, stage: 'application', text: '申报拟稿' });
    assert.match(saved.drafts[0].appendix, /已核对报告（报告 v1/);
    assert.match(saved.drafts[0].appendix, /PMID 12345/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
