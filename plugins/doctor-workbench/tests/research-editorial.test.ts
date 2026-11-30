import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { validateResearchEditorial, writeResearchEditorial } from '../src/research-editorial.ts';
import type { EditorialPurpose, ResearchEditorialCheckpoint } from '../src/research-editorial.ts';
import { modelJson, type WritingRuntime } from '../src/research-writing.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import type { BriefDraft, Job, Source } from '../src/types.ts';

const sourceText = 'Randomized participants received the intervention or placebo for 52 weeks. The estimated difference in systolic blood pressure was -5.1 mmHg (95% CI -8.0 to -2.2).';
const source: Source = { id: 'S1', name: 'Placebo-controlled trial', text: sourceText,
  sha256: createHash('sha256').update(sourceText).digest('hex'), acquired: 'abstract' };
const sourceRef = evidenceRef(source, sourceText)!;
const draft: BriefDraft = { kind: 'literature', title: '随机试验研读', summary: '主要研究结果',
  sections: [{ title: '核心结论', content: '随机试验见原文。', refs: [sourceRef] },
    { title: '适用边界', content: '适用范围需核对。', refs: [sourceRef] }],
  papers: [], checks: [], faqs: [], missing: [], reviewNotes: [] };
const job: Job = { id: 'trial', workspaceId: 'sample', kind: 'literature', title: draft.title,
  audience: '医生', duration: 15, notes: '核对干预与安慰剂比较的结果。', sources: [source],
  phase: 'draft', createdAt: '2026-11-26', updatedAt: '2026-11-26', revisions: [],
  sessionId: 'bound-session', materialScope: 'public', model: { provider: 'host-test', model: 'host-selected' } };

test('editorial JSON recovers only an omitted outer array bracket after an orderly stop', async () => {
  const call = (text: string, recover: boolean) => modelJson({ async *stream() {
    yield { type: 'text-delta', text };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } }, 'format', {}, 'bound-session', AbortSignal.timeout(1000), 1500, job.model!, recover);
  assert.deepEqual(await call('[{"title":"结果","sentences":[]}', true), [{ title: '结果', sentences: [] }]);
  await assert.rejects(call('[{"title":"结果","sentences":[]}', false), /不是有效 JSON/u);
  await assert.rejects(call('[{"title":"结果","sentences":[', true), /不是有效 JSON/u);
});

const suggest = (text: string) => ({ text, kind: 'proposal' });
const observe = (text: string) => ({ text, kind: 'evidence' });
const scripts: Record<EditorialPurpose, Record<string, { text: string; kind: string }[]>> = {
  full: {
    核心结论: [observe('随机试验中，收缩压估计组间差为 −5.1 mmHg。'),
      observe('对照组接受安慰剂，有助于解释干预的组间差。'), observe('本试验安排了52周的治疗。')],
    适用边界: [observe('收缩压是本文给出的估计指标。'), suggest('阅读时应保留原比较组和随访设置。')],
  },
  club: {
    开场与临床问题: [suggest('我们应该怎样读这项安慰剂对照研究？'), observe('原研究报告的是收缩压的组间差。')],
    主读论文与关键结果: [observe('主读为这篇安慰剂对照试验。'), observe('试验以随机分组比较干预与安慰剂。'),
      observe('收缩压组间估计差为 −5.1 mmHg。')],
    讨论问题: [suggest('激励受试者参加研究的因素会影响外推吗？'),
      suggest('安慰剂对照如何帮助辨别组间差异？'), suggest('若要评价患者在意的结局还需看什么？')],
    会后核对: [suggest('请回查方法部分的对照方案。')],
  },
  proposal: {
    立题依据与主问题: [observe('既有试验报告了收缩压估计差。'),
      suggest('同一干预与安慰剂相比能否改善目标患者的收缩压？')],
    拟议设计: [suggest('拟采用随机平行对照设计，对照组给予安慰剂。'),
      suggest('纳入对象和排除条件由研究小组预先确定。')],
    主要结局与数据可得性: [suggest('拟以收缩压作为主要结局，测量时点待定。'),
      suggest('需核查基线和随访收缩压记录可否得到。')],
    偏倚与实施前核对: [suggest('拟以相同的测量程序降低系统性差异。'), suggest('实施前核对资料缺失和失访。')],
  },
};

function cannedRuntime(change?: 'unknown' | 'sign' | 'rejected') {
  const calls: string[] = [];
  const runtime: WritingRuntime = {
    async *stream(options) {
      assert.equal(options.provider, job.model!.provider);
      assert.equal(options.model, job.model!.model);
      assert.equal(options.sessionId, job.sessionId);
      const payload = JSON.parse(options.messages[0]!.content[0]!.text);
      const purpose = payload.purpose as EditorialPurpose;
      if (payload.sentences) {
        calls.push('review');
        assert(payload.sentences.every((row: { evidence: { quote: string }[] }) => row.evidence[0]?.quote));
        yield { type: 'text-delta', text: JSON.stringify({ checked: payload.sentences.map((row: { sentence: number }) => row.sentence),
          issues: change === 'rejected' ? [{ sentence: 1, reason: '证据不支持该解释' }] : [] }) };
      } else {
        calls.push('author');
        const anchor = payload.evidence.find((row: { quote: string }) => row.quote === sourceRef.quote).id;
        const output = payload.chapters.map(({ title }: { title: string }) => ({
          title, sentences: scripts[purpose][title]!.map((row, i) => ({
            ...row, text: change === 'sign' ? row.text.replace('−5.1', '+5.1') : row.text,
            evidence: [change === 'unknown' ? 'E99999' : anchor], paragraph: i + 1,
          })),
        }));
        yield { type: 'text-delta', text: JSON.stringify(output) };
      }
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  return { runtime, calls };
}

test('editorial writing uses one distinct layout per purpose with an exact same-source review', async () => {
  const { runtime, calls } = cannedRuntime();
  const signal = new AbortController().signal;
  const outputs = await Promise.all((['full', 'club', 'proposal'] as const)
    .map(purpose => writeResearchEditorial(runtime, job, draft, purpose, signal)));
  assert.equal(new Set(outputs.map(row => row.sections[0]!.blocks[0]!.text)).size, 3);
  assert.deepEqual([...calls].sort(), ['author', 'author', 'author', 'review', 'review', 'review']);
  const result = outputs[0]!;
  assert.equal(result.reviewedSentences, 5);
  assert.deepEqual(result.sections[0]!.blocks[0]!.refs[0], sourceRef);
  assert.throws(() => validateResearchEditorial({ ...job, sources: [{ ...source, sha256: 'updated' }] }, draft, result, 'full'), /证据快照/);
  assert.throws(() => validateResearchEditorial(job, draft, { ...result, reviewedSentences: 4 }, 'full'), /不完整/);
});

test('checked chapters survive a sibling model failure and only the missing chapter is authored again', async () => {
  let saved: ResearchEditorialCheckpoint | undefined;
  let interrupt = true;
  const groups: string[][] = [];
  const runtime: WritingRuntime = {
    async *stream(options) {
      const payload = JSON.parse(options.messages[0]!.content[0]!.text);
      if (payload.sentences && interrupt && payload.sentences.some((row: { section: string }) => row.section === '适用边界')) {
        yield { type: 'text-delta', text: JSON.stringify({ checked: payload.sentences.map((row: { sentence: number }) => row.sentence),
          issues: [{ sentence: payload.sentences.find((row: { section: string }) => row.section === '适用边界').sentence, reason: '这一句的适用性无法从原文确认' }] }) };
      } else if (payload.rows) {
        yield { type: 'text-delta', text: '[]' };
      } else if (payload.chapters?.length === 1 && interrupt) {
        groups.push(payload.chapters.map((row: { title: string }) => row.title));
        yield { type: 'finish', reason: { kind: 'error' } };
        return;
      } else {
        if (payload.chapters) groups.push(payload.chapters.map((row: { title: string }) => row.title));
        yield* cannedRuntime().runtime.stream(options);
        return;
      }
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const save = async (key: string, chapters: ResearchEditorialCheckpoint['reviewed']) => {
    saved = { key, reviewed: [...(saved?.key === key ? saved.reviewed : []), ...chapters] };
  };
  const signal = new AbortController().signal;
  await assert.rejects(writeResearchEditorial(runtime, job, draft, 'full', signal, { save }), /适用边界/);
  assert.deepEqual(groups, [['核心结论', '适用边界'], ['适用边界']]);
  assert.deepEqual(saved?.reviewed.map(row => row.section.title), ['核心结论']);
  const checkpoint = structuredClone(saved!);
  interrupt = false;
  groups.length = 0;
  const published = await writeResearchEditorial(runtime, job, draft, 'full', signal, { checkpoint, save });
  assert.deepEqual(groups, [['适用边界']]);
  assert.deepEqual(published.sections[0], checkpoint.reviewed[0]?.section);
  assert.equal(published.reviewedSentences, 5);

  groups.length = 0;
  await writeResearchEditorial(runtime, job, { ...draft, sections: [{ ...draft.sections[0]!, content: '不同的结论底稿。' }, draft.sections[1]!] },
    'full', signal, { checkpoint, save });
  assert.deepEqual(groups, [['核心结论', '适用边界']]);
});

test('editorial writing refuses unknown anchors, flipped effect signs and failed semantic review', async () => {
  const signal = new AbortController().signal;
  for (const [change, error] of [['unknown', /未提供的证据编号/], ['sign', /统计数字/], ['rejected', /不支持该解释/]] as const) {
    await assert.rejects(writeResearchEditorial(cannedRuntime(change).runtime, job, draft, 'full', signal), error);
  }
});

test('a failed optional sentence is repaired independently or omitted while the reviewed prose stays identical', async () => {
  const badText = '随机试验把收缩压估计组间差记为 +5.1 mmHg。';
  for (const repair of [true, false]) {
    const authorCalls: number[][] = [];
    const reviewCalls: number[][] = [];
    const runtime: WritingRuntime = {
      async *stream(options) {
        const payload = JSON.parse(options.messages[0]!.content[0]!.text);
        let output: unknown;
        if (payload.sentences) {
          const ids = payload.sentences.map((row: { sentence: number }) => row.sentence);
          reviewCalls.push(ids);
          output = { checked: ids, issues: [] };
        } else {
          const anchor = payload.evidence.find((row: { quote: string }) => row.quote === sourceRef.quote).id;
          if (payload.rows) {
            authorCalls.push(payload.rows.map((row: { sentence: number }) => row.sentence));
            output = repair ? [{ sentence: 4, text: '这个估计来自随机分组的安慰剂对照。', kind: 'evidence', evidence: [anchor] }] : [];
          } else {
            const initial = structuredClone(scripts.full);
            initial.核心结论.push(observe(badText));
            output = payload.chapters.map(({ title }: { title: string }) => ({
              title, sentences: initial[title]!.map((row, i) => ({ ...row, paragraph: i + 1, evidence: [anchor] })),
            }));
          }
        }
        yield { type: 'text-delta', text: JSON.stringify(output) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };
    const report = await writeResearchEditorial(runtime, job, draft, 'full', new AbortController().signal);
    assert.deepEqual(authorCalls, [[4]]);
    assert.deepEqual(reviewCalls, repair ? [[1, 2, 3, 5, 6], [4]] : [[1, 2, 3, 5, 6]]);
    assert.deepEqual(report.sections[0]!.blocks.slice(0, 3).map(row => row.text), scripts.full.核心结论.map(row => row.text));
    assert.ok(report.sections.every(section => section.blocks.every(row => row.text !== badText)));
    assert.equal(report.omittedSentences, repair ? undefined : 1);
  }
});

test('the opening is re-authored if removing a failed sentence leaves a dangling reference', async () => {
  const attempts: string[][] = [];
  let needsRepair = true;
  const original = cannedRuntime().runtime;
  const runtime: WritingRuntime = {
    async *stream(options) {
      const payload = JSON.parse(options.messages[0]!.content[0]!.text);
      if (payload.chapters && !payload.rows) attempts.push(payload.chapters.map((row: { title: string }) => row.title));
      for await (const chunk of original.stream(options)) {
        if (chunk.type === 'text-delta' && payload.chapters && !payload.rows && needsRepair) {
          needsRepair = false;
          const chapters = JSON.parse(chunk.text);
          chapters[0].sentences[0].text = '这些获益来自安慰剂对照比较。';
          yield { type: 'text-delta', text: JSON.stringify(chapters) };
        } else yield chunk;
      }
    },
  };
  const report = await writeResearchEditorial(runtime, job, draft, 'full', new AbortController().signal);
  assert.deepEqual(attempts, [['核心结论', '适用边界'], ['核心结论']]);
  assert.equal(report.sections[0]?.blocks[0]?.text, scripts.full.核心结论[0]?.text);
});

test('editorial prose rejects package identifiers and bibliography housekeeping while preserving a concrete full-text gap', async () => {
  const report = await writeResearchEditorial(cannedRuntime().runtime, job, draft, 'full', new AbortController().signal);
  const withText = (text: string) => {
    const altered = structuredClone(report);
    altered.sections[0]!.blocks[0]!.text = text;
    return altered;
  };
  assert.throws(() => validateResearchEditorial(job, draft, withText('S12结果支持以安慰剂对照说明差异。'), 'full'), /来源内部编号/);
  assert.throws(() => validateResearchEditorial(job, draft, withText('应补齐发表年份、检索截止日期与各文的DOI或PMID。'), 'full'), /档案的整理事项/);
  assert.throws(() => validateResearchEditorial(job, draft, withText('当前所给片段不足以说明各组的失访情况。'), 'full'), /档案的整理事项/);
  assert.doesNotThrow(() => validateResearchEditorial(job, draft, withText('公开摘要无法确认缺失数据的分析口径，这部分需核对全文方法。'), 'full'));
});
