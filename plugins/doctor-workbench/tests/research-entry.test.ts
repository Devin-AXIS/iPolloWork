import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { digest } from '../src/materials.ts';
import { registerConversationTools } from '../src/conversation-tools.ts';
import { literatureEntryPrompt, readLiteratureEntry, type LiteratureEntryMode } from '../src/research-entry.ts';
import { literatureIntent, literatureLookupIdentifier } from '../src/research-intent.ts';
import { shouldComposeLiterature } from '../src/literature-composition.ts';
import { researchGapSnapshot } from '../src/research-gap.ts';
import { runResearchSop, shouldRunSop, sopStages } from '../src/research-sop.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import { WorkbenchStore } from '../src/store.ts';
import type { BriefDraft, NativeContext, Source, ToolExecution } from '../src/types.ts';

test('an explicit mode controls document routing while medical constraints still come from the question', () => {
  assert.equal(readLiteratureEntry(undefined), undefined);
  assert.deepEqual(readLiteratureEntry('文献任务：单篇精读\r\n\t\r\n　问题： 核对原文。'), { mode: 'reading', question: '核对原文。' });
  assert.equal(readLiteratureEntry('这是一条示例\n文献任务：单篇精读\n问题：核对原文。'), undefined);
  const question = '仅纳入随机对照试验。\n讨论成人治疗的结局。';
  const expected = { quick: 'quick', lookup: 'lookup', reading: 'reading', research: 'report', 'journal-club': 'report', proposal: 'report' } as const;
  for (const mode of Object.keys(expected) as LiteratureEntryMode[]) {
    const prompt = literatureEntryPrompt(mode, question);
    assert.deepEqual(readLiteratureEntry(prompt), { mode, question });
    assert.equal(literatureIntent(prompt).mode, expected[mode]);
    assert.equal(literatureIntent(prompt).scope, 'trials');
  }
  assert.equal(literatureIntent(literatureEntryPrompt('journal-club')).mode, 'ordinary');
  assert.equal(literatureIntent(literatureEntryPrompt('proposal', '请简短回答，不生成报告。')).mode, 'quick');
  assert.equal(literatureIntent(literatureEntryPrompt('reading', '解读这篇系统综述 DOI 10.1234/medical.')).mode, 'reading');
  assert.deepEqual(literatureLookupIdentifier('查证 https://pubmed.ncbi.nlm.nih.gov/37622681/，即 PMID 37622681。'), { field: 'pmid', value: '37622681' });
  assert.deepEqual(literatureLookupIdentifier('核对 DOI 10.1234/example. 的出处'), { field: 'doi', value: '10.1234/example' });
  assert.equal(literatureLookupIdentifier('核对 PMID 37622681 和 NCT04788511。'), undefined);
});

test('saved evidence can produce distinct report layouts and native historical reproductions without search or a writer', { timeout: 60_000 }, async t => {
  const path = await mkdtemp(join(tmpdir(), 'research-entry-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const workspaceId = 'w';
  const store = new WorkbenchStore(id => id === workspaceId ? { id, path, title: '测试' } : undefined);
  const question = '完成成人干预的循证调研。';
  const quote = 'The randomized study evaluated the prespecified patient-reported outcome during the treatment period.';
  const source: Source = { id: 'S1', name: 'An indexed randomized study', text: quote, sha256: digest(quote), acquired: 'abstract',
    url: 'https://pubmed.ncbi.nlm.nih.gov/11111111/', research: { kind: 'paper', pmid: '11111111', nctIds: [] } };
  const evidence = [evidenceRef(source, quote)!];
  const finding = '该随机试验在治疗期间评价了预设的患者报告结局。';
  const created = await store.create({ workspaceId, kind: 'literature', flow: 'conversation', title: '成人干预', notes: question,
    duration: 5, audience: '医生', sources: [source] });
  const saved = await store.update(workspaceId, created.id, current => {
    Object.assign(current, { native: true, activeNative: true, materialScope: 'public', sopEnabled: true, sessionId: 'session', phase: 'running', nativeTurn: 1, model: { provider: 'test', model: 'test' } });
    current.researchSop = { schemaVersion: 1, question, intent: literatureIntent(question), provider: 'openai-codex', model: 'gpt-6.1-sol',
      sourceSnapshot: researchGapSnapshot(current), startedAt: current.createdAt,
      stages: sopStages.slice(0, 6).map((name, index) => ({ name, step: index + 1, at: current.createdAt, status: '完成', summary: name })),
      card: { audience: '医生', purpose: '比较成人干预', depth: '专题', deliverable: '报告', population: '符合原试验纳入条件的成人', intervention: '研究干预',
        comparison: '对照组', outcomes: ['患者报告结局'], period: '近五年', languages: '中英文', include: ['随机试验'], exclude: [], assumptions: [] },
      coverage: [{ question: '患者报告结局', status: '已回答', answer: finding, boundary: '限该试验的治疗观察期。', refs: evidence }],
      reading: { lead: [{ claim: finding, refs: evidence }], highlights: [], milestones: [], questions: [
        { question: '治疗结束后的患者报告结局能否持续？', gap: '现有试验只提及治疗期间的患者报告结局。', design: '拟以治疗结束时为起点，实施前瞻性延长随访。',
          data: '记录治疗结束时点、患者报告结局和后续用药。', gapType: '待研究的问题', bias: '记录失访并预设缺失数据处理规则。', refs: evidence },
        { question: '原文终点定义待复核', gap: '本轮材料未附终点的操作定义。', design: '翻查已入库试验的统计计划和结果表。', data: '保留原终点定义及版本。', gapType: '本轮材料缺口', refs: evidence },
      ], discussion: [{ role: '证据核对', topic: '核对试验终点和观察期', action: '报告原试验患者报告结局及实际随访范围。', refs: evidence }] },
    };
  });
  const draft = { kind: 'literature', title: '成人干预循证报告', summary: finding, sections: [
    { title: '主要研究与结局', content: finding, refs: evidence, claimEvidence: [{ claim: finding, refs: evidence }] },
  ], papers: [], checks: [], faqs: [], missing: ['具体量表仍待核查。'], reviewNotes: ['核对原试验入组与随访。'] } satisfies BriefDraft;
  const first = await store.publishBrief(workspaceId, created.id, draft, 0, 'assistant', 'session', undefined, undefined,
    { sourceSnapshot: researchGapSnapshot(saved), nativeTurn: 1,
      stage: { step: 7, name: sopStages[6], at: saved.createdAt, status: '完成', summary: '完整报告已保存' } });
  const formats = first.researchSop!.release!.formats;
  const firstFiles = await Promise.all(formats.map(format => store.artifact(workspaceId, created.id, 1, format)));
  const noNetwork = async (): Promise<never> => { throw Error('另存版式不应调用检索'); };
  const signal = t.signal;
  type ResearchTool = { name: string; execute(args: Record<string, never>, execution: ToolExecution): Promise<unknown> };
  const tools = new Map<string, ResearchTool>();
  const context = {
    effect() {}, get() {}, workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ id: workspaceId, sessionIds: ['fixture'], defaultEnvironmentId: path }] },
    tools: { register(tool: ResearchTool) { tools.set(tool.name, tool); } },
  } as unknown as NativeContext;
  registerConversationTools(context, store, signal, async () => ({ job: first }));
  const result = await tools.get('medical_research_sop')!.execute({}, { agent: { id: 'session', session: { id: 'fixture', header: { cwd: path } } }, signal });
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)), 'the native tool result must be lossless JSON with no guideline data');
  assert.deepEqual((result as { guidelines: unknown[] }).guidelines, []);
  function submit(mode: LiteratureEntryMode, turn: number, questionText = question) {
    return submitText(literatureEntryPrompt(mode, questionText), turn);
  }
  async function submitText(text: string, turn: number) {
    return store.update(workspaceId, created.id, current => {
      const id = 'turn-' + turn;
      current.phase = 'running'; current.nativeTurn = turn; current.pendingTurnId = id;
      (current.turns ??= []).push({ id, text, createdAt: current.updatedAt });
    });
  }
  const clubTurn = await submit('journal-club', 2);
  assert.equal(shouldRunSop(clubTurn), true);
  assert.equal(shouldComposeLiterature(clubTurn), false);
  const club = await runResearchSop(store, noNetwork, undefined, clubTurn, 'session', signal);
  const clubMarkdown = (await store.artifact(workspaceId, created.id, 2, 'md')).toString();
  const clubWord = strFromU8(unzipSync(await store.artifact(workspaceId, created.id, 2, 'docx'))['word/document.xml']!);
  for (const text of [clubMarkdown, clubWord]) {
    assert.match(text, /读书会报告[\s\S]*临床问题与主要结论[\s\S]*读书会讨论与分工[\s\S]*依据档案/);
    assert.doesNotMatch(text, /循证调研流程记录/);
  }
  assert.equal(club.briefRevisions?.at(-1)?.researchLayout?.sections.find(section => section.title === '关键结局与适用范围')?.blocks[0]?.refs[0]?.quote, quote);
  const proposal = await runResearchSop(store, noNetwork, undefined, await submit('proposal', 3), 'session', signal);
  const proposalMarkdown = (await store.artifact(workspaceId, created.id, 3, 'md')).toString();
  assert.match(proposalMarkdown, /科研开题稿[\s\S]*立题依据与已核对现状[\s\S]*拟议研究设计[\s\S]*候选结局与所需数据[\s\S]*偏倚控制与实施前核对/);
  assert.doesNotMatch(proposalMarkdown, /读书会讨论与分工/);
  assert.equal(proposal.briefRevisions?.[1]?.researchLayout?.label, '读书会报告');
  assert.deepEqual(proposal.researchSop?.sourceSnapshot, first.researchSop?.sourceSnapshot);
  assert.deepEqual(proposal.researchSop?.coverage, first.researchSop?.coverage);
  assert.equal(proposal.researchSop?.question, question);
  assert.equal(proposal.researchSop?.release?.version, 3);
  for (const [index, format] of formats.entries()) assert.deepEqual(await store.artifact(workspaceId, created.id, 1, format), firstFiles[index]);
  const switchedBack = await runResearchSop(store, noNetwork, undefined, await submit('research', 4), 'session', signal);
  assert.equal(switchedBack.researchSop?.release?.version, 4);
  assert.equal(switchedBack.briefRevisions?.at(-1)?.researchLayout, undefined);
  assert.equal(switchedBack.briefRevisions?.[2]?.researchLayout?.label, '科研开题稿');
  const clubFromChat = await runResearchSop(store, noNetwork, undefined, await submitText('把刚才的报告改成读书会讲稿。', 5), 'session', signal);
  assert.equal(clubFromChat.briefRevisions?.at(-1)?.researchLayout?.label, '读书会报告');
  const proposalFromChat = await runResearchSop(store, noNetwork, undefined, await submitText('基于以上证据，写一份科研开题稿，并输出 Excel。', 6), 'session', signal);
  assert.equal(proposalFromChat.briefRevisions?.at(-1)?.researchLayout?.label, '科研开题稿');
  assert.ok((await store.artifact(workspaceId, created.id, 6, 'xlsx')).length);
  assert.deepEqual(proposalFromChat.researchSop?.sourceSnapshot, first.researchSop?.sourceSnapshot);
  const chatOnly = await submitText('用刚才的证据做完整循证分析，但不要生成文件，只在聊天中给我。', 7);
  const fileList = await readdir(await store.directory(workspaceId, created.id));
  let chatAnswer = '';
  const chatJob = await runResearchSop(store, noNetwork, undefined, chatOnly, 'session', signal, undefined, undefined, undefined,
    answer => { chatAnswer = answer.markdown; });
  assert.match(chatAnswer, /患者报告结局[\s\S]*https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/11111111\//u);
  assert.equal(chatJob.researchSop?.release?.version, 6);
  assert.equal(chatJob.researchSop?.chatCompleted?.turnId, chatOnly.pendingTurnId);
  assert.deepEqual(await readdir(await store.directory(workspaceId, created.id)), fileList);
  await assert.rejects(store.publishBrief(workspaceId, created.id, draft, 6, 'assistant', 'session'), /仅需聊天回答/);
  const different = await submit('research', 8, '调研其他成人干预。');
  assert.equal(shouldRunSop(different), false);
  await assert.rejects(runResearchSop(store, noNetwork, undefined, different, 'session', signal), /新的文献问题/);
});
