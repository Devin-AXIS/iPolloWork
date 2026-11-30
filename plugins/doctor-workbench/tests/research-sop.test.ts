import { unzipSync, strFromU8 } from 'fflate';
import { activeLiteratureIntent, citedTrials, literatureIntent, matchesLiteratureScope, neoadjuvantNsclcQueries } from '../src/research-intent.ts';
import { renderResearchFormats } from '../src/research-formats.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkbenchStore } from '../src/store.ts';
import { ckdSlopeQuery, runResearchSop } from '../src/research-sop.ts';
import { readingPapers } from '../src/research-reading.ts';
import { paperSource, researchSearch } from '../src/research.ts';
import { researchWorkflowActions } from '../src/research-workflow.ts';
import { advanceLiteratureClarification } from '../src/literature-continuation.ts';
import { compareScopeScreening, scopeComparisonGroups } from '../src/research-scope-comparison.ts';
import type { Source } from '../src/types.ts';
import { ResearchModelUnavailable, type WritingRuntime } from '../src/research-writing.ts';

test('the CKD slope paper is targeted only for a relevant two-trial question', () => {
  const task = '对比 DAPA-CKD 与 EMPA-KIDNEY 延缓无糖尿病 CKD 人群肾功能下降的证据。';
  assert.deepEqual(ckdSlopeQuery(task), { field: 'pmid', value: '38061371' });
  assert.deepEqual(ckdSlopeQuery('比较 33338413 和 36331190 中无糖尿病人群的 eGFR 总斜率与慢性斜率。'), { field: 'pmid', value: '38061371' });
  assert.equal(ckdSlopeQuery(task + '仅纳入两项原始主报告。'), undefined);
  assert.equal(ckdSlopeQuery('整理 EMPA-KIDNEY 无糖尿病人群 eGFR 斜率。'), undefined);
  assert.equal(ckdSlopeQuery('比较无糖尿病人群 DAPA-CKD 与 EMPA-KIDNEY 的不良反应。'), undefined);
});

test('scope differences count publications once and distinguish absent screening from an exclusion', () => {
  const paper = (id: string, pmid: string): Source => ({
    id, name: 'Trial publication ' + pmid, text: 'Abstract', sha256: id, acquired: 'abstract',
    research: { kind: 'paper', pmid, design: 'Randomized Controlled Trial', nctIds: ['NCT01234567'] },
  });
  const parent = paper('S1', '11111111');
  const article: Source = { ...parent, id: 'S6', acquired: 'fulltext',
    literatureDocument: { paperSourceId: parent.id, part: 'article', provider: 'PMC', license: 'CC BY' } };
  const separateReports = [paper('S2', '22222222'), paper('S3', '33333333'), paper('S4', '44444444')];
  function decision(sourceId: string, value: '纳入' | '排除', reason: string = value) {
    return { sourceId, decision: value, reason, basis: { sourceId, quote: reason }, extraction: [] };
  }
  const archive = { sources: [parent, ...separateReports], researchSop: { screening: [
    decision('S1', '纳入'), decision('S2', '纳入'), decision('S3', '排除'), decision('S4', '纳入'),
  ] } };
  const comparison = compareScopeScreening(1, archive, { rows: [
    decision('S6', '纳入'), decision('S2', '排除', '日期不合'), decision('S3', '纳入'),
  ], sources: [parent, article, ...separateReports], period: '近三年', primaryOnly: true });
  assert.ok(comparison);
  assert.deepEqual(scopeComparisonGroups(comparison).map(group => group.rows.length), [1, 1, 2, 0]);
  const kept = comparison.rows.find(row => row.status === '继续纳入');
  assert.deepEqual([kept?.before?.sourceId, kept?.after?.sourceId], ['S1', 'S6']);
  assert.equal(comparison.rows.find(row => row.before?.sourceId === 'S2')?.after?.reason, '日期不合');
  assert.equal(comparison.rows.find(row => row.before?.sourceId === 'S4')?.after, undefined);
  assert.equal(compareScopeScreening(1, {}, { rows: [], sources: [], period: '近三年' }), undefined);
});

test('switching the session model resumes only screening batches not saved by the old model', async () => {
  const path = await mkdtemp(join(tmpdir(), 'sop-screening-'));
  try {
    const store = new WorkbenchStore(id => id === 'ws' ? { id, path, title: id } : undefined);
    const question = '请系统调研成人高血压干预证据，生成完整循证报告';
    const sources = Array.from({ length: 4 }, (_, i) => ({ id: `S${i + 1}`, name: `Adult hypertension randomized trial ${i + 1}`,
      text: `Adult hypertension randomized trial ${i + 1}\nAdults with hypertension were randomly assigned.`, sha256: `snapshot-${i + 1}`, acquired: 'abstract' as const,
      research: { kind: 'paper' as const, nctIds: [], design: 'Randomized Controlled Trial', year: '2025' } }));
    const created = await store.create({ workspaceId: 'ws', kind: 'literature', title: question, notes: question, audience: '医生', duration: 10, sources });
    const original = await store.update('ws', created.id, job => {
      Object.assign(job, { native: true, materialScope: 'public', sessionId: 'session', phase: 'running', nativeTurn: 1 });
      job.model = { provider: 'deepseek', model: 'deepseek-v4-pro' };
      job.researchSop = { schemaVersion: 1, question, provider: 'old', model: 'stale-value', startedAt: job.createdAt,
        stages: [{ step: 1, name: '任务定性', status: '完成', at: job.createdAt, summary: '' },
          { step: 2, name: '检索设计与执行', status: '完成', at: job.createdAt, summary: '' }],
        card: { audience: '医师', purpose: '综述', depth: '专题', deliverable: '报告', population: '成人高血压', intervention: '受试干预',
          comparison: '安慰剂', outcomes: ['血压'], period: '近五年', languages: '中英文', include: ['成人高血压'], exclude: ['儿童'], assumptions: [] },
        plan: [], searches: [] };
    });
    const calls: { model: string; ids: string[] }[] = [];
    const runtime: WritingRuntime = { async *stream(input) {
      if (!input.system.includes('按PICO、年代')) {
        yield { type: 'finish', reason: { kind: 'error' } };
        return;
      }
      const { records } = JSON.parse(input.messages[0].content[0].text).data as { records: { id: string; title: string }[] };
      const ids = records.map(row => row.id);
      calls.push({ model: input.model, ids });
      if (input.model === 'deepseek-v4-pro' && ids.includes('S4')) {
        yield { type: 'finish', reason: { kind: 'error' } };
        return;
      }
      yield { type: 'text-delta', text: JSON.stringify(records.map(row => ({ sourceId: row.id, decision: '纳入', reason: '目标研究', basis: row.title, extraction: {} }))) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } };
    const search = async () => { throw Error('已有检索不得重跑'); };
    const signal = new AbortController().signal;
    await assert.rejects(runResearchSop(store, search, runtime, original, 'session', signal), ResearchModelUnavailable);
    const checkpoint = await store.get('ws', created.id);
    assert.deepEqual(checkpoint.researchSop?.preliminaryScreening?.map(row => row.sourceId), ['S1', 'S2', 'S3']);
    assert.deepEqual(checkpoint.researchSop?.stages.map(row => row.step), [1, 2]);
    assert.equal(checkpoint.researchSop?.model, 'deepseek-v4-pro');
    const continued = await store.update('ws', created.id, job => {
      job.model = { provider: 'openai-codex', model: 'gpt-6.1-sol' };
      job.nativeTurn = 2;
    });
    await assert.rejects(runResearchSop(store, search, runtime, continued, 'session', signal), ResearchModelUnavailable);
    const completed = await store.get('ws', created.id);
    assert.deepEqual(completed.sources, checkpoint.sources);
    assert.deepEqual(completed.researchSop?.searches, checkpoint.researchSop?.searches);
    assert.deepEqual(completed.researchSop?.stages.map(row => row.step), [1, 2, 3]);
    assert.deepEqual(completed.researchSop?.screening?.slice(0, 3), checkpoint.researchSop?.preliminaryScreening);
    assert.deepEqual(calls.filter(row => row.model === 'gpt-6.1-sol'), [{ model: 'gpt-6.1-sol', ids: ['S4'] }]);
    assert.equal(completed.researchSop?.screening?.at(-1)?.model?.provider, 'openai-codex');
  } finally { await rm(path, { recursive: true, force: true }); }
});

test('seven-step research resumes a checkpoint, preserves exclusion and exports the evidence audit', async () => {
  const path = await mkdtemp(join(tmpdir(), 'sop-test-'));
  try {
    const store = new WorkbenchStore(id => id === 'workspace' ? { id, path, title: id } : undefined);
    const question = '请针对成人慢病干预做近五年循证调研，输出 Excel 和证据时间线';
    const fresh = await store.create({ workspaceId: 'workspace', kind: 'literature', flow: 'conversation',
      title: question, notes: question, audience: '医生', duration: 5, sources: [] });
    const job = await store.update('workspace', fresh.id, job => {
      Object.assign(job, { native: true, materialScope: 'public', sessionId: 'session', phase: 'running', nativeTurn: 1, model: { provider: 'test', model: 'test' } });
    });
    const title = 'A randomized study in adults with chronic disease';
    const excluded = 'A trial in children with a different condition';
    const laterExcluded = 'A separate report in children with a different condition';
    const ancillary = 'Chronic disease outcomes: a prespecified analysis of the randomized trial';
    const quote = 'The randomized comparison was assessed using masked outcome adjudication.';
    const indexed = (name: string, pmid: string) => paperSource({ title: name, pmid, abstract: quote,
      pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/', europePmcUrl: '', doiUrl: '', pmcUrl: '',
      doi: '', year: '2024', journal: 'Test journal', design: 'Randomized Controlled Trial', pubTypes: [], sources: ['Test'] }, '2026-11-24T00:00:00Z');
    let calls = 0;
    const search = researchSearch(store, async query => {
      calls++;
      return { sources: [indexed(title, '11111111'), indexed(excluded, '22222222')], total: 2,
        trace: { criterion: 'query', query: query.value, limit: 2, searchedAt: '2026-11-25T16:30:00Z',
          services: [{ name: 'PubMed', query: query.value, status: 'ok' }, { name: 'Europe PMC', query: query.value, status: 'not-run' }] } };
    });
    const card = { audience: '医师', purpose: '研究梳理', depth: '专题', deliverable: '文献调研', population: '成人',
      intervention: '受试干预', comparison: '安慰剂', outcomes: ['临床结局'], period: '近五年', languages: '中英文',
      include: ['成人慢病'], exclude: ['儿童'], assumptions: [] };
    let breakScreening = true;
    const runtime: WritingRuntime = {
      async *stream(input) {
        let output: unknown;
        if (input.system.includes('拟定任务卡')) output = card;
        else if (input.system.includes('转换成可实际提交的词')) output = { disease: ['chronic disease'], intervention: ['test treatment'], china: '慢病指南', international: 'chronic disease guideline' };
        else if (input.system.includes('按PICO、年代')) {
          const { records } = JSON.parse(input.messages[0].content[0].text).data;
          output = breakScreening ? [] : [
            { sourceId: 'S1', decision: '纳入', reason: '成人比较研究', basis: title, extraction: { '主要终点或研究问题': quote } },
            { sourceId: 'S2', decision: '排除', reason: '儿童研究', basis: excluded, extraction: {} },
            { sourceId: 'S3', decision: '排除', reason: '儿童研究', basis: laterExcluded, extraction: {} },
            { sourceId: 'S4', decision: '纳入', reason: '带有随机试验题录标签', basis: ancillary, extraction: {} },
          ].filter(row => records.some((record: { id: string }) => record.id === row.sourceId));
        }
        else if (input.system.includes('逐篇评价')) output = [{ sourceId: 'S1', design: '随机比较研究', role: '比较证据', limitation: '摘要不足以判断完整偏倚风险', certainty: '信息不足', basis: quote }];
        else if (input.system.includes('按titles顺序写中文章节')) {
          assert.match(input.system, /医学证据综合写作[\s\S]*医学报告整理与交付/);
          const { evidence, titles } = JSON.parse(input.messages[0].content[0].text).data;
          const id = evidence.find((card: { sourceId: string; quote: string }) => card.sourceId === 'S1' && card.quote.includes(quote)).id;
          output = { reportTitle: '成人慢病干预证据研读', sections: titles.map((title: string, index: number) => ({ title,
            heading: ['这项试验如何判定结局', '疗效改善多项指标，安全仍需权衡'][index] ?? title, sentences: [
            { text: '试验使用了盲法结局判定。', outcomeIndex: index === 0 ? null : 0, boundary: '仅限已读摘要。', evidence: [id], paragraph: 1 },
            { text: '风险下降20%。', evidence: [id], paragraph: 1 },
          ] })).reverse(), missing: Array.from({ length: 12 }, (_, i) => '待补证据项 ' + (i + 1)), reading: {
            lead: [{ text: '这篇成人随机比较试验采用了盲法结局判定。', evidence: [id] }, { text: '风险下降99%。', evidence: [id] }],
            milestones: [{ sourceId: 'S1', text: '用盲法判定补充对结局测量方法的判断。', evidence: [id] }],
            questions: [{ gap: '现有摘要只交代了盲法结局判定的方法。', question: '不同结局判定方式会影响测量结果吗？',
              design: '拟在新试验中嵌入结局判定方法的比较。', data: '保存独立判定及复核结果和分歧原因。', evidence: [id] }],
          } };
        }
        else throw Error('unexpected model prompt');
        yield { type: 'text-delta', text: JSON.stringify(output) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };
    const signal = new AbortController().signal;
    await assert.rejects(runResearchSop(store, search, runtime, job, 'wrong-session', signal), /当前公开文献/);
    await assert.rejects(runResearchSop(store, search, runtime, job, 'session', signal), /条目数/);
    const incomplete = await store.get(job.workspaceId, job.id);
    assert.deepEqual(incomplete.researchSop?.stages.map(row => row.step), [1, 2]);
    assert.equal(incomplete.briefRevisions?.length, 0);
    breakScreening = false;
    const resuming = await store.update(job.workspaceId, job.id, current => {
      current.turns?.unshift({ id: 'earlier-chat', text: '给我一段话简短回答，不要文档', createdAt: current.createdAt });
      current.nativeTurn = 2;
      current.pendingTurnId = 'resume-report';
      current.turns?.push({ id: 'resume-report', text: researchWorkflowActions.resume.prompt, createdAt: current.updatedAt });
    });
    const complete = await runResearchSop(store, search, runtime, resuming, 'session', signal);
    assert.equal(calls, 6);
    assert.deepEqual(complete.researchSop?.stages.map(row => row.step), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(complete.researchSop?.question, question);
    assert.equal(complete.briefRevisions?.[0]?.turnId, 'resume-report');
    assert.equal(complete.researchSop?.screening?.[1].decision, '排除');
    assert.equal(complete.researchSop?.quality?.length, 1);
    assert.ok(complete.researchSop?.comparisons?.every(row => row.status === '信息不足'));
    const again = await runResearchSop(store, search, runtime, job, 'session', signal);
    assert.equal(again.briefRevisions?.length, 1);
    for (const format of ['docx', 'club.docx', 'md', 'csv', 'json']) assert.ok((await store.artifact(job.workspaceId, job.id, 1, format)).length);
    const archive = JSON.parse((await store.artifact(job.workspaceId, job.id, 1, 'json')).toString());
    assert.equal(archive.researchSop.screening[0].basis.location.snapshotSha256, archive.sources[0].sha256);
    assert.equal(archive.claimEvidence.length, 4);
    assert.equal(archive.researchSop.coverage[0].boundary, '仅限已读摘要。');
    assert.equal(archive.researchSop.reading.questions.length, 1);
    assert.equal(archive.researchSop.reading.milestones[0].refs[0].sourceId, 'S1');
    const markdown = (await store.artifact(job.workspaceId, job.id, 1, 'md')).toString();
    assert.match(markdown, /# 成人慢病干预证据研读[\s\S]*报告要点[\s\S]*\[S1\]\(<https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/11111111\/>\)[\s\S]*这项试验如何判定结局[\s\S]*逐问回答与证据边界[\s\S]*参考文献与官方来源[\s\S]*依据档案/);
    assert.match(markdown, /^## 五、关键结局对比$/mu);
    assert.doesNotMatch(markdown, /疗效改善多项指标，安全仍需权衡/u);
    const word = unzipSync(await store.artifact(job.workspaceId, job.id, 1, 'docx'));
    assert.match(strFromU8(word['word/document.xml']), /w:hyperlink/);
    assert.doesNotMatch(strFromU8(word['word/document.xml']), /循证调研流程记录|正文引用的原文片段|masked outcome adjudication/);
    assert.doesNotMatch(markdown, /分层检索执行记录|逐篇筛选、原文提取与质量初评/);
    assert.match(JSON.stringify(archive.claimEvidence), /masked outcome adjudication/);
    assert.ok(archive.researchSop.searches.length > 0);
    assert.match(markdown, /试验综述与指南证据时间线[\s\S]*用盲法判定[\s\S]*优先研究问题[\s\S]*拟议设计[\s\S]*所需数据/);
    assert.match(markdown, /检索策略与证据范围[\s\S]*文献数据库检索日期 2026-11-26（北京时间）。本轮查询 PubMed/);
    assert.doesNotMatch(markdown.split(/^## [一二三四五六七八九十]+、检索策略与证据范围$/mu)[1]!.split(/^## [一二三四五六七八九十]+、参考文献与官方来源$/mu)[0]!, /Europe PMC/);
    assert.doesNotMatch(markdown, /风险下降99%/);
    assert.match(strFromU8(word['word/_rels/document.xml.rels']), /pubmed.ncbi.nlm.nih.gov\/11111111/);
    const handout = unzipSync(await store.artifact(job.workspaceId, job.id, 1, 'club.docx'));
    const handoutText = strFromU8(handout['word/document.xml']);
    assert.match(handoutText, /读书会短稿[\s\S]*盲法结局判定[\s\S]*检索范围 · 检索日期[\s\S]*读书会讨论与分工[\s\S]*临床主持[\s\S]*证据核对[\s\S]*研究讨论[\s\S]*会后核对/);
    assert.match(handoutText, /检索范围 · 检索日期 2026-11-26（北京时间）。查询 PubMed、ClinicalTrials\.gov、指南发布方及官方入口。筛选 2 条来源记录，纳入 1 条。发表范围和筛选条件见依据档案。/u);
    assert.doesNotMatch(handoutText, /Europe PMC|文献数据库检索日期|按任务卡纳入条件逐篇筛选/u);
    assert.doesNotMatch(handoutText, /风险下降99%|循证调研流程记录/);
    assert.match(strFromU8(handout['word/_rels/document.xml.rels']), /pubmed.ncbi.nlm.nih.gov\/11111111/);
    const pptJob = structuredClone(complete);
    pptJob.researchSop!.release!.formats = ['pptx'];
    const ppt = unzipSync(renderResearchFormats(complete.briefRevisions![0].draft, pptJob, 1, []).pptx);
    assert.match(strFromU8(ppt['ppt/slides/slide1.xml']), /这项试验如何判定结局/);
    assert.match(strFromU8(ppt['ppt/notesSlides/notesSlide1.xml']), /pubmed.ncbi.nlm.nih.gov/);
    const xlsx = unzipSync(await store.artifact(job.workspaceId, job.id, 1, 'xlsx'));
    assert.match(strFromU8(xlsx['xl/worksheets/sheet2.xml']), /仅限已读摘要/);
    assert.match((await store.artifact(job.workspaceId, job.id, 1, 'html')).toString(), /pubmed.ncbi.nlm.nih.gov/);
    const revision = await store.update('workspace', job.id, latest => {
      latest.sopEnabled = true;
      latest.nativeTurn = 3;
      latest.pendingTurnId = 'coverage-update';
      latest.turns?.push({ id: 'coverage-update', text: researchWorkflowActions.revise.prompt, createdAt: latest.updatedAt });
    });
    const corrected = await runResearchSop(store, search, runtime, revision, 'session', signal);
    assert.equal(corrected.researchSop?.release?.version, 2);
    assert.deepEqual(corrected.researchSop?.stages.slice(0, 5), complete.researchSop?.stages.slice(0, 5));
    assert.deepEqual(corrected.researchSop?.sourceSnapshot, complete.researchSop?.sourceSnapshot);
    assert.equal(calls, 6);
    assert.equal((await store.artifact(job.workspaceId, job.id, 1, 'md')).toString(), markdown);
    assert.equal((await runResearchSop(store, search, runtime, corrected, 'session', signal)).researchSop?.release?.version, 2);
    const beforeRefresh = await Promise.all(corrected.briefRevisions!.flatMap(({ version, formats }) => formats!.map(async format =>
      [version, format, await store.artifact(job.workspaceId, job.id, version, format)] as const)));
    const refresh = await store.update(job.workspaceId, job.id, current => {
      current.nativeTurn = 4; current.pendingTurnId = 'refresh-report';
      current.turns?.push({ id: 'refresh-report', text: researchWorkflowActions.acquire.prompt, createdAt: current.updatedAt });
    });
    const attempts: { materials: string; retry: boolean | undefined }[] = [];
    const unchanged = await runResearchSop(store, search, runtime, refresh, 'session', signal, undefined, {
      async acquire(job, _targets, _signal, retry) { attempts.push({ materials: 'fulltext', retry }); return job; },
    }, async (job, _trials, _signal, retry) => { attempts.push({ materials: 'trials', retry }); return job; });
    assert.deepEqual(attempts, [{ materials: 'fulltext', retry: true }, { materials: 'trials', retry: true }]);
    assert.deepEqual(unchanged.researchSop, corrected.researchSop);
    assert.deepEqual(unchanged.sources, corrected.sources);
    assert.deepEqual(unchanged.briefRevisions, corrected.briefRevisions);
    assert.equal(calls, 6);
    for (const [version, format, bytes] of beforeRefresh) assert.deepEqual(await store.artifact(job.workspaceId, job.id, version, format), bytes);

    const forgedField = await store.update('workspace', job.id, latest => {
      const sop = latest.researchSop!;
      sop.stages = sop.stages.slice(0, 6);
      sop.release = undefined;
      const field = sop.coverage![0]!.fields![0]!;
      field.finding = '风险下降 99%。';
    });
    await assert.rejects(store.publishBrief('workspace', job.id, corrected.briefRevisions![1]!.draft, 2, 'assistant', 'session', undefined, undefined, {
      sourceSnapshot: forgedField.researchSop!.sourceSnapshot, nativeTurn: forgedField.nativeTurn, stage: corrected.researchSop!.stages[6]!,
    }), /逐问字段中的表述未通过该字段对应引文的数值核查/);
    assert.equal((await store.get(job.workspaceId, job.id)).briefRevisions?.length, 2);
    assert.equal((await store.artifact(job.workspaceId, job.id, 1, 'md')).toString(), markdown);
    await store.update('workspace', job.id, latest => {
      latest.sopEnabled = true;
      latest.turns?.push({ id: 'followup', text: '给我一段话简短回答，不要文档', createdAt: latest.updatedAt });
    });
    const followup = await store.get('workspace', job.id);
    assert.equal(activeLiteratureIntent(followup).mode, 'quick');
    await assert.rejects(store.publishBrief('workspace', job.id, complete.briefRevisions![0].draft, 1, 'assistant', 'session'), /仅需聊天/);
    assert.ok(complete.briefRevisions?.[0].draft.missing.some(row => row.includes('统计量未与引文对齐')));
    assert.doesNotMatch(markdown, /风险下降20%/);

    const [added] = await store.addSources(job.workspaceId, job.id, [indexed(laterExcluded, '33333333')], 'session');
    const recheck = await store.update(job.workspaceId, job.id, current => {
      current.nativeTurn = 5;
      current.pendingTurnId = 'recheck-new-source';
      current.turns?.push({ id: 'recheck-new-source', text: researchWorkflowActions.acquire.prompt, createdAt: current.updatedAt });
    });
    const rechecked = await runResearchSop(store, search, runtime, recheck, 'session', signal, undefined, {
      async acquire(job) { return job; },
    });
    assert.equal(rechecked.researchSop?.release?.version, 3);
    assert.equal(rechecked.researchSop?.screening?.find(row => row.sourceId === added!.id)?.decision, '排除');
    assert.deepEqual(rechecked.researchSop?.sourceSnapshot?.at(-1), { id: added!.id, sha256: added!.sha256 });
    assert.deepEqual(rechecked.researchSop?.stages.slice(0, 2), corrected.researchSop?.stages.slice(0, 2));
    for (const [version, format, bytes] of beforeRefresh) assert.deepEqual(await store.artifact(job.workspaceId, job.id, version, format), bytes);

    const baseFiles = await Promise.all(['json', 'md', 'docx'].map(async format =>
      [format, await store.artifact(job.workspaceId, job.id, 3, format)] as const));
    const [secondary] = await store.addSources(job.workspaceId, job.id, [indexed(ancillary, '44444444')], 'session');
    assert.ok(matchesLiteratureScope(secondary!, literatureIntent('只纳入随机对照试验。')));
    const revisedScope = await store.update(job.workspaceId, job.id, current => {
      const turns = [
        { id: 'restrict', text: '把刚才那份报告缩到近三年，只纳入随机对照试验主报告。', createdAt: current.updatedAt },
        { id: 'confirm', text: '按这个范围继续。', createdAt: current.updatedAt },
      ];
      for (const turn of turns) {
        current.turns!.push(turn);
        current.pendingTurnId = turn.id;
        advanceLiteratureClarification(current, turn.text, turn.id, literatureIntent);
      }
      current.nativeTurn = 6;
    });
    assert.equal(revisedScope.literatureRouting?.resolved?.intent.primaryTrialReportsOnly, true);
    const scoped = await runResearchSop(store, search, runtime, revisedScope, 'session', signal);
    assert.equal(scoped.researchSop?.release?.version, 4);
    const differences = scoped.researchSop?.scopeComparison;
    assert.equal(differences?.baseVersion, 3);
    assert.equal(differences?.currentVersion, 4);
    assert.equal(differences?.rows.find(row => row.after?.sourceId === 'S1')?.status, '继续纳入');
    const screeningOfAdditionalPaper = differences?.rows.find(row => row.after?.sourceId === secondary!.id);
    assert.equal(screeningOfAdditionalPaper?.before, undefined);
    assert.equal(screeningOfAdditionalPaper?.after?.decision, '排除');
    assert.match(screeningOfAdditionalPaper?.after?.reason ?? '', /二次或延长随访分析/);
    assert.deepEqual(scoped.briefRevisions?.at(-1)?.researchScopeComparison, differences);
    const scopedArchive = JSON.parse((await store.artifact(job.workspaceId, job.id, 4, 'json')).toString());
    assert.deepEqual(scopedArchive.researchSop.scopeComparison, differences);
    assert.doesNotMatch((await store.artifact(job.workspaceId, job.id, 4, 'md')).toString(), /范围复筛差异|二次或延长随访分析/);
    const scopedWord = unzipSync(await store.artifact(job.workspaceId, job.id, 4, 'docx'));
    assert.doesNotMatch(strFromU8(scopedWord['word/document.xml']), /范围复筛差异/);
    for (const [format, bytes] of baseFiles) assert.deepEqual(await store.artifact(job.workspaceId, job.id, 3, format), bytes);

    const prompt = '针对成人慢病干预做完整循证分析，不要生成文件，只在聊天中给我。';
    const chatTask = await store.create({ workspaceId: 'workspace', kind: 'literature', flow: 'conversation',
      title: '聊天内交付', notes: prompt, audience: '医生', duration: 5, sources: [] });
    const chatStart = await store.update(chatTask.workspaceId, chatTask.id, current => {
      Object.assign(current, { native: true, sopEnabled: true, materialScope: 'public', sessionId: 'session-chat', phase: 'running',
        nativeTurn: 1, pendingTurnId: current.turns![0]!.id, model: { provider: 'test', model: 'test' } });
    });
    let result = '';
    const chatComplete = await runResearchSop(store, search, runtime, chatStart, 'session-chat', signal, undefined, undefined, undefined,
      answer => { result = answer.markdown; });
    assert.equal(chatComplete.researchSop?.stages.length, 7);
    assert.equal(chatComplete.researchSop?.card?.deliverable, '对话内循证分析');
    assert.equal(chatComplete.researchSop?.release, undefined);
    assert.equal(chatComplete.briefRevisions?.length, 0);
    assert.deepEqual(await readdir(await store.directory(chatTask.workspaceId, chatTask.id)), ['job.json']);
    assert.match(result, /试验使用了盲法结局判定[\s\S]*https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/11111111\//);
    assert.doesNotMatch(result, /风险下降(?:20%|99%)/);
    const followupFile = await store.update(chatTask.workspaceId, chatTask.id, current => {
      current.nativeTurn = 2;
      current.pendingTurnId = 'save-word';
      current.turns?.push({ id: 'save-word', text: '沿用证据另存为 Word。', createdAt: current.updatedAt });
    });
    const chatExport = await runResearchSop(store, async () => { throw Error('另存不应重新检索'); }, runtime, followupFile, 'session-chat', signal);
    assert.equal(chatExport.researchSop?.release?.version, 1);
    assert.ok((await store.artifact(chatTask.workspaceId, chatTask.id, 1, 'docx')).length);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test('the evidence timeline distinguishes later analyses and follow-up from the parent randomized trial', () => {
  const source = (id: string, name: string) => ({ id, name, text: name, sha256: id,
    url: 'https://pubmed.ncbi.nlm.nih.gov/33338413/', research: { kind: 'paper' as const, year: '2021', publicationDate: '2021 Jan 6', design: 'Randomized Controlled Trial', nctIds: ['NCT03036150'] } });
  const papers = readingPapers([source('S1', 'Dapagliflozin in Patients with Chronic Kidney Disease'),
    source('S2', 'Effects on outcomes by diabetes status: a prespecified analysis from the DAPA-CKD trial'),
    { ...source('S3', 'Long-term Effects in Chronic Kidney Disease'), text: 'This study reports active trial plus post-trial data.' },
    source('S4', 'Management of chronic kidney disease: a practice guideline')], false);
  assert.deepEqual(papers.map(row => [row.source.id, row.kind]), [['S1', '随机试验'], ['S2', '合并或亚组分析'], ['S3', '原试验随访']]);
  assert.ok(papers.every(row => row.date === '2021-01-06'));
});

test('the resectable lung cancer search reserves separate primary and survival publications', () => {
  const question = '梳理可切除非小细胞肺癌新辅助免疫联合化疗的研究演进，比较关键试验与生存终点';
  assert.deepEqual(neoadjuvantNsclcQueries(question).map(row => row.value), ['35403841', '37272513', '37870974', '40454642', '42628840']);
  assert.deepEqual(neoadjuvantNsclcQueries('晚期非小细胞肺癌新辅助免疫联合化疗与生存'), []);
  assert.deepEqual(neoadjuvantNsclcQueries(question + '，只纳入特定试验'), []);
});


test('literature intent isolates China guideline scope and traces original studies from a commentary', () => {
  const china = literatureIntent('只查中国指南，梳理慢性肾病，不纳入国际指南');
  assert.equal(china.mode, 'report');
  assert.equal(china.scope, 'guidelines');
  assert.equal(china.chinaOnly, true);
  assert.equal(literatureIntent('请评估筛查检查的诊断准确性并给完整报告').framework, '诊断');
  assert.equal(literatureIntent('请比较暴露与结局的危险因素').framework, 'PECO');
  assert.equal(literatureIntent('核对 PMID 36331190').mode, 'lookup');
  const source = { id: 'S1', ...paperSource({ title: 'EMPA-KIDNEY: expanding kidney protection', pmid: '11111111',
    abstract: 'This editorial discusses the trial.', pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/11111111/',
    europePmcUrl: '', doiUrl: '', pmcUrl: '', doi: '', year: '2023', journal: 'Journal', design: 'Editorial', pubTypes: [], sources: ['Test'] }, '2026-11-24T00:00:00Z') };
  assert.equal(matchesLiteratureScope(source, china), false);
  assert.deepEqual(citedTrials([source], [])[0], { from: 'S1', query: { field: 'pmid', value: '36331190' } });
  assert.ok(!citedTrials([source], [{ field: 'pmid', value: '36331190' }]).some(row => row.query.field === 'pmid'));
});


test('specialized diagnostic review plans accuracy research and China-only review never uses literature databases', async () => {
  const path = await mkdtemp(join(tmpdir(), 'sop-intent-test-'));
  try {
    const store = new WorkbenchStore(id => ({ id, path, title: id }));
    const card = { audience: '医生', purpose: '评估准确性', depth: '综述', deliverable: '报告', population: '成人',
      intervention: '受评检查', comparison: '参考标准', outcomes: ['敏感度'], period: '用户时窗',
      languages: '中文', include: ['成人'], exclude: ['儿童'], assumptions: [] };
    const runtime: WritingRuntime = { async *stream(input) {
      const value = input.system.includes('拟定任务卡') ? card : { disease: ['kidney disease'], intervention: ['diagnostic test'], china: '慢性肾病中国指南', international: 'kidney guideline' };
      yield { type: 'text-delta', text: JSON.stringify(value) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } };
    const signal = new AbortController().signal;
    const work = async (question: string) => {
      const job = await store.create({ workspaceId: 'ws', kind: 'literature', flow: 'conversation', title: question, notes: question, audience: '医师', duration: 5, sources: [] });
      const current = await store.update('ws', job.id, row => { Object.assign(row, { native: true, materialScope: 'public', sessionId: job.id, phase: 'running', model: { provider: 'test', model: 'test' } }); });
      const queries: string[] = [];
      const regions: string[] = [];
      const report = await runResearchSop(store, researchSearch(store, async query => {
        queries.push(query.value);
        return { sources: [] };
      }), runtime, current, job.id, signal, {
        async search(request) { regions.push(request.query); return { sources: [], truncated: false }; },
      });
      return { report, queries, regions };
    };
    const diagnostic = await work('近三年筛查试验的诊断准确性，输出完整报告');
    assert.equal(diagnostic.report.researchSop?.intent?.framework, '诊断');
    assert.ok(diagnostic.queries.some(query => /specificity/.test(query)));
    assert.equal(diagnostic.report.researchSop?.frameworkDetails?.['参考标准'], '参考标准');
    assert.ok(diagnostic.report.researchSop?.card?.period.includes('以发表日期筛选'));
    const china = await work('只查中国指南，输出完整报告');
    assert.deepEqual(china.queries, []);
    assert.equal(china.regions.length, 1);
    assert.match(china.regions[0], /site:www.nhc.gov.cn/);
    assert.doesNotMatch(china.regions[0], /site:kdigo.org/);
    assert.equal(china.report.researchSop?.stages[1].status, '完成并有缺口');
    assert.ok(china.report.researchSop?.coverage?.every(row => !row.answer));
  } finally { await rm(path, { recursive: true, force: true }); }
});
