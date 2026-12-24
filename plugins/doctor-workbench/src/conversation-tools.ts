import { workspacePaths } from '../../_shared/workspace-path.ts'
import { literatureAcquisition, literaturePassages } from './literature-fulltext.ts';
import { blockText, textBlocks } from './source-evidence.ts';
import { bibliographicEntry, sourceReadingLevel } from './source-access.ts';
import { saveLiteratureComposition } from './literature-composition.ts';
import { activeLiteratureIntent, literatureLookupIdentifier, matchesLiteratureScope, requestedAbstractComparison, sameLiteratureQuestion, selectedResearchReport } from './research-intent.ts';
import { resolvedLiteratureRequest } from './literature-continuation.ts';
import { readLiteratureEntry } from './research-entry.ts';
import { coverageRevisionRequested, fullTextRefreshRequested, literatureRoutingQuestion, runResearchSop, shouldRunSop, type ResearchChatAnswer } from './research-sop.ts';
import { existingResearchSource } from './research-status.ts';
import { WorkbenchStore } from './store.ts';
import { searchPublicSources, importPublicSource, publicArticleDoi } from './public-sources.ts';
import { outcomeNames } from './types.ts';
import type { Job, NativeContext, ToolExecution, TurnToolOffers } from './types.ts';
import { hfpefDepthQueries, hfpefFollowUpQueries, hfpefQueries, hfpefTopic } from './hfpef-synthesis.ts';
import { automaticResearchTurn, researchWritingMissing, researchWritingReady, saveResearchReport, saveWrittenResearch } from './research-report.ts';
import { ResearchModelUnavailable, type WritingRuntime } from './research-writing.ts';
import { lookupResearchCandidates, researchSearch } from './research.ts';
import type { ResearchQuery } from './research.ts';
import { searchOfficial, publicQuery } from './official-search.ts';
import { PublicReadCache } from './public-cache.ts';
import type { PublicDocument } from './public-sources.ts';
import { ncbiSettings } from './ncbi-settings.ts';
import { literatureSearch } from './literature-search.ts';
import type { LiteratureSearch } from './types.ts';
import { trialIdentifier, trialMaterialAcquisition } from './trial-materials.ts';
import { findOpenVersions, unpaywallEmail } from './open-versions.ts';
import { readResearchGapRequest } from './research-gap.ts';
import { runResearchGapPreview } from './research-gap-preview.ts';
// @ts-expect-error The public index tools expose their shared wire schema in JavaScript.
import { literatureServiceTraceSchema } from '../legacy/index.js';

const text = (value: unknown, label: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw Error(`${label}不正确`);
  return value.trim();
};
const ref = { type: 'object', properties: { sourceId: { type: 'string' }, quote: { type: 'string' } }, required: ['sourceId', 'quote'], additionalProperties: false };
const refs = { type: 'array', items: ref };
const texts = { type: 'array', items: { type: 'string' } };
const output = {
  schema: { type: 'object', properties: { saved: { type: 'boolean' }, version: { type: 'integer' }, status: { type: 'string' }, medicalFactsValidated: { type: 'boolean' }, writingModel: { type: 'string' }, writtenSentences: { type: 'integer' }, editorialPurpose: { type: 'string' }, editorialIssue: { type: 'string' }, files: texts, reviewWarnings: texts }, required: ['saved', 'version', 'status', 'medicalFactsValidated', 'files'], additionalProperties: false },
  render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
};
const sourcesOutput = {
  schema: { type: 'object', properties: { sources: { type: 'array', items: { type: 'object', properties: { sourceId: { type: 'string' }, title: { type: 'string' }, url: { type: 'string' }, acquired: { type: 'string' }, readingLevel: { type: 'string' }, text: { type: 'string' }, evidence: { type: 'object' }, document: { type: 'object' } }, required: ['sourceId', 'title', 'url', 'acquired', 'text'], additionalProperties: false } }, message: { type: 'string' }, searchTrace: { type: 'object', properties: {
    criterion: { type: 'string' }, query: { type: 'string' }, limit: { type: 'integer' }, searchedAt: { type: 'string' }, sourceIds: { type: 'array', items: { type: 'string' } },
    services: { type: 'array', items: literatureServiceTraceSchema },
  }, required: ['criterion', 'query', 'limit', 'searchedAt', 'services', 'sourceIds'], additionalProperties: false } }, required: ['sources', 'message'], additionalProperties: false },
  render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
};

function reportOutput(saved: Job): { saved: true; version: number; status: string; medicalFactsValidated: false;
  writingModel?: string; writtenSentences?: number; editorialPurpose?: string; editorialIssue?: string; files: string[]; reviewWarnings: string[] } {
  const revision = saved.briefRevisions?.at(-1);
  if (!revision) throw Error('本次尚未保存文献报告');
  const { version, draft } = revision;
  const review = draft.evidenceReview;
  const editorial = revision.researchEditorial;
  const editorialIssue = (saved.researchSop?.release?.version === version ? saved.researchSop.editorialIssue : undefined) ?? revision.researchEditorialIssue;
  const formats = saved.researchSop?.release?.version === version ? saved.researchSop.release.formats : revision.formats ?? ['md', 'docx', 'json', ...(draft.kind === 'patient' ? [] : ['csv'])];
  return {
    saved: true, version, status: draft.missing.length || review?.coverage.some(c => c.status === 'gap') ? '部分初稿，待补充资料及医务复核' : '待医务人员复核',
    medicalFactsValidated: false, ...(editorial ? { writingModel: editorial.model, writtenSentences: editorial.reviewedSentences, editorialPurpose: editorial.purpose }
      : draft.writing ? { writingModel: draft.writing.model, writtenSentences: draft.writing.sentences }
        : draft.abstractComparison?.model ? { writingModel: draft.abstractComparison.model.model } : {}),
    ...(editorialIssue ? { editorialIssue } : {}), reviewWarnings: review?.warnings ?? [],
    files: formats.map(ext => '.ipollo-medical/jobs/' + saved.id + '/v' + version + '.' + ext),
  };
}

export function registerConversationTools(ctx: NativeContext, store: WorkbenchStore, lifetime: AbortSignal, current?: (sessionId: string, cwd: string) => Promise<{ job: Job } | undefined>,
  turnToolOffers?: (agent: object | undefined) => TurnToolOffers): void {
  // Without a turn decision source every tool is registered directly.
  const conditional = new Map<string, { tool: unknown; offer: keyof TurnToolOffers }>();
  const registerTurnTool = <Args>(offer: keyof TurnToolOffers, unavailable: string, tool: Record<string, unknown> & { name: string; execute(args: Args, exec: ToolExecution): Promise<unknown> }): void => {
    if (!turnToolOffers) { ctx.tools.register(tool); return; }
    const { execute } = tool;
    conditional.set(tool.name, { offer, tool: { ...tool, async execute(args: Args, exec: ToolExecution) {
      // The declared tools of a step predate its turn decision, so a stale declaration is refused here.
      if (!turnToolOffers(exec.agent)[offer]) throw Error(unavailable);
      return execute(args, exec);
    } } });
  };
  const cache = new PublicReadCache<PublicDocument>();
  const acquireFullText = literatureAcquisition(store, () => ncbiSettings(ctx), undefined,
    async (doi, signal) => findOpenVersions(doi, signal, fetch, await unpaywallEmail(ctx)));
  const acquireTrialMaterials = trialMaterialAcquisition(store);
  const searchResearch = researchSearch(store, undefined, () => ncbiSettings(ctx));
  ctx.effect(() => () => cache.clear(), 'medical public document cache');
  async function bound(jobId: string | undefined, exec: ToolExecution, action?: 'gap' | 'sop' | 'read'): Promise<Job> {
    exec.signal.throwIfAborted();
    const workspace = workspacePaths(ctx.workspaceRegistry).find(w => w.path === exec.agent?.session.header.cwd && w.sessionIds.some(id => id === exec.agent?.session.id));
    if (!workspace || !exec.agent) throw Error('请在任务所属的原生工作区中操作');
    const job = jobId ? await store.get(workspace.id, text(jobId, '任务编号', 100)) : (await current?.(exec.agent.id, workspace.path))?.job;
    if (!job) throw Error('当前会话没有医疗任务；请从医生工作台进入，旧版任务需提供正确的jobId');
    if (job.sessionId !== exec.agent.id) throw Error('只有本次任务的原生会话可以操作');
    if (job.native && job.activeNative === false) throw Error('只能操作当前任务，可从侧栏查看历史成果');
    const entry = job.kind === 'literature' ? readLiteratureEntry(job.turns?.at(-1)?.text ?? '') : undefined;
    if (entry && !entry.question) throw Error('请先填写公开医学文献问题');
    if (action !== 'gap' && readResearchGapRequest(job.turns?.at(-1)?.text ?? '')) throw Error('本轮仅处理已选择的文献缺口，请用 medical_research_gap_preview');
    if (job.kind === 'literature') {
      const routingQuestion = literatureRoutingQuestion(job);
      if (routingQuestion) throw Error(routingQuestion);
      const intent = activeLiteratureIntent(job);
      const selected = !fullTextRefreshRequested(job) && !coverageRevisionRequested(job) && selectedResearchReport(job);
      const revisedScope = resolvedLiteratureRequest(job)?.scope;
      if (revisedScope && action !== 'sop') throw Error('请使用 medical_research_sop 按已确认的新范围复筛');
      if (selected && job.researchSop && !revisedScope && !sameLiteratureQuestion(selected.question, job.researchSop.question)) throw Error('请先为新问题建立独立文献任务');
      if (selected && job.researchSop?.release && action !== 'sop' &&
        !(intent.sequence === 'quick-then-report' && action === 'read')) {
        throw Error('请用 medical_research_sop 从已保存的同题证据生成所选版式');
      }
    }
    return job;
  }
  function requireFileDelivery(job: Job): void {
    if (job.kind !== 'literature') return;
    const intent = activeLiteratureIntent(job);
    if (intent.delivery === 'chat' || intent.mode === 'quick' || intent.mode === 'lookup') throw Error('本次仅需聊天回答，不保存报告');
    if (shouldRunSop(job)) throw Error(job.researchSop
      ? '本题有七步调研检查点，请调用 medical_research_sop 继续。' : '本轮完整调研请通过 medical_research_sop 核对并交付报告');
  }
  const present = (rows: Awaited<ReturnType<WorkbenchStore['addSources']>>) => ({ sources: rows.map(s => { const metadata = s.evidence ? (({ blocks: _blocks, ...rest }) => rest)(s.evidence) : undefined; return { sourceId: s.id, title: s.name, url: s.url ?? '', acquired: s.acquired ?? 'metadata', readingLevel: sourceReadingLevel(s), text: s.text, ...(metadata ? { evidence: metadata } : {}), ...(s.literatureDocument ? { document: s.literatureDocument } : {}), ...(s.trialMaterial ? { trialMaterial: s.trialMaterial } : {}) }; }), message: rows.length ? '每条资料的 readingLevel 是实际取得的层级。引用使用 sourceId 和逐字 quote。PDF 页码和段落编号对应本次取得的快照。' : '未取得匹配资料，请调整检索；不能把无结果解释为无风险或无证据。' });
  ctx.tools.register({
    name: 'medical_research_gap_preview', timeoutMs: 300_000,
    description: '仅按当前用户消息明确选择的一个文献调研缺口生成差异预览，使用本任务的公开依据和获准的原件。输入缺口 ID 来自用户消息。结果供用户在侧栏确认，原报告继续保留。',
    parameters: { type: 'object', properties: { targetId: { type: 'string' } }, required: ['targetId'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { status: { type: 'string' }, detail: { type: 'string' }, newSourceIds: texts, baseVersion: { type: 'integer' } },
      required: ['status', 'detail', 'newSourceIds', 'baseVersion'], additionalProperties: false }, render: output.render },
    async execute(args: { targetId: string }, exec: ToolExecution) {
      const job = await bound(undefined, exec, 'gap');
      const selection = readResearchGapRequest(job.turns?.at(-1)?.text ?? '');
      if (!selection || selection.targetId !== args.targetId) throw Error('请在文献工作流中选择本次要核对的缺口');
      const preview = await runResearchGapPreview(store, job, selection, {
        fullText: acquireFullText, trials: acquireTrialMaterials, search: searchResearch, runtime: ctx.get('llm') as WritingRuntime | undefined,
        lookup: (query, signal) => lookupResearchCandidates(query, signal, () => ncbiSettings(ctx)),
      }, AbortSignal.any([exec.signal, lifetime]));
      return { status: preview.status, detail: preview.detail, newSourceIds: preview.newSourceIds, baseVersion: preview.baseVersion };
    },
  });
  ctx.tools.register({
    name: 'medical_research_sop',
    timeoutMs: 1_440_000,
    description: '为当前公开文献专题执行七步循证调研。读取原题和检查点，分层检索、补取关键论文开放正文及试验原始材料、逐篇评价、核查冲突，并按所选用途写作和核对正文。已有同题报告切换用途时复用证据。已有报告时，用户要求按新依据更新可传 updateFromFullText=true。阶段失败可在同一任务继续。',
    parameters: { type: 'object', properties: { updateFromFullText: { type: 'boolean' } }, additionalProperties: false },
    output: { schema: { type: 'object', properties: { report: output.schema, chat: { type: 'object', properties: { markdown: { type: 'string' }, editorialIssue: { type: 'string' } }, required: ['markdown'], additionalProperties: false },
      paused: { type: 'object', properties: { step: { type: 'integer' }, model: { type: 'string' }, reason: { type: 'string' }, sourceCount: { type: 'integer' }, next: { type: 'string' } }, required: ['step', 'model', 'reason', 'sourceCount', 'next'], additionalProperties: false },
      stages: { type: 'array', items: { type: 'object' } }, fullText: { type: 'array', items: { type: 'object' } }, trialMaterials: { type: 'array', items: { type: 'object' } }, guidelines: { type: 'array', items: { type: 'object' } }, updated: { type: 'boolean' } }, required: ['stages'] }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args: { updateFromFullText?: boolean }, exec: ToolExecution) {
      const job = await bound(undefined, exec, 'sop');
      const runtime = ctx.get('llm') as WritingRuntime | undefined;
      const paused = (latest: Job, step: number, model: string, reason: string) => ({ stages: latest.researchSop?.stages ?? [],
        paused: { step, model, reason, sourceCount: latest.sources.length, next: '可切换模型后在同一任务说“继续”。已有资料和检查点已保留。' } });
      const previous = job.researchSop?.pause;
      if (previous && previous.turnId === job.pendingTurnId) return paused(job, previous.step, previous.model.model, previous.reason);
      try {
        let chat: ResearchChatAnswer | undefined;
        const saved = await runResearchSop(store, searchResearch, runtime, job, exec.agent!.id, AbortSignal.any([exec.signal, lifetime]), ctx.web ?? ctx.get('web') as NativeContext['web'],
          { acquire: acquireFullText, refresh: args.updateFromFullText === true || fullTextRefreshRequested(job) }, acquireTrialMaterials, answer => { chat = answer; });
        if (chat) return { chat, stages: saved.researchSop?.stages ?? [] };
        const report = reportOutput(saved);
        const guidelines = (saved.researchSop?.guidelineComparison ?? []).map(({ name, status, location, grade }) => ({
          name, status, ...(typeof location === 'string' ? { location } : {}), ...(typeof grade === 'string' ? { grade } : {}),
        }));
        return { report, stages: saved.researchSop?.stages ?? [], fullText: saved.fullTextAttempts ?? [],
          trialMaterials: saved.trialMaterialAttempts ?? [], guidelines, updated: report.version > (job.briefRevisions?.at(-1)?.version ?? 0) };
      } catch (error) {
        if (exec.signal.aborted || lifetime.aborted) throw error;
        const latest = await store.get(job.workspaceId, job.id);
        const stage = Math.min(7, (latest.researchSop?.stages.length ?? 0) + 1);
        if (error instanceof ResearchModelUnavailable) {
          if (job.pendingTurnId && latest.researchSop) await store.update(job.workspaceId, job.id, current => {
            if (current.researchSop && current.pendingTurnId === job.pendingTurnId && current.nativeTurn === job.nativeTurn &&
              current.sessionId === job.sessionId && !current.cancelled && current.activeNative !== false) {
              current.researchSop.pause = { step: stage, turnId: job.pendingTurnId!, model: error.selection, reason: error.message };
            }
          });
          return paused(latest, stage, error.selection.model, error.message);
        }
        throw Error(`第 ${stage} 步暂停，已保留此前检查点。可在同一任务说继续。原因：` + (error instanceof Error ? error.message : '处理未完成'));
      }
    },
  });
  ctx.tools.register({
    name: 'medical_trial_materials', timeoutMs: 150_000,
    description: '补取当前公开文献任务已入库 NCT 的已发布结果、研究方案和统计分析计划。返回取得情况和来源编号，方案与分析计划用于核对预定方法。可用 medical_sources_read 按章节、原页码或段落回查。',
    parameters: { type: 'object', properties: { nctIds: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string' } }, retry: { type: 'boolean' } }, required: ['nctIds'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { attempts: { type: 'array', items: { type: 'object' } } }, required: ['attempts'] },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args: { nctIds: string[]; retry?: boolean }, exec: ToolExecution) {
      if (!Array.isArray(args.nctIds) || !args.nctIds.length || args.nctIds.some(id => typeof id !== 'string' || !trialIdentifier.test(id))) throw Error('请填写有效的 NCT 编号');
      const job = await bound(undefined, exec);
      const scope = activeLiteratureIntent(job).scope;
      if (scope === 'guidelines' || scope === 'reviews') throw Error('本题限定的证据范围不含试验原始材料');
      const saved = await acquireTrialMaterials(job, args.nctIds, AbortSignal.any([exec.signal, lifetime]), args.retry === true);
      return { attempts: saved.trialMaterialAttempts?.filter(item => args.nctIds.includes(item.nctId)) ?? [] };
    },
  });
  ctx.tools.register({
    name: 'medical_literature_fulltext',
    timeoutMs: 210_000,
    description: '根据当前公开文献任务已核对的题录或摘要编号补取正文和附录。返回真实取得状态与新来源编号。按需用 medical_sources_read 定位原文。无新依据时复用取得记录，用户明确要求重试时传 retry=true。',
    parameters: { type: 'object', properties: { sourceIds: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string' } }, retry: { type: 'boolean' } }, required: ['sourceIds'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { attempts: { type: 'array', items: { type: 'object' } }, documents: { type: 'array', items: { type: 'object' } } }, required: ['attempts', 'documents'], additionalProperties: false },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args: { sourceIds: string[]; retry?: boolean }, exec: ToolExecution) {
      if (!Array.isArray(args.sourceIds) || !args.sourceIds.length) throw Error('请提供当前任务的论文题录或摘要编号');
      const job = await bound(undefined, exec);
      if (requestedAbstractComparison(job)) throw Error('本题限于题录与摘要，请调用 medical_literature_compose');
      const saved = await acquireFullText(job, args.sourceIds, AbortSignal.any([exec.signal, lifetime]), args.retry === true);
      return {
        attempts: (saved.fullTextAttempts ?? []).filter(item => args.sourceIds.includes(item.paperSourceId)),
        documents: saved.sources.flatMap(s => s.literatureDocument && args.sourceIds.includes(s.literatureDocument.paperSourceId)
          ? [{ sourceId: s.id, url: s.url, ...s.literatureDocument }] : []),
      };
    },
  });
  ctx.tools.register({
    name: 'medical_research_search',
    timeoutMs: 180_000,
    description: '当前文献任务的统一入口，自动入库并复用同式结果。literature=PubMed和Europe PMC通用检索，发表日期用from/to（YYYY-MM-DD），pmid/doi=文章精确标识，trial=ClinicalTrials.gov主题，nct=试验精确登记。可在同一批提交1至5项，优先分开检索综述和关键试验，通常每轮最多10项，专题自动核对可另查预设公开编号。返回S编号，调用medical_sources_read读取摘要或登记原文。停止或无进展时用已有依据保存报告。登记不能作为疗效结论。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' }, queries: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object', properties: { field: { type: 'string', enum: ['literature', 'pmid', 'doi', 'trial', 'nct'] }, value: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } }, required: ['field', 'value'], additionalProperties: false } } }, required: ['queries'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { results: { type: 'array', items: { type: 'object' } }, sources: { type: 'array', items: { type: 'object' } }, message: { type: 'string' }, report: output.schema, writingRequired: { type: 'boolean' }, partialWritingAllowed: { type: 'boolean' }, reportError: { type: 'string' } }, required: ['results', 'sources', 'message'], additionalProperties: false }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args: { jobId?: string; queries: ResearchQuery[] }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      const signal = AbortSignal.any([exec.signal, lifetime]);
      if (requestedAbstractComparison(job)) throw Error('本题的指定编号由 medical_literature_compose 直接检索和核对');
      const intent = activeLiteratureIntent(job);
      const prompt = job.turns?.at(-1)?.text ?? '';
      const entry = readLiteratureEntry(prompt);
      const identifier = intent.mode === 'lookup' || intent.mode === 'reading' ? literatureLookupIdentifier(entry?.question ?? prompt) : undefined;
      if (intent.mode === 'lookup' && !identifier) throw Error('请提供一个明确的 PMID、DOI 或 NCT 编号');
      const briefAnswer = intent.mode === 'quick' || intent.mode === 'lookup' || intent.sequence === 'quick-then-report';
      if (!briefAnswer && shouldRunSop(job)) throw Error('本轮完整调研请用 medical_research_sop 执行分层检索');
      const autoSave = !briefAnswer && intent.delivery !== 'chat' && automaticResearchTurn(job);
      const checkpoint = async () => {
        try {
          return { report: reportOutput(await saveResearchReport(store, job, exec.agent!.id, signal)) };
        } catch (error) {
          signal.throwIfAborted();
          return { reportError: error instanceof Error ? error.message : '报告保存未完成' };
        }
      };
      const firstBatch = autoSave && !job.researchAttempts?.length;
      const turnId = job.nativeTurn === undefined ? job.pendingTurnId ?? 'initial' : 'native:' + job.nativeTurn;
      const notTried = (query: ResearchQuery) => !existingResearchSource(job, query) &&
        !job.researchAttempts?.some(attempt => attempt.field === query.field && attempt.value === query.value && attempt.turnId === turnId);
      const baseline = hfpefQueries(job).filter(notTried);
      const followUp = hfpefFollowUpQueries(job).filter(notTried);
      const depth = hfpefDepthQueries(job).filter(notTried);
      const priority = !autoSave ? [] : (baseline.length ? baseline : followUp.length ? followUp : depth).slice(0, firstBatch ? 5 : 3);
      let queries = identifier ? [identifier] : briefAnswer ? args.queries.slice(0, 1) : priority.length ? priority : args.queries;
      if (intent.scope === 'guidelines' && briefAnswer) throw Error(intent.chinaOnly ? '中国指南请使用中国官方资料搜索' : '本题只查指南或共识，请使用官方资料搜索');
      if (intent.chinaOnly) throw Error('本题只查中国指南，请使用中国官方资料搜索或导入');
      if (briefAnswer && (intent.scope === 'trials' || intent.scope === 'reviews')) {
        if (queries.some(query => ['trial', 'nct'].includes(query.field))) throw Error('本题要求已发表研究，请根据题名、编号或主题检索论文');
        const design = intent.scope === 'trials' ? 'randomized controlled trial OR placebo' : 'systematic review OR meta-analysis';
        queries = queries.map(query => query.field === 'literature' ? { ...query, value: '(' + query.value + ') AND (' + design + ')' } : query);
      }
      const result = await searchResearch(job, exec.agent!.id, queries, signal, autoSave && !job.briefRevisions?.length ? checkpoint : undefined, briefAnswer ? { totalLimit: 1, broadLimit: 3 } : undefined);
      if (!autoSave) {
        if (intent.scope === 'all') return result;
        const latest = await store.get(job.workspaceId, job.id);
        const inScope = new Set(latest.sources.filter(source => matchesLiteratureScope(source, intent)).map(source => source.id));
        const results = result.results.map(row => ({ ...row, sourceIds: row.sourceIds.filter(id => inScope.has(id)) }));
        const sources = result.sources.filter(source => inScope.has(source.sourceId));
        return { ...result, results, sources, message: sources.length ? result.message : '本次没有取得符合限定证据类型的来源。' };
      }
      const saved = await checkpoint();
      const latest = await store.get(job.workspaceId, job.id);
      const missing = researchWritingMissing(latest);
      const remaining = missing.filter(query => !latest.researchAttempts?.some(attempt => attempt.field === query.field && attempt.value === query.value && attempt.turnId === turnId));
      const writingRequired = Boolean(saved.report && !saved.report.writingModel && researchWritingReady(latest));
      const cannotContinue = result.results.some(row => row.status === 'capacity' || row.status === 'stopped');
      const partialWritingAllowed = Boolean(saved.report && !saved.report.writingModel && missing.length && (!remaining.length || cannotContinue) && latest.sources.some(source => source.research?.kind === 'paper' && ['abstract','fulltext'].includes(source.acquired ?? '')));
      const message = writingRequired ? '证据底稿已保存。现在调用 medical_research_write({}) 撰写并逐句核验正文。' : partialWritingAllowed ? '本轮定向查询结束，仍有资料未取得。可调用 medical_research_write({allowPartial:true}) 形成部分报告，并在缺口中明确列出未取得项目。' : missing.length ? `已保存本批成果；还有${missing.length}项定向资料未取得，其中${remaining.length}项本轮尚未查询。请查看各项状态并继续，或保留部分初稿。` : result.message;
      return { ...result, ...saved, message, ...(writingRequired ? { writingRequired: true } : {}), ...(partialWritingAllowed ? { partialWritingAllowed: true } : {}) };
    },
  });
  registerTurnTool('legacyResearchReport', '本轮按分步调研流程保存报告，无需调用 medical_research_report', {
    name: 'medical_research_report',
    description: '直接从当前专题文献任务已入库的资料保存或读取报告版本及四种文件，无需提交正文。检索已返回report时无需重复调用。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' } }, additionalProperties: false },
    output,
    async execute(args: { jobId?: string }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      requireFileDelivery(job);
      return reportOutput(await saveResearchReport(store, job, exec.agent!.id, AbortSignal.any([exec.signal, lifetime])));
    },
  });
  registerTurnTool('hfpefWriting', '本轮不提供 medical_research_write；请按当前任务说明继续', {
    name: 'medical_research_write',
    timeoutMs: 360_000,
    description: '仅供已经进入定向检索的肥胖合并 HFpEF 与 GLP-1 专题。完成同题专题定向检索后，使用 GPT-6.1 Sol 按已保存证据撰写正文，并逐句校验数值、引文和医学表述。无需提交正文；失败保留旧版本。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' }, allowPartial: { type: 'boolean' } }, additionalProperties: false },
    output,
    async execute(args: { jobId?: string; allowPartial?: boolean }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      requireFileDelivery(job);
      const runtime = ctx.get('llm') as WritingRuntime | undefined;
      if (!runtime?.stream) throw Error('原生 GPT 撰写服务不可用，已保留证据初稿');
      if (!hfpefTopic(job)) throw Error('该入口只写肥胖合并 HFpEF 与 GLP-1 定向专题；普通文献或读书会请调用 medical_literature_compose');
      return reportOutput(await saveWrittenResearch(store, runtime, job, exec.agent!.id, AbortSignal.any([exec.signal, lifetime]), args.allowPartial === true));
    },
  });
  ctx.tools.register({
    name: 'medical_literature_compose',
    timeoutMs: 300_000,
    description: '撰写文献研读稿和单独的依据档案。仅按指定 PMID 或 DOI 对照摘要时，工具自动按编号取证、逐项核对并生成横向表。其他文稿复用当前任务已保存的公开摘要或正文。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' } }, additionalProperties: false },
    output,
    async execute(args: { jobId?: string }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      requireFileDelivery(job);
      const runtime = ctx.get('llm') as WritingRuntime | undefined;
      if (!runtime?.stream) throw Error('原生撰写服务不可用，已保留原证据');
      return reportOutput(await saveLiteratureComposition(store, runtime, job, exec.agent!.id, AbortSignal.any([exec.signal, lifetime]), searchResearch));
    },
  });
  ctx.tools.register({
    name: 'medical_official_search',
    description: '通过原生网页搜索查找中国或国际官方医学资料。只传通用主题词；默认中国。结果只是候选，不加入证据，须再用medical_source_import读取正文。不要传患者或院内材料。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' }, query: { type: 'string' }, region: { type: 'string', enum: ['china', 'international'] }, limit: { type: 'integer', minimum: 1, maximum: 5 } }, required: ['query', 'region', 'limit'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { candidates: { type: 'array', items: { type: 'object' } }, searchedAt: { type: 'string' }, message: { type: 'string' } }, required: ['candidates', 'searchedAt', 'message'], additionalProperties: false }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args: { jobId?: string; query: string; region: 'china' | 'international'; limit: number }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      if (job.cancelled || !['starting', 'running', 'input-required', 'draft'].includes(job.phase)) throw Error('任务已停止，不能继续检索');
      const intent = job.kind === 'literature' ? activeLiteratureIntent(job) : undefined;
      if (intent?.chinaOnly && args.region !== 'china') throw Error('本题只查中国指南');
      if (intent?.scope === 'reviews' || intent?.scope === 'trials') throw Error('本题证据范围不包含指南');
      if (!['china', 'international'].includes(args.region) || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 5) throw Error('请选择有效的地区和1至5条结果');
      return searchOfficial(ctx.web ?? ctx.get('web') as NativeContext['web'], args.query, args.region, args.limit, job.model?.provider, AbortSignal.any([exec.signal, lifetime]));
    },
  });
  ctx.tools.register({
    name: 'medical_sources_read',
    description: '从当前医疗任务读取已经取得的原文。可用 heading 筛章节、blockIds 复核具体段落、表格行或页。结构化全文默认返回阅读窗，可分页读取。原生医生会话自动绑定当前任务。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' }, sourceIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
      heading: { type: 'string', maxLength: 100 }, blockIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 15 },
      page: { type: 'integer', minimum: 1 }, offset: { type: 'integer', minimum: 0, maximum: 1000 } }, required: ['sourceIds'], additionalProperties: false }, output: sourcesOutput,
    async execute(args: { jobId?: string; sourceIds: string[]; heading?: string; blockIds?: string[]; page?: number; offset?: number }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec, 'read');
      if (!Array.isArray(args.sourceIds) || !args.sourceIds.length || args.sourceIds.length > 3 || args.sourceIds.some(id => typeof id !== 'string' || !job.sources.some(s => s.id === id))) throw Error('请选择当前任务中1至3个实际存在的sourceIds');
      const picked = job.sources.filter(s => args.sourceIds.includes(s.id));
      if (picked.some(source => bibliographicEntry(source.url))) throw Error('选中的检索入口仅供定位，请核对单篇来源。');
      if (job.kind === 'literature') {
        const intent = activeLiteratureIntent(job);
        if ((intent.mode === 'quick' || intent.sequence === 'quick-then-report') && picked.some(source => !matchesLiteratureScope(source, intent))) {
          throw Error('所选来源超出本次简答限定的证据范围');
        }
      }
      const filtered = args.heading !== undefined || args.blockIds !== undefined || args.page !== undefined || args.offset !== undefined;
      if (filtered && picked.length !== 1) throw Error('精确定位请只选择一份已定位的来源');
      if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0 || args.offset > 1000)) throw Error('文献阅读起点不正确');
      if (args.page !== undefined && (!Number.isInteger(args.page) || args.page < 1)) throw Error('请选择原 PDF 的有效页码');
      if (args.blockIds && (!Array.isArray(args.blockIds) || !args.blockIds.length || args.blockIds.length > 15 ||
        args.blockIds.some(id => !/^b[1-9]\d*$/.test(id)))) throw Error('请选择1至15个实际段落编号');
      const heading = args.heading === undefined ? undefined : text(args.heading, '章节', 100).toLowerCase();
      let next: number | undefined;
      const result = present(picked.map(source => {
        const blocks = source.evidence?.blocks ?? textBlocks(source.text);
        if (!filtered) return source.literatureDocument || source.trialMaterial ? { ...source, text: blockText(literaturePassages(source, 12_000)) } : source;
        const matching = blocks.filter(block => (!heading || (block.heading ?? '').toLowerCase().includes(heading) || (block.table ?? '').toLowerCase().includes(heading)) &&
          (!args.blockIds || args.blockIds.includes(block.id)) && (args.page === undefined || block.page === args.page));
        const offset = args.offset ?? 0;
        const page = matching.slice(offset, offset + 15);
        if (offset + page.length < matching.length && page.length) next = offset + page.length;
        return { ...source, text: blockText(page) };
      }));
      if (filtered || picked.some(s => s.literatureDocument || s.trialMaterial)) result.message = args.page !== undefined && !result.sources[0]?.text
        ? '本次快照未保存该 PDF 页的选段。可打开原件核阅。'
        : '本次返回已取得的原文选段，可按章节、段落 ID 或原 PDF 页码查阅。' +
        (next === undefined ? '' : '下一页 offset=' + next + '。');
      return result;
    },
  });
  ctx.tools.register({
    name: 'medical_workbench_search',
    description: '为当前医疗任务检索公开医学文献摘要或美国药品说明书。原生医生会话省略jobId自动绑定当前任务。只传通用主题词，不传患者或院内资料；结果保存为S来源。患教优先官方教育资料，不默认多篇论文。药品用英文通用名，不是中国本地审方规则。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' }, source: { type: 'string', enum: ['literature', 'drug-labels'] }, query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 5 } }, required: ['source', 'query', 'limit'], additionalProperties: false },
    output: sourcesOutput,
    async execute(args: { jobId?: string; source: 'literature' | 'drug-labels'; query: string; limit: number }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      if (job.cancelled || !['starting', 'running', 'input-required', 'draft'].includes(job.phase)) throw Error('任务已停止，不能继续检索');
      if (!['literature', 'drug-labels'].includes(args.source) || !Number.isInteger(args.limit)) throw Error('检索参数不正确');
      if (job.kind === 'literature' && job.native) throw Error('文献任务请用 medical_research_search，让论文和试验登记统一入库并限制重复检索。');
      const query = publicQuery(text(args.query, '公开检索词', 180));
      const signal = AbortSignal.any([exec.signal, lifetime]);
      if (args.source === 'literature') {
        let result: Awaited<ReturnType<typeof literatureSearch>>;
        try { result = await literatureSearch(query, Math.min(5, Math.max(1, args.limit)), signal, await ncbiSettings(ctx)); }
        catch (error) {
          signal.throwIfAborted();
          const trace = (error as { searchTrace?: Omit<LiteratureSearch, 'sourceIds'> })?.searchTrace;
          if (!trace) throw error;
          await store.addSources(job.workspaceId, job.id, [], exec.agent!.id, false, trace);
          throw Error('PubMed 与 Europe PMC 均未能完成检索，已保存失败记录；请检查网络和服务状态后再试。');
        }
        signal.throwIfAborted();
        const saved = await store.addSources(job.workspaceId, job.id, result.rows, exec.agent!.id, false, result.trace);
        return { ...present(saved), message: (saved.length ? '已保存实际取得的文献题录或摘要，未读取全文。' : '本次未取得可展示记录，请核对各来源状态与命中数；不能解释为无证据。') + (result.warnings.length ? ` 检索提示：${result.warnings.join(' ')}` : ''), searchTrace: { ...result.trace, sourceIds: saved.map(s => s.id) } };
      }
      const rows = await searchPublicSources(args.source, query, args.limit, signal);
      exec.signal.throwIfAborted();
      return present(await store.addSources(job.workspaceId, job.id, rows, exec.agent!.id));
    },
  });
  ctx.tools.register({
    name: 'medical_source_import',
    description: '按需读取官方医学网页、指南 PDF 或 PMC 公开正文并留存本任务证据。DOI 和 NEJM 论文链接通过 PMC 查同篇公开版本。focus 是通用定位词，refresh=true 重新联网。',
    parameters: { type: 'object', properties: { jobId: { type: 'string' }, url: { type: 'string' }, focus: { type: 'string' }, refresh: { type: 'boolean' } }, required: ['url'], additionalProperties: false }, output: sourcesOutput,
    async execute(args: { jobId?: string; url: string; focus?: string; refresh?: boolean }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      if (job.cancelled || !['starting', 'running', 'input-required', 'draft'].includes(job.phase)) throw Error('任务已停止，不能继续读取依据');
      const focus = args.focus ? publicQuery(args.focus) : undefined;
      if (args.refresh !== undefined && typeof args.refresh !== 'boolean') throw Error('刷新参数不正确');
      const url = text(args.url, '官方资料网址', 1800);
      if (bibliographicEntry(url)) throw Error('这是检索入口或结果列表，仅供定位。请选择单篇文献的 PMID、DOI 或文章链接。');
      const doi = publicArticleDoi(url);
      const recent = !args.refresh ? job.sources.find(s => (s.url === url || (doi && s.acquired === 'fulltext' && s.research?.doi === doi)) && s.evidence?.focus === focus && s.retrievedAt && Date.now() - Date.parse(s.lastCheckedAt ?? s.retrievedAt) < 15 * 60_000) : undefined;
      if (recent) return { ...present([recent]), message: '已复用本任务15分钟内实际取得的来源，未重复联网；取得时间：' + recent.retrievedAt };
      const row = await importPublicSource(url, AbortSignal.any([exec.signal, lifetime]), undefined, { focus, refresh: args.refresh, cache, ncbiEmail: doi ? (await ncbiSettings(ctx)).email : undefined });
      exec.signal.throwIfAborted();
      if (job.kind === 'literature' && activeLiteratureIntent(job).chinaOnly && row.evidence?.region !== '中国') throw Error('本题只查中国原发布机构');
      return present(await store.addSources(job.workspaceId, job.id, [row], exec.agent!.id));
    },
  });
  registerTurnTool('longPublish', '本轮成果由当前任务流程保存，无需调用 medical_workbench_publish', {
    name: 'medical_workbench_publish',
    description: '保存医疗成果或有证据缺口的部分报告，原生医生会话省略jobId。patient只填sections/faqs/missing/reviewNotes，papers=[]且checks=[]；文章、说明和沟通话术可faqs=[]；患者提问清单放sections。literature填写papers并用claimEvidence逐句绑定来源；明确比较体重、症状、运动能力、心血管结局时填outcomes，资料不足的行留空引用。clinical/medication用checks；无关数组必须为空。quote逐字引用；按错误字段修正最多两次。实际生成Word/文稿/适用CSV和依据档案。教学用medical_case_publish。',
    parameters: {
      type: 'object', properties: {
        jobId: { type: 'string' }, baseVersion: { type: 'integer', minimum: 0 },
        draft: { type: 'object', properties: {
          kind: { type: 'string', enum: ['literature', 'clinical', 'medication', 'patient'] }, title: { type: 'string' }, summary: { type: 'string' },
          sections: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string' }, refs, claimEvidence: { type: 'array', description: '文献任务逐句对应：claim须为本节content中的完整原句，refs只填能核对该句的来源和原文；其他任务可省略。', items: { type: 'object', properties: { claim: { type: 'string' }, refs }, required: ['claim', 'refs'], additionalProperties: false } } }, required: ['title', 'content', 'refs'], additionalProperties: false } },
          papers: { type: 'array', description: '仅literature填写，其余任务必须[]', items: { type: 'object', properties: { title: { type: 'string' }, year: { type: 'string' }, studyType: { type: 'string' }, finding: { type: 'string' }, limitation: { type: 'string' }, refs }, required: ['title', 'year', 'studyType', 'finding', 'limitation', 'refs'], additionalProperties: false } },
          checks: { type: 'array', description: '仅clinical或medication填写，其余任务必须[]；患者待确认事项放missing', items: { type: 'object', properties: { item: { type: 'string' }, detail: { type: 'string' }, status: { type: 'string', enum: ['核查线索', '待核对', '资料不足'] }, refs }, required: ['item', 'detail', 'status', 'refs'], additionalProperties: false } },
          faqs: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, answer: { type: 'string' }, refs }, required: ['question', 'answer', 'refs'], additionalProperties: false } },
          missing: texts, reviewNotes: texts,
          outcomes: { type: 'array', items: { type: 'object', properties: { outcome: { type: 'string', enum: [...outcomeNames] }, status: { type: 'string', enum: ['已取得依据', '资料不足'] }, studyType: { type: 'string' }, population: { type: 'string' }, followUp: { type: 'string' }, finding: { type: 'string' }, refs }, required: ['outcome', 'status', 'studyType', 'population', 'followUp', 'finding', 'refs'], additionalProperties: false } },
          evidenceReview: { type: 'object', properties: {
            coverage: { type: 'array', items: { type: 'object', properties: { requirement: { type: 'string' }, sectionTitles: texts, status: { type: 'string', enum: ['covered', 'gap'] }, note: { type: 'string' } }, required: ['requirement', 'sectionTitles', 'status', 'note'], additionalProperties: false } },
            quantities: { type: 'array', items: { type: 'object', properties: { claim: { type: 'string' }, valueText: { type: 'string' }, conditions: { type: 'string' }, exceptions: { type: 'string' }, refs }, required: ['claim', 'valueText', 'conditions', 'exceptions', 'refs'], additionalProperties: false } },
          }, required: ['coverage', 'quantities'], additionalProperties: false },
        }, required: ['kind', 'title', 'summary', 'sections', 'papers', 'checks', 'faqs', 'missing', 'reviewNotes', 'evidenceReview'], additionalProperties: false },
      }, required: ['baseVersion', 'draft'], additionalProperties: false,
    }, output,
    async execute(args: { jobId?: string; baseVersion: number; draft: unknown }, exec: ToolExecution) {
      const job = await bound(args.jobId, exec);
      requireFileDelivery(job);
      if (automaticResearchTurn(job)) {
        return reportOutput(await saveResearchReport(store, job, exec.agent!.id, AbortSignal.any([exec.signal, lifetime])));
      }
      if (!Number.isSafeInteger(args.baseVersion) || args.baseVersion < 0) throw Error('版本不正确');
      const saved = await store.publishBrief(job.workspaceId, job.id, args.draft, args.baseVersion, 'assistant', exec.agent!.id);
      return reportOutput(saved);
    },
  });
  if (turnToolOffers) ctx.tools.include({
    get: (name, scope) => {
      const entry = conditional.get(name);
      return entry && (scope === undefined || turnToolOffers(scope)[entry.offer]) ? entry.tool : undefined;
    },
    getAll: scope => [...conditional.values()].filter(entry => scope === undefined || turnToolOffers(scope)[entry.offer]).map(entry => entry.tool),
  });
}
