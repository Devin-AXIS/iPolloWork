import { attemptStatus, existingResearchSource } from './research-status.ts';
import { hfpefGuidelineSources } from './hfpef-guidelines.ts';
import type { BriefDraft, Job, OutcomeEvidence, Source } from './types.ts';
import { outcomeNames, revisionCount } from './types.ts';
import { hfpefDepthQueries, hfpefFollowUpQueries, hfpefQueries, hfpefSynthesis, hfpefTopic } from './hfpef-synthesis.ts';
import { hfpefDepth, hfpefDepthSources } from './hfpef-depth.ts';
import { hfpefArticle } from './hfpef-article.ts';
import { digest } from './materials.ts';
import { authoredChapterCount, requireResearchModel, writingEvidenceSnapshot, writeResearchArticle } from './research-writing.ts';
import type { WritingRuntime } from './research-writing.ts';
import type { WorkbenchStore } from './store.ts';
import { readLiteratureEntry } from './research-entry.ts';

const hasFourOutcomes = (prompt: string) => outcomeNames.every(name => prompt.includes(name));
const reviewRequest = /系统调研|系统综述|证据综述|研究综述|专题调研|systematic review|evidence review/i;
const originalQuestion = (job: Job) => job.turns?.[0]?.text || job.notes;

export function researchReportRequested(job: Job): boolean {
  const prompt = originalQuestion(job);
  if (readLiteratureEntry(prompt)) return false;
  return job.kind === 'literature' && (hasFourOutcomes(prompt) || reviewRequest.test(prompt));
}

export function automaticResearchTurn(job: Job): boolean {
  const turns = job.turns ?? [];
  const repeated = turns.length <= 1 || (turns.at(-1)?.text.trim() === turns[0]?.text.trim());
  return researchReportRequested(job) && repeated &&
    (!job.briefRevisions?.length || Boolean(job.briefRevisions.at(-1)?.researchSnapshot));
}

const outcomePatterns = [
  /body weight|bodyweight|weight (?:loss|change|reduction)|体重/i,
  /KCCQ|Kansas City Cardiomyopathy Questionnaire|symptom score|症状评分/i,
  /6[\s‐‑–-]*(?:min(?:ute)?s?)[\s‐‑–-]*walk|6MWD|peak oxygen uptake|步行距离/i,
  /cardiovascular death|death from cardiovascular|worsening heart failure|heart.failure hospitalization|心血管死亡|心衰住院/i,
];

function paperType(source: Source): string {
  const tagged = source.text.match(/(?:^|\n)研究类型：([^\n]*)/)?.[1]?.trim();
  if (tagged) return tagged.slice(0, 150);
  if (/\bsystematic review\b|\bmeta.analysis\b|系统综述/i.test(source.name)) return '系统综述或荟萃分析（按题名识别）';
  return '研究类型待核对';
}

/** Select exact result sentences without generating a number or inferring a treatment effect. */
function outcomeExcerpt(source: Source, pattern: RegExp): string | undefined {
  const body = source.text.split(/实际取得摘要，未读取全文[:：]\s*/).at(-1) ?? '';
  const results = body.split(/\bRESULTS?\s*[:：]\s*/i);
  if (results.length < 2) return;
  const resultText = results[1].split(/\b(?:CONCLUSIONS?|DISCUSSION|FUNDING)\s*[:：]/i)[0];
  const sentences = resultText.match(/[^\n]+/g)?.flatMap(line => line.split(/(?<=[.!?。；])\s+(?=[A-Z(])|(?<=[。；])/)) ?? [];
  return sentences.map(sentence => sentence.trim()).find(sentence =>
    sentence.length > 25 && sentence.length <= 650 &&
    pattern.test(sentence) &&
    /\d/.test(sentence) &&
    /between.group|difference|compared with|versus|\bvs\b|hazard ratio|confidence interval|\bCI\b|occurred in|下降|组间|置信区间/i.test(sentence)
  );
}

function matchesRequestedPopulation(source: Source, prompt: string): boolean {
  const hfpef = /HFpEF|heart failure.{0,65}preserved ejection fraction|射血分数保留型心力衰竭/i;
  if (!hfpef.test(prompt)) return true;
  const methods = source.text.match(/\bMETHODS?\s*[:：]([\s\S]*?)(?=\bRESULTS?\s*[:：]|$)/i)?.[1] ?? '';
  const population = source.name + '\n' + methods;
  const eligible = hfpef.test(population) || /heart failure.{0,75}ejection fraction.{0,20}(?:≥|>=|at least)\s*50\s*%/i.test(population);
  const obesity = /obes|肥胖/i;
  return eligible && (!obesity.test(prompt) || /obes|肥胖|body[ -]mass index|\bBMI\b/i.test(population));
}

export function draftResearchReport(job: Job): BriefDraft {
  const fourOutcomes = hasFourOutcomes(originalQuestion(job));
  const papers = job.sources.filter(source => source.research?.kind === 'paper');
  const abstracts = papers.filter(source => source.acquired === 'abstract' || source.acquired === 'fulltext');
  const reviews = papers.filter(source => /systematic review|meta.analysis|系统综述|荟萃分析/i.test(source.name + ' ' + paperType(source)));
  const synthesis = hfpefSynthesis(job);
  const depth = synthesis && hfpefDepth(job, synthesis.outcomes);
  const grouped: OutcomeEvidence[] = depth?.evidence ?? [];
  if (fourOutcomes && !synthesis) {
    const primary = abstracts.filter(source => source.research?.nctIds.length === 1 && matchesRequestedPopulation(source, originalQuestion(job)) &&
      /randomi[sz]ed|随机/i.test(paperType(source) + ' ' + source.text) &&
      !/analysis|pooled|subgroup|substudy|secondary|protocol|design and rationale/i.test(source.name) &&
      !/post[ -]hoc analysis|secondary analysis|pre[ -]?specified analysis/i.test(source.text));
    for (const [index, outcome] of outcomeNames.entries()) {
      const used = new Set<string>();
      for (const source of primary) {
        const trial = source.research!.nctIds[0];
        if (used.has(trial)) continue;
        const quote = outcomeExcerpt(source, outcomePatterns[index]);
        if (!quote) continue;
        used.add(trial);
        grouped.push({ outcome, status: '已取得依据', studyType: paperType(source), population: '详见论文纳入条件，尚未逐项核对', followUp: '见所引摘要；未明示时待核对', finding: '原文结果摘录：' + quote, refs: [{ sourceId: source.id, quote }] });
        if (used.size === 3) break;
      }
    }
  }
  const registrations = job.sources.filter(source => source.research?.kind === 'trial');
  const scope = '本任务已保存 ' + papers.length + ' 条论文记录，其中 ' + abstracts.length + ' 条可读摘要或正文，以及 ' + registrations.length + ' 条试验登记。以下为原文摘录式初稿，登记仅用于试验身份核对。';
  const reviewScope = reviews.length
    ? '已找到 ' + reviews.length + ' 条系统综述或荟萃分析候选。见文献表与标识清单；题录、摘要与可读正文按各来源标注。'
    : '当前来源尚未找到可识别的系统综述或荟萃分析候选。';
  const missing = [
    reviews.length ? '综述缺口：尚未完成综述全文逐篇筛选、纳入研究重叠核对及偏倚评估。' : '综述缺口：当前没有系统综述或荟萃分析候选，无法综合综述结论。',
    '全文缺口：公开索引提供的是题录和可用摘要；未取得授权全文的论文仍需补查全文方法、附表及预设终点。已读取的资料范围以各来源标签为准。',
    '结局与适用性：尚未完成逐试验、逐结局的完整抽取或跨试验综合。未核实的终点、人群、时点和缺失数据应另行核对。',
  ];
  if (synthesis) {
    missing[2] = '结局与适用性：原文未提供的估计值、完整随访、长期与停药效果仍待核对。';
    missing.push(...synthesis.missing);
  }
  if (job.researchAttempts?.some(attempt => ['failed', 'pending', 'capacity', 'partial', 'unknown'].includes(attemptStatus(attempt)))) missing.push('部分查询未完成或来源服务失败；检索记录保留相应状态。');
  return {
    kind: 'literature', title: synthesis ? 'GLP-1 类疗法与肥胖合并 HFpEF' : (job.title.trim().slice(0, 155) || '文献专题') + ' · 证据初稿', summary: synthesis ? '围绕肥胖合并 HFpEF，比较司美格鲁肽与替尔泊肽研究所回答的临床问题，串联主试验、综述与指南，并保留可回查的原文。' : scope,
    sections: synthesis && depth ? hfpefArticle(job, synthesis, depth) : [
      { title: '检索与所获资料', content: scope, refs: [] },
      { title: '系统综述覆盖情况', content: reviewScope, refs: [] },
    ],
    papers: synthesis?.papers.map(row => row.studyType.startsWith('SUMMIT') && grouped.some(outcome => outcome.studyType.startsWith('SUMMIT') && outcome.outcome === '体重' && outcome.status === '已取得依据')
      ? { ...row, limitation: '主论文摘要用于主要终点，正文表2及结果段用于补充两个关键次要终点。完整方案、附表和偏倚评估仍待核对。' } : row) ?? [...new Set([...grouped.flatMap(row => row.refs.map(ref => ref.sourceId)), ...reviews.map(source => source.id), ...papers.map(source => source.id)])].slice(0, 20).flatMap(id => {
      const source = papers.find(row => row.id === id);
      if (!source || !source.name.trim() || !source.text.includes(source.name)) return [];
      const quote = source.name.slice(0, 400).trim();
      const year = source.text.match(/年份：(\d{4})/)?.[1] ?? '待核对';
      return [{ title: quote, year, studyType: paperType(source), finding: '已登记实际取得的论文资料，请按来源编号核对阅读范围。', limitation: source.acquired === 'abstract' ? '仅取得摘要，尚未完成全文核对。' : '请核对来源实际取得范围。', refs: [{ sourceId: source.id, quote }] }];
    }),
    checks: [], faqs: [], missing, reviewNotes: ['根据已取得资料自动节录供医务人员核对。同一 NCT 下的多篇报告可能重叠，需区分原始试验、次要分析与合并分析。'],
    ...(fourOutcomes ? { outcomes: grouped } : {}),
    evidenceReview: { coverage: [{ requirement: '系统综述与原始试验完整核对', status: 'gap', sectionTitles: [synthesis ? '系统综述与关键试验' : '系统综述覆盖情况'], note: missing[0] }], quantities: [], warnings: [] },
  };
}

export async function saveResearchReport(store: WorkbenchStore, job: Job, sessionId: string, signal: AbortSignal) {
  return store.exclusive('research-report:' + job.id, async () => {
    signal.throwIfAborted();
    let current = await store.get(job.workspaceId, job.id);
    if (current.sessionId !== sessionId || current.cancelled || current.activeNative === false) throw Error('只能在当前文献任务中保存报告');
    if (!researchReportRequested(current)) throw Error('当前任务未要求专题证据报告');
    const last = current.briefRevisions?.at(-1);
    // A later search must not supplant a human edit or a deliberately written report.
    if (last && !last.researchSnapshot) return current;
    const guidelineSources = hfpefTopic(current) ? [...hfpefGuidelineSources(current), ...hfpefDepthSources(current)] : [];
    if (guidelineSources.length) {
      await store.addSources(current.workspaceId, current.id, guidelineSources, sessionId, true);
      signal.throwIfAborted();
      current = await store.get(current.workspaceId, current.id);
    }
    const snapshot = digest(JSON.stringify([...(hfpefTopic(current) ? ['hfpef-article-v3'] : []), current.sources.map(s => [s.id, s.sha256]), current.researchAttempts?.map(a => [a.field, a.value, a.status])]));
    if (last?.researchSnapshot === snapshot) return current;
    return store.publishBrief(current.workspaceId, current.id, draftResearchReport(current), revisionCount(current), 'assistant', sessionId, snapshot);
  });
}

export function researchWritingMissing(job: Job) {
  if (!hfpefTopic(job)) return [];
  return [...hfpefQueries(job), ...hfpefFollowUpQueries(job), ...hfpefDepthQueries(job)]
    .filter(query => !existingResearchSource(job, query))
    .map(query => {
      const attempt = job.researchAttempts?.slice().reverse().find(row => row.field === query.field && row.value === query.value);
      return { ...query, status: attempt ? attemptStatus(attempt) : 'not-requested' as const };
    });
}
export function researchWritingReady(job: Job): boolean {
  return hfpefTopic(job) && !researchWritingMissing(job).length;
}

export async function saveWrittenResearch(store: WorkbenchStore, runtime: WritingRuntime, job: Job, sessionId: string, signal: AbortSignal, allowPartial = false) {
  return store.exclusive('research-report:' + job.id, async () => {
    const current = await store.get(job.workspaceId, job.id);
    if (current.sessionId !== sessionId || current.cancelled || current.activeNative === false) throw Error('只能在当前文献任务中撰写正文');
    if (!hfpefTopic(current)) throw Error('当前任务不是该定向研究专题，请使用普通文献发布流程');
    const missing = researchWritingMissing(current);
    if (missing.length && !allowPartial) {
      throw Error('专题尚有定向检索未取得资料：' + missing.slice(0, 5).map(query => query.field.toUpperCase() + ' ' + query.value + '（' + query.status + '）').join('、') + (missing.length > 5 ? ` 等${missing.length}项` : '') + '。请查看检索记录，也可指定allowPartial保存部分报告；已有证据已保存。');
    }
    if (missing.length && allowPartial && !current.sources.some(source => source.research?.kind === 'paper' && ['abstract', 'fulltext'].includes(source.acquired ?? ''))) throw Error('尚无可阅读的论文摘要或全文，不能撰写证据正文');
    const last = current.briefRevisions?.at(-1);
    if (!last?.researchSnapshot) {
      if (last?.draft.writing) return current;
      throw Error('当前成果已由人工或其他出版流程维护，保留原稿');
    }
    // Freeze the evidence library and revision that the author and reviewer saw.
    const snapshot = writingEvidenceSnapshot(current);
    const draft = await writeResearchArticle(runtime, current, draftResearchReport(current), signal);
    if (missing.length) draft.missing.push('定向检索仍有未取得资料：' + missing.map(query => query.field.toUpperCase() + ' ' + query.value + '（' + query.status + '）').join('、') + '；本稿为部分报告。');
    signal.throwIfAborted();
    const before = await store.get(current.workspaceId, current.id);
    if (writingEvidenceSnapshot(before) !== snapshot || before.nativeTurn !== current.nativeTurn || before.pendingTurnId !== current.pendingTurnId) {
      throw Error('证据或会话已改变，已保留原成果，请重新核对后生成');
    }
    const sentences = draft.sections.slice(0, authoredChapterCount).reduce((sum, section) => sum + (section.claimEvidence?.length ?? 0), 0);
    return store.publishBrief(current.workspaceId, current.id, draft, revisionCount(current), 'assistant', sessionId,
      undefined, { ...requireResearchModel(current), sentences, evidenceSnapshot: snapshot, semanticReview: 'model-reviewed' });
  });
}
