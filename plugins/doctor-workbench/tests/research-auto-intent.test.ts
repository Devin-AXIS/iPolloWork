import assert from 'node:assert/strict';
import { test } from 'node:test';
import { literatureEntryPrompt } from '../src/research-entry.ts';
import { activeLiteratureIntent, inferLiteratureIntent, selectedResearchReport } from '../src/research-intent.ts';
import type { Job } from '../src/types.ts';

test('bare questions identify purpose, audience, evidence scope and delivery independently', () => {
  const questions = [
    ['先给一段话，不要文档', 'quick'],
    ['核对 PMID 37622681 的题名和年份', 'lookup'],
    ['精读同一 PMID 37622681 的研究设计和局限', 'reading'],
    ['解读 PMID 37622681 的研究设计和局限', 'reading'],
    ['麻烦读一下《论文全名》', 'reading'],
    ['PMID 37622681，给我简短说一下结论。', 'quick'],
    ['这篇论文的核心结论是什么？', 'quick'],
    ['只查近五年中国 HFpEF 指南，出完整循证报告', 'research'],
    ['把刚才的报告整理成读书会讲稿', 'journal-club'],
    ['基于以上证据做科研开题稿', 'proposal'],
    ['请写一份近五年成人 HFpEF 的文献综述', 'research'],
  ] as const;
  for (const [input, purpose] of questions) assert.equal(inferLiteratureIntent(input).entryMode, purpose, input);
  const guideline = inferLiteratureIntent('只查近五年中国指南，做完整循证综述');
  assert.equal(guideline.scope, 'guidelines');
  assert.equal(guideline.chinaOnly, true);
  assert.equal(guideline.delivery, 'file');
  const patient = inferLiteratureIntent('用通俗的话解释给家属，系统调研近五年证据。');
  assert.equal(patient.patient, true);
  assert.equal(patient.mode, 'report');
  assert.equal(inferLiteratureIntent('查一下肾病的文献').entryMode, undefined);
});

test('a quick introduction, chat delivery and contradictory directions keep distinct plans', () => {
  const staged = inferLiteratureIntent('先给一段话，再生成完整报告');
  assert.equal(staged.sequence, 'quick-then-report');
  assert.equal(staged.mode, 'report');
  assert.equal(staged.delivery, 'file');
  assert.equal(inferLiteratureIntent('先简要回答我一个结论，接着按完整报告导出 Word。').sequence, 'quick-then-report');
  const chat = inferLiteratureIntent('完整循证分析，但不要生成文档，在聊天给我');
  assert.equal(chat.mode, 'report');
  assert.equal(chat.delivery, 'chat');
  assert.equal(chat.format, undefined);
  assert.equal(inferLiteratureIntent('把这件事的完整循证综合直接回复在聊天里面，不用给文件。').delivery, 'chat');
  const conflict = inferLiteratureIntent('不要文档，给我 Word');
  assert.equal(conflict.mode, 'ordinary');
  assert.equal(conflict.clarification, 'delivery');
  const conflictingReport = '做完整循证分析，不要文档，另存为 Excel';
  assert.equal(inferLiteratureIntent(conflictingReport).clarification, 'delivery');
  const resolvedChat = inferLiteratureIntent(conflictingReport, 'chat');
  assert.equal(resolvedChat.mode, 'report');
  assert.equal(resolvedChat.delivery, 'chat');
  assert.equal(resolvedChat.format, undefined);
  assert.equal(resolvedChat.clarification, undefined);
  const resolvedFile = inferLiteratureIntent(conflictingReport, 'file');
  assert.equal(resolvedFile.mode, 'report');
  assert.equal(resolvedFile.delivery, 'file');
  assert.equal(resolvedFile.format, 'xlsx');
  assert.equal(resolvedFile.clarification, undefined);
  const replacement = inferLiteratureIntent('不要 Excel，导出 PPTX');
  assert.equal(replacement.clarification, undefined);
  assert.equal(replacement.format, 'pptx');
  assert.equal(inferLiteratureIntent(literatureEntryPrompt('lookup', '一句话精读 PMID 37622681')).entryMode, 'lookup');
});

test('everyday preparation requests identify purpose while respecting an explicit action', () => {
  const implicit = [
    ['下周科里要讨论，帮我准备一下', 'journal-club', 'same'],
    ['下周读书会有20分钟，给我一个引导讨论思路', 'journal-club', 'same'],
    ['科里明天汇报，帮我准备一下', 'journal-club', 'same'],
    ['组会要讲 CAMEO-SEMA，怎么开场？', 'journal-club', undefined],
    ['下周科室讨论这个题，给我几个讨论问题', 'journal-club', 'same'],
    ['准备组会，帮我把上面研究串一下', 'journal-club', 'same'],
    ['我现在准备开题，从上面找一个问题', 'proposal', 'same'],
    ['目前在开题，帮我从这些 RCT 找一个可研究的问题', 'proposal', 'same'],
    ['准备开题，帮我从非小细胞肺癌新辅助治疗找一个方向', 'proposal', undefined],
    ['从上面文献帮我想可做的研究方向，我下周开题', 'proposal', 'same'],
    ['换成肺癌，按上一份结构输出', 'research', 'new'],
    ['换成患者也能读懂的版本', 'quick', 'same'],
    ['改成完整循证分析', 'research', 'same'],
    ['换成肺癌报告，做完整循证分析', 'research', 'new'],
  ] as const;
  for (const [text, entryMode, evidenceContext] of implicit) {
    assert.equal(inferLiteratureIntent(text).entryMode, entryMode, text);
    assert.equal(inferLiteratureIntent(text).evidenceContext, evidenceContext, text);
  }
  assert.equal(inferLiteratureIntent('下周科里要讨论，给我一句话说明主要局限').entryMode, 'quick');
  assert.equal(inferLiteratureIntent('开题要用，核对 PMID 37622681 的题名和年份').entryMode, 'lookup');
  assert.equal(inferLiteratureIntent('核对 PMID 37622681，文献讨论会要用').entryMode, 'lookup');
  assert.equal(inferLiteratureIntent('开题报告要用，精读一下 PMID 37622681').entryMode, 'reading');
  assert.equal(inferLiteratureIntent('读书会要用，帮我精读 PMID 37622681').entryMode, 'reading');
  assert.equal(inferLiteratureIntent('下周科里要讨论，请帮我准备完整循证报告').entryMode, 'research');
  assert.equal(inferLiteratureIntent('我目前不准备开题，仅核对 PMID 37622681 的题名').entryMode, 'lookup');
  assert.equal(inferLiteratureIntent('我现在准备开题').mode, 'ordinary');
  assert.equal(inferLiteratureIntent('不用另开新问题，按原来的材料再整理').evidenceContext, 'same');
  assert.equal(inferLiteratureIntent('按这个范围继续').mode, 'ordinary');
  assert.equal(inferLiteratureIntent(literatureEntryPrompt('quick', '先给一句话，再生成完整报告')).mode, 'quick');
});

test('a report conversion retains its question, a changed scope or topic retains the new instruction', () => {
  const question = '系统调研近五年 GLP-1 与 HFpEF 的证据。';
  const before = { question, intent: inferLiteratureIntent(literatureEntryPrompt('journal-club', question)) };
  function follow(text: string) {
    return { notes: text, researchSop: before } as Job;
  }
  assert.deepEqual(selectedResearchReport(follow('把刚才的结果整理成科研开题稿')), { question, layout: 'proposal' });
  assert.deepEqual(selectedResearchReport(follow('我现在准备开题，从上面找一个问题')), { question, layout: 'proposal' });
  assert.deepEqual(selectedResearchReport(follow('下周科里要讨论，帮我准备一下')), { question, layout: 'club' });
  assert.deepEqual(selectedResearchReport(follow('沿用证据另存为 Word')), { question, layout: 'club' });
  assert.equal(activeLiteratureIntent(follow('沿用证据另存为 Word')).delivery, 'file');
  const chatOnly = '沿用刚才 GLP-1 与 HFpEF 的依据，做一份完整循证分析，把正文放在聊天里，不要生成文档。';
  assert.deepEqual(selectedResearchReport(follow(chatOnly)), { question, layout: undefined });
  assert.equal(activeLiteratureIntent(follow(chatOnly)).delivery, 'chat');
  const adjustment = '把刚才的报告改成开题稿，只查近三年';
  assert.equal(inferLiteratureIntent(adjustment).evidenceContext, 'changed');
  assert.equal(selectedResearchReport(follow(adjustment))?.question, adjustment);
  const newTopic = '换成肺癌，按上一份结构输出';
  assert.equal(inferLiteratureIntent(newTopic).evidenceContext, 'new');
  assert.deepEqual(selectedResearchReport(follow(newTopic)), { question: newTopic, layout: 'club' });
  assert.equal(selectedResearchReport(follow('继续完成循证调研报告')), undefined);
  assert.equal(activeLiteratureIntent(follow('继续完成循证调研报告')).reportLayout, 'club');
});

test('the active report uses the resolved question only on the corresponding user turn', () => {
  const question = '系统调研 HFpEF 四项结局。\n本轮只纳入随机对照试验。';
  const intent = inferLiteratureIntent(question);
  assert.equal(intent.scope, 'trials');
  const job = { notes: '按这个范围继续', pendingTurnId: 't2', literatureRouting: {
    resolved: { kind: 'scope', turnId: 't2', question, intent },
  } } as Job;
  assert.equal(activeLiteratureIntent(job).scope, 'trials');
  assert.deepEqual(selectedResearchReport(job), { question, layout: undefined });
  assert.equal(activeLiteratureIntent({ ...job, pendingTurnId: 't3' }).mode, 'ordinary');
  assert.equal(selectedResearchReport({ ...job, pendingTurnId: 't3' }), undefined);
});
