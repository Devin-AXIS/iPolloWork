import { hfpefDepthQueries } from './hfpef-synthesis.ts';
import { attemptLabel, attemptStatus, existingResearchSource } from './research-status.ts';
import { digest } from './materials.ts';
import { publicQuery } from './official-search.ts';
import type { WorkbenchStore } from './store.ts';
import type { Job, Source, LiteratureSearch } from './types.ts';
import type { NcbiSettings } from './ncbi-settings.ts';
// @ts-expect-error Existing JavaScript connector.
import { searchLiterature } from '../legacy/lib/literature.js';
// @ts-expect-error Existing JavaScript connector.
import { lookupNct, searchTrials } from '../legacy/lib/trials.js';

export type ResearchField = 'literature' | 'pmid' | 'doi' | 'trial' | 'nct';
export interface ResearchQuery {
  field: ResearchField;
  value: string;
  from?: string;
  to?: string;
}
export interface ResearchAttempt extends ResearchQuery {
  turnId: string;
  at: string;
  status: 'pending' | 'found' | 'duplicate' | 'no-new' | 'empty' | 'failed' | 'capacity' | 'partial';
  sourceIds: string[];
  total?: number;
  note?: string;
  searchTrace?: Omit<LiteratureSearch, 'sourceIds'>;
}
type RawSource = Omit<Source, 'id'>;
type Lookup = (query: ResearchQuery, signal: AbortSignal) => Promise<{ sources: RawSource[]; total?: number; note?: string; trace?: Omit<LiteratureSearch, 'sourceIds'> }>;

const fields: ResearchField[] = ['literature', 'pmid', 'doi', 'trial', 'nct'];
const broad = (field: ResearchField) => field === 'literature' || field === 'trial';
const key = (query: ResearchQuery) => query.field + ':' + query.value.toLowerCase() + (query.from ? ':' + query.from + ':' + query.to : '');
const turnKey = (job: Job) => job.nativeTurn === undefined ? job.pendingTurnId ?? 'initial' : 'native:' + job.nativeTurn;
const stopMessage = '已达到检索止损条件。请用已有来源保存报告，把缺少依据的结局或研究明确列为缺口。';

function dateValue(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const date = value.replace(/\//g, '-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw Error('发表日期须为真实的 YYYY-MM-DD 日期');
  return date;
}

function normalize(query: ResearchQuery): ResearchQuery {
  if (!query || !fields.includes(query.field) || typeof query.value !== 'string') throw Error('请提供有效的医学查询类型和查询值');
  let value = query.value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  let from = dateValue(query.from), to = dateValue(query.to);
  if (query.field === 'literature') {
    const inline = /\s+AND\s*\(\s*"?(\d{4}[-/]\d{2}[-/]\d{2})"?\s*\[(?:Date\s*-\s*Publication|dp|pdat)\]\s*:\s*"?(\d{4}[-/]\d{2}[-/]\d{2})"?\s*\[(?:Date\s*-\s*Publication|dp|pdat)\]\s*\)\s*$/i.exec(value);
    if (inline) {
      const left = dateValue(inline[1]), right = dateValue(inline[2]);
      if (from && from !== left || to && to !== right) throw Error('发表日期字段与检索式日期冲突');
      from = left; to = right;
      value = value.slice(0, inline.index).trim();
    }
  }
  if ((from || to) && (query.field !== 'literature' || !from || !to || from > to)) throw Error('发表日期仅用于论文主题检索，且需同时提供起止日期');
  if (broad(query.field)) value = publicQuery(value);
  if (query.field === 'nct' && !/^NCT\d{8}$/i.test(value)) throw Error('请填写有效的 NCT 编号');
  if (query.field === 'pmid' && !/^\d{1,9}$/.test(value)) throw Error('请填写有效的 PMID');
  if (query.field === 'doi') {
    value = value.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').toLowerCase();
    if (!/^10\.\d{4,9}\/[\w().;:\/-]{1,150}$/.test(value)) throw Error('请填写有效的 DOI');
  }
  return { field: query.field, value: query.field === 'nct' ? value.toUpperCase() : value, ...(from && to ? { from, to } : {}) };
}

export interface IndexedPaper {
  title: string; abstract: string; pubmedUrl: string; europePmcUrl: string; doiUrl: string; pmcUrl: string; pmid: string; doi: string;
  year: string; journal: string; design: string; pubTypes: string[]; sources: string[]; authors?: string[]; authorCount?: number; publicationDate?: string;
  onlinePublicationDate?: string; issuePublicationDate?: string;
  abstractUrl?: string; abstractSource?: string;
}
interface RegisteredTrial {
  briefTitle: string; officialTitle: string; nctId: string; url: string; conditions: string[]; interventions: { name: string }[];
  studyType: string; enrollment: string; overallStatus: string; lastUpdatePostDate: string; resultsStatus: string;
}

export function paperSource(row: IndexedPaper, retrievedAt: string): RawSource {
  const nctIds = [...new Set((row.title + ' ' + row.abstract).match(/\bNCT\d{8}\b/gi)?.map(id => id.toUpperCase()) ?? [])];
  const authors = Array.isArray(row.authors) ? row.authors.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).map(value => value.trim()) : [];
  const authorCount = Number.isSafeInteger(row.authorCount) && row.authorCount! >= authors.length ? row.authorCount : undefined;
  const authorLine = `作者：${authors.length ? authors.join(', ') : '索引未提供'}` + (authorCount !== undefined && authorCount > authors.length ? `（显示前${authors.length}条；来源返回${authorCount}条作者条目，可能包含团体作者或不完整）` : '');
  const url = row.abstractUrl || row.pubmedUrl || row.europePmcUrl || row.doiUrl || row.pmcUrl || undefined;
  const publicationDate = row.publicationDate?.trim();
  const onlinePublicationDate = row.onlinePublicationDate?.trim();
  const issuePublicationDate = row.issuePublicationDate?.trim();
  const dates = [[publicationDate, '索引发表日期'], [onlinePublicationDate, '线上发表'], [issuePublicationDate, '正式刊期']];
  const text = [row.title, authorLine, `期刊：${row.journal}；年份：${row.year}`, ...dates.flatMap(([date, label]) => date ? [label + '：' + date] : []), `PMID：${row.pmid}；DOI：${row.doi}`, ...(url ? [`原始来源链接：${url}`] : []), `研究类型：${row.design || row.pubTypes.join('、')}`, '索引：' + row.sources.join('、'), ...(row.abstractSource ? ['摘要来源：' + row.abstractSource] : []), row.abstract ? '实际取得摘要，未读取全文：\n' + row.abstract : '仅取得题录，未读摘要或全文。'].join('\n');
  const pmcid = row.pmcUrl.match(/\bPMC\d+\b/i)?.[0]?.toUpperCase();
  return { name: row.title, text, sha256: digest(text), url, retrievedAt, acquired: row.abstract ? 'abstract' : 'metadata', research: { kind: 'paper', pmid: row.pmid || undefined, pmcid, doi: row.doi || undefined, design: row.design || row.pubTypes.join('、') || undefined, nctIds, authors, ...(authorCount === undefined ? {} : { authorCount }), ...(row.journal ? { journal: row.journal } : {}), ...(row.year ? { year: row.year } : {}), ...(publicationDate ? { publicationDate } : {}), ...(onlinePublicationDate ? { onlinePublicationDate } : {}), ...(issuePublicationDate ? { issuePublicationDate } : {}) } };
}

function trialSource(row: RegisteredTrial, retrievedAt: string): RawSource {
  const text = [row.briefTitle, row.officialTitle, `登记编号：${row.nctId}`, `疾病：${row.conditions.join('、')}`, `干预：${row.interventions.map(x => x.name).join('、')}`, `研究类型：${row.studyType}；入组：${row.enrollment}`, `登记状态：${row.overallStatus}；最后更新：${row.lastUpdatePostDate}`, row.resultsStatus, '仅核对官方登记；未读取结果页，登记状态不能作为疗效证据。'].filter(Boolean).join('\n');
  return { name: row.briefTitle, text, sha256: digest(text), url: row.url, retrievedAt, acquired: 'metadata', research: { kind: 'trial', nctIds: [row.nctId] } };
}

async function lookup(query: ResearchQuery, signal: AbortSignal, resolveSettings: () => Promise<NcbiSettings>, broadLimit = 5) {
  const at = new Date().toISOString();
  if (query.field === 'nct') {
    const result = await lookupNct(query.value, signal);
    return { sources: result.matched ? [trialSource(result.study, at)] : [], total: result.matched ? 1 : 0 };
  }
  if (query.field === 'trial') {
    const result = await searchTrials({ term: query.value, condition: '', intervention: '', status: '', limit: 3 }, signal);
    return { sources: (result.studies ?? []).map((row: RegisteredTrial) => trialSource(row, at)), total: result.total ?? undefined };
  }
  const field = query.field === 'literature' ? 'query' : query.field;
  const result = await searchLiterature({ [field]: query.value, from: query.from, to: query.to, limit: broad(query.field) ? broadLimit : 5 }, signal, await resolveSettings());
  const records = (result.records as IndexedPaper[]).filter(row => field === 'pmid' ? row.pmid === query.value
    : field === 'doi' ? row.doi?.toLowerCase() === query.value : true);
  return { sources: records.map(row => paperSource(row, result.searchedAt)), total: result.total, note: result.warnings.slice(0, 2).join('；'), trace: result.searchTrace as Omit<LiteratureSearch, 'sourceIds'> };
}

export function lookupResearchCandidates(query: ResearchQuery, signal: AbortSignal, resolveSettings: () => Promise<NcbiSettings>) {
  return lookup(normalize(query), signal, resolveSettings);
}

/** The serialized ledger reserves a request before contacting upstream and survives reloads. */
export function researchSearch(store: WorkbenchStore, execute?: Lookup, resolveSettings: () => Promise<NcbiSettings> = async () => ({})) {
  const perform: Lookup = execute ?? ((query, signal) => lookup(query, signal, resolveSettings));
  return async (job: Job, sessionId: string, queries: ResearchQuery[], signal: AbortSignal, onFirstEvidence?: () => Promise<unknown>, options?: {
    layered?: boolean; broadLimit?: number; totalLimit?: number; acceptCandidate?: (source: RawSource) => boolean;
  }) => {
    if (job.kind !== 'literature' || !Array.isArray(queries) || queries.length < 1 || queries.length > 5) throw Error('请选择文献任务，每次提交1至5项公开查询');
    return store.exclusive('research:' + job.id, async () => {
      const current = await store.get(job.workspaceId, job.id);
      if (current.sessionId !== sessionId || current.cancelled || current.activeNative === false || !['starting', 'running', 'input-required', 'draft'].includes(current.phase)) throw Error('只能在正在处理的本次文献任务中查询');
      const turnId = turnKey(current);
      const results: { query: ResearchQuery; status: string; sourceIds: string[]; message?: string; searchTrace?: Omit<LiteratureSearch, 'sourceIds'> }[] = [];
      let checkpointed = false;
      for (const input of queries) {
        signal.throwIfAborted();
        let query: ResearchQuery;
        try { query = normalize(input); }
        catch (error) {
          // Never echo a rejected query that could contain patient data.
          const field = input && fields.includes(input.field) ? input.field : 'literature';
          results.push({ query: { field, value: '' }, status: 'invalid', sourceIds: [], message: error instanceof Error ? error.message : '检索参数无效' });
          continue;
        }
        const ledger = current.researchAttempts ??= [];
        const existing = existingResearchSource(await store.get(job.workspaceId, job.id), query);
        const previous = ledger.slice().reverse().find(row => key(row) === key(query));
        if (existing && (!options?.acceptCandidate || options.acceptCandidate(existing))) {
          const attempt: ResearchAttempt = { ...query, at: new Date().toISOString(), turnId, status: 'duplicate', sourceIds: [existing.id], note: '同一标识的资料已入库，复用现有来源。' };
          if (!previous || previous.status !== 'duplicate' || !previous.sourceIds.includes(existing.id)) {
            await store.update(job.workspaceId, job.id, row => { (row.researchAttempts ??= []).push({ ...attempt }); });
            ledger.push(attempt);
          }
          results.push({ query, status: 'duplicate', sourceIds: [existing.id], message: attemptLabel(attempt) + '：' + attempt.note });
          continue;
        }
        const previousStatus = previous ? attemptStatus(previous) : undefined;
        if (previous && (['found', 'empty'].includes(previousStatus ?? '') || previous.turnId === turnId)) {
          results.push({ query, status: previousStatus!, sourceIds: previous.sourceIds, ...(previous.searchTrace ? { searchTrace: previous.searchTrace } : {}), message: attemptLabel(previous) + (previous.note ? '：' + previous.note : '') });
          continue;
        }
        const attempts = ledger.filter(row => row.turnId === turnId && attemptStatus(row) !== 'duplicate');
        const recentBroad = attempts.filter(row => row.field === query.field).slice(-2);
        const additional = hfpefDepthQueries(current);
        const limit = options?.totalLimit ?? (options?.layered ? 11 : additional.some(item => key(item) === key(query)) ? 10 + additional.length : 10);
        if (attempts.length >= limit || (!options?.layered && broad(query.field) && recentBroad.length === 2 && recentBroad.every(row => ['empty', 'no-new', 'duplicate', 'failed', 'capacity'].includes(row.status)))) {
          results.push({ query, status: 'stopped', sourceIds: [], message: stopMessage });
          continue;
        }
        const attempt: ResearchAttempt = { ...query, at: new Date().toISOString(), turnId, status: 'pending', sourceIds: [] };
        await store.update(job.workspaceId, job.id, latest => {
          if (latest.cancelled || latest.activeNative === false || turnKey(latest) !== turnId) throw Error('本轮文献任务已切换或停止');
          (latest.researchAttempts ??= []).push({ ...attempt });
        });
        ledger.push(attempt);
        try {
          const found = await (options?.broadLimit && !execute ? lookup(query, signal, resolveSettings, options.broadLimit) : perform(query, signal));
          signal.throwIfAborted();
          const before = new Set((await store.get(job.workspaceId, job.id)).sources.map(row => row.id));
          const exact = query.field === 'pmid' || query.field === 'doi';
          const candidates = options?.acceptCandidate ? found.sources.filter(options.acceptCandidate) : found.sources;
          const added = candidates.length ? await store.addSources(job.workspaceId, job.id, candidates, sessionId, true, undefined, exact) : [];
          attempt.sourceIds = added.map(row => row.id);
          const incomplete = found.trace?.services.some(service => service.status !== 'ok');
          const limited = added.length < candidates.length;
          const hasNew = added.some(row => !before.has(row.id));
          attempt.status = limited ? 'capacity' : !candidates.length ? (incomplete ? 'failed' : 'empty') : incomplete ? 'partial' : hasNew ? 'found' : 'duplicate';
          attempt.total = found.total;
          if (found.trace) attempt.searchTrace = found.trace;
          attempt.note = [
            found.note,
            candidates.length < found.sources.length ? `检索返回 ${found.sources.length} 条候选，${candidates.length} 条通过本轮原始试验条件。` : undefined,
            limited ? '本任务资料已达容量，本次仅留存可容纳的记录。' : undefined,
          ].filter(Boolean).join('；') || undefined;
        } catch (error) {
          attempt.status = 'failed';
          const trace = (error as { searchTrace?: Omit<LiteratureSearch, 'sourceIds'> })?.searchTrace;
          if (trace) attempt.searchTrace = trace;
          attempt.note = error instanceof Error ? error.message.slice(0, 300) : '来源查询未完成';
        }
        await store.update(job.workspaceId, job.id, latest => {
          const saved = latest.researchAttempts?.slice().reverse().find(row => row.at === attempt.at && key(row) === key(attempt));
          if (saved) Object.assign(saved, attempt);
        });
        signal.throwIfAborted();
        if (!checkpointed && attempt.sourceIds.length && onFirstEvidence) {
          await onFirstEvidence();
          checkpointed = true;
        }
        results.push({ query, status: attempt.status, sourceIds: attempt.sourceIds, message: attemptLabel(attempt) + (attempt.note ? '：' + attempt.note : ''), ...(attempt.searchTrace ? { searchTrace: attempt.searchTrace } : {}) });
      }
      const latest = await store.get(job.workspaceId, job.id);
      const ids = new Set(results.flatMap(row => row.sourceIds));
      return { results, sources: latest.sources.filter(row => ids.has(row.id)).map(row => ({ sourceId: row.id, title: row.name, acquired: row.acquired ?? 'metadata', url: row.url ?? '', ...(row.research ? { identifiers: row.research } : {}) })), message: '候选已按来源编号入库。通过medical_sources_read读取选定来源；登记资料不能证明结局。每轮实质检索最多10项，已有足够依据就保存，缺项写入报告。' };
    });
  };
}

export function sameResearchSource(a: RawSource, b: RawSource): boolean {
  if (a.literatureDocument || b.literatureDocument) {
    const x = a.literatureDocument, y = b.literatureDocument;
    return Boolean(x && y && x.paperSourceId === y.paperSourceId && x.part === y.part && x.file === y.file && a.evidence?.originalSha256 === b.evidence?.originalSha256 && a.sha256 === b.sha256);
  }
  const y = b.research;
  if (!y || a.acquired !== b.acquired) return false;
  const x = a.research;
  if (!x) return y.kind === 'paper' && Boolean(y.pmid && a.url === 'https://pubmed.ncbi.nlm.nih.gov/' + y.pmid + '/');
  if (x.kind !== y.kind) return false;
  if (x.kind === 'trial') return x.nctIds[0] === y.nctIds[0] && a.sha256 === b.sha256;
  return Boolean((x.pmid && x.pmid === y.pmid) || (x.doi && x.doi.toLowerCase() === y.doi?.toLowerCase()));
}
