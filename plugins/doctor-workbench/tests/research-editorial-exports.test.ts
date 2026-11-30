import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { renderBriefArtifacts } from '../src/brief-exports.ts';
import { literatureIntent } from '../src/research-intent.ts';
import { sopStages } from '../src/research-sop.ts';
import type { EditorialPurpose, ResearchEditorial } from '../src/research-editorial.ts';
import type { BriefDraft, EvidenceRef, Job, Source } from '../src/types.ts';

test('verified prose and PDF anchors travel to Word while short editions keep audit records in JSON', () => {
  const timestamp = '2026-11-26T05:00:00Z';
  const source: Source = { id: 'S1', name: '公开说明书', url: 'https://example.org/public-label.pdf', text: '试验观察了症状变化。',
    acquired: 'label', sha256: 'source', evidence: { publisher: '归档资料', region: '中国', currentness: 'unconfirmed', originalSha256: 'original', selection: 'excerpts', blocks: [] } };
  const ref: EvidenceRef = { sourceId: source.id, quote: source.text,
    location: { blockId: 'b1', paragraph: 1, page: 6, snapshotSha256: source.sha256 } };
  const draft: BriefDraft = { kind: 'literature', title: '症状与适用人群', summary: '底稿摘要', readingLayout: 'narrative',
    sections: [{ title: '总结改变了什么', content: '旧的正文段落。', refs: [ref], claimEvidence: [{ claim: '旧的正文段落。', refs: [ref] }] }],
    papers: [], checks: [], faqs: [], missing: [], reviewNotes: [] };
  const card = { audience: '医生', purpose: '解读公开证据', depth: '专题', deliverable: '中文报告', population: '成人', intervention: '研究干预', comparison: '对照',
    outcomes: ['症状'], period: '不限', languages: '中英文', include: [], exclude: [], assumptions: [] };
  const editorialText = '原研究记录了治疗期间的症状变化。';
  const second = '应用证据时应核对原试验的适用范围。';
  const job: Job = { id: 'job', workspaceId: 'workspace', title: draft.title, kind: 'literature', audience: '医生', duration: 5, notes: '',
    sources: [source], phase: 'draft', revisions: [], createdAt: timestamp, updatedAt: timestamp,
    researchSop: { schemaVersion: 1, question: '描述症状证据。', provider: 'openai-codex', model: 'gpt-6.1-sol', startedAt: timestamp, card,
      stages: sopStages.map((name, index) => ({ step: index + 1, name, status: '完成', at: timestamp, summary: name })),
      intent: literatureIntent('描述症状证据。'), release: { version: 1, formats: ['md', 'docx', 'csv', 'json'] },
      reading: { lead: [], highlights: [], milestones: [{ title: '机制研究', date: '2026-11-08', dateKind: '线上首发', issueDate: '2026-11-01',
        kind: '机制随机试验', url: source.url!, contribution: '查看症状变化的来源。', refs: [ref] }], questions: [], discussion: [] } } };
  function render(purpose: EditorialPurpose, heading: string) {
    const edition: ResearchEditorial = { purpose, provider: 'openai-codex', model: 'gpt-6.1-sol', evidenceSnapshot: 'snapshot', reviewedSentences: 2,
      sections: [{ title: heading, blocks: [{ text: editorialText, refs: [ref], paragraph: 1, kind: 'evidence' },
        { text: second, refs: [ref], paragraph: 1, kind: 'proposal' }] }] };
    const artifacts = renderBriefArtifacts(draft, { ...job, researchSop: { ...job.researchSop!, editorial: edition } }, 1);
    const md = strFromU8(artifacts.md);
    const packageFiles = unzipSync(artifacts.docx);
    const word = strFromU8(packageFiles['word/document.xml']);
    const links = strFromU8(packageFiles['word/_rels/document.xml.rels']);
    const audit = JSON.parse(strFromU8(artifacts.json));
    assert.match(md, /原研究记录了治疗期间的症状变化。 \[S1 · PDF 第6页\]\(<https:\/\/example.org\/public-label.pdf#page=6>\) 应用证据/);
    assert.match(word, /原研究记录了治疗期间的症状变化/);
    assert.match(links, /public-label.pdf#page=6/);
    assert.match(md, /说明书选段 · 原 PDF 页码/);
    assert.doesNotMatch(md, /旧的正文段落/);
    assert.deepEqual(audit.researchSop.editorial, edition);
    assert.equal(audit.researchSop.stages.length, 7);
    assert.equal(audit.medicalFactsValidated, false);
    return { md, word };
  }
  const complete = render('full', '总结改变了什么');
  assert.match(complete.md, /依据档案/);
  assert.doesNotMatch(complete.md, /附录 · 检索与核查记录|正式刊期 2026-11/);
  assert.doesNotMatch(complete.word, /循证调研流程记录|正文引用的原文片段/);
  for (const [purpose, heading] of [['club', '开场与临床问题'], ['proposal', '立题依据与主问题']] as const) {
    const shorter = render(purpose, heading);
    for (const body of [shorter.md, shorter.word]) {
      assert.match(body, new RegExp(heading));
      assert.match(body, /依据档案/);
      assert.doesNotMatch(body, /循证调研流程记录|附录 · 检索与核查记录/);
    }
  }
});
