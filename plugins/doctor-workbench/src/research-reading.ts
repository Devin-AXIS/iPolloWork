import { matchesLiteratureScope, verifiedPublicLink } from './research-intent.ts';
import { hfpefSupportingEvidence, numericProvenance } from './research-outcomes.ts';
import { comparisonOpening } from './hfpef-comparison.ts';
import { guidelineRelations, studyRelations } from './research-relations.ts';
import type { ResearchRelation } from './research-relations.ts';
import type { GuidelineComparison } from './research-guidelines.ts';
import { comparisonEstimate, outcomeNames } from './types.ts';
import type { BriefDraft, EvidenceClaim, EvidenceRef, Source, TrialComparison } from './types.ts';

export type FullTextTarget = { paperSourceId: string; fields: string[] };
export type ResearchMilestone = {
  date: string; title: string; kind: string; contribution: string;
  refs: EvidenceRef[]; url?: string; related?: string[]; sourceId?: string; relations?: ResearchRelation[];
  dateKind?: '线上首发' | '正式刊期' | '索引日期' | '发布日期'; issueDate?: string;
};
export type ResearchQuestion = { gap: string; question: string; design: string; data: string; refs: EvidenceRef[];
  gapType?: '待研究的问题' | '本轮材料缺口'; bias?: string };
export const discussionRoles = ['临床主持', '证据核对', '研究讨论'] as const;
export type ResearchDiscussion = { role: typeof discussionRoles[number]; topic: string; action: string; refs: EvidenceRef[] };
export interface ResearchReading {
  lead: EvidenceClaim[];
  highlights: (EvidenceClaim & { outcome: string })[];
  milestones: ResearchMilestone[];
  questions: ResearchQuestion[];
  discussion?: ResearchDiscussion[];
  comparison?: TrialComparison;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asRows = (value: unknown, limit: number) => Array.isArray(value) ? value.slice(0, limit).map(asRecord) : [];

function phrase(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return text.length >= 8 && text.length <= limit && !/[\r\n\[\]#<>]|https?:\/\//iu.test(text) ? text : '';
}

function resolve(value: unknown, quotes: ReadonlyMap<string, EvidenceRef>): EvidenceRef[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) return [];
  const refs = [...new Set(value)].map(key => typeof key === 'string' ? quotes.get(key) : undefined);
  return refs.every(ref => ref?.location) ? refs as EvidenceRef[] : [];
}

const supported = (text: string, refs: EvidenceRef[]) => Boolean(text && refs.length && numericProvenance(text, refs));

const trialOrder = new Map(['37622681', '38587233', '39555826'].map((pmid, index) => [pmid, index]));
const reviewOrder = new Map(['40937512', '41745350', '39993464', '41173128'].map((pmid, index) => [pmid, index]));
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function indexedDate(value?: string): string | undefined {
  const date = value?.trim() ?? '';
  if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u.test(date)) return date;
  const parts = /^(\d{4})\s+([A-Za-z]{3,9})(?:\s+(\d{1,2}))?$/u.exec(date);
  const month = parts ? months.indexOf(parts[2]!.slice(0, 3).toLowerCase()) + 1 : 0;
  if (parts && month) return [parts[1], String(month).padStart(2, '0'), parts[3]?.padStart(2, '0')].filter(Boolean).join('-');
  return date.match(/^\d{4}\b/u)?.[0];
}

function outcomeHighlights(draft: BriefDraft): ResearchReading['highlights'] {
  const trials = ['STEP-HFpEF 主随机试验', 'STEP-HFpEF DM 主随机试验', 'SUMMIT 主随机试验'];
  const summaries = [
    '两项 STEP 在各自的肥胖 HFpEF 人群中显示更明显的体重下降，SUMMIT 官方结果也显示替尔泊肽组减重更多。',
    '两项 STEP 与 SUMMIT 的 KCCQ-CSS 结果方向一致，肥胖合并 HFpEF 的试验参与者报告的症状与活动受限有所改善。',
    '两项 STEP 与 SUMMIT 官方结果均显示步行距离改善，所测量的是运动功能。',
    'SUMMIT 的心血管死亡或心衰恶化复合终点有所下降，单项心血管死亡的估计仍不精确。',
  ];
  return outcomeNames.flatMap((outcome, index) => {
    const required = index === 3 ? [trials[2]!] : [...trials.slice(0, 2), index === 1 ? trials[2]! : 'SUMMIT 官方登记结果'];
    const rows = required.map(name => draft.outcomes?.find(row => row.outcome === outcome && row.studyType === name && row.status === '已取得依据'));
    if (rows.some(row => !row?.refs.length)) return [];
    const refs = [...new Map(rows.flatMap(row => row!.refs).map(ref => [ref.sourceId + '\n' + ref.quote, ref])).values()];
    return [{ outcome, claim: summaries[index]!, refs }];
  });
}

export function readingPapers(sources: Source[], hfpef: boolean) {
  const papers = sources.flatMap(source => {
    const id = source.research;
    const online = indexedDate(id?.onlinePublicationDate), issueDate = indexedDate(id?.issuePublicationDate);
    const date = online ?? issueDate ?? indexedDate(id?.publicationDate) ?? indexedDate(id?.year);
    if (id?.kind !== 'paper' || !date || !verifiedPublicLink(source.url)) return [];
    if (matchesLiteratureScope(source, { scope: 'guidelines', chinaOnly: false })) return [];
    const name = source.name + ' ' + id.design;
    if (/\b(?:clinical trial protocol|design and baseline characteristics)\b/i.test(name)) return [];
    const body = source.text.slice(0, 8000);
    const followUp = /\bpost[- ]trial\s+(?:data|follow[- ]?up|observation|period)\b/i.test(body) ||
      /\breport the results of the planned analysis of overall survival\b/i.test(body) ||
      /\b(?:five|5)[- ]year outcomes of\b/i.test(source.name);
    const secondary = /pooled|subgroup|substudy|pre[- ]?specified analys(?:is|es)|secondary analys(?:is|es)|post[- ]hoc|合并分析|亚组|二次分析/i.test(name);
    const review = matchesLiteratureScope(source, { scope: 'reviews', chinaOnly: false });
    const trial = !secondary && matchesLiteratureScope(source, { scope: 'trials', chinaOnly: false });
    const kind = review ? '综述' : followUp ? '原试验随访' : secondary ? '合并或亚组分析' : hfpef && id.pmid === '43000472' ? '机制随机试验' : trial ? '随机试验' : '相关研究';
    const dateKind: ResearchMilestone['dateKind'] = online ? '线上首发' : issueDate ? '正式刊期' : '索引日期';
    return [{ source, date, kind, dateKind, issueDate }];
  });
  const pick = (kind: string, count: number, order?: Map<string, number>) => papers.filter(item => item.kind === kind)
    .sort((a, b) => (order?.get(a.source.research?.pmid ?? '') ?? 10) - (order?.get(b.source.research?.pmid ?? '') ?? 10)).slice(0, count);
  return [...pick('随机试验', 3, hfpef ? trialOrder : undefined), ...pick('综述', 3, hfpef ? reviewOrder : undefined),
    ...pick('机制随机试验', 1), ...pick('合并或亚组分析', 2), ...pick('原试验随访', 2), ...pick('相关研究', 1)];
}

export function buildResearchReading(value: unknown, quotes: ReadonlyMap<string, EvidenceRef>, draft: BriefDraft,
  papers: ReturnType<typeof readingPapers>, guides: GuidelineComparison[],
  context?: { comparison?: TrialComparison; sources: Source[] }): ResearchReading {
  const model = asRecord(value);
  const claims = draft.sections.flatMap(section => section.claimEvidence ?? []).filter(claim => claim.refs.length && !claim.reviewWarnings?.length);
  const lead = asRows(model.lead, 4).flatMap(row => {
    const claim = phrase(row.text, 155);
    const refs = resolve(row.evidence, quotes);
    return supported(claim, refs) ? [{ claim, refs }] : [];
  });
  if (lead.length < 2) {
    const opening = (draft.sections[0]?.claimEvidence ?? []).filter(row => row.refs.length && !row.reviewWarnings?.length);
    for (const row of opening) {
      if (lead.length >= 3) break;
      if (row.claim.length <= 175 && !lead.some(item => item.claim === row.claim) && supported(row.claim, row.refs)) lead.push(row);
    }
  }
  const annotations = asRows(model.milestones, papers.length);
  const passages = [...quotes.values()];
  const trials = papers.filter(paper => paper.kind === '随机试验').map(paper => paper.source);
  const milestones = papers.map(({ source, date, kind, dateKind, issueDate }): ResearchMilestone => {
    const row = annotations.find(item => item.sourceId === source.id);
    const contribution = phrase(row?.text, 155);
    const refs = resolve(row?.evidence, quotes);
    const known = hfpefSupportingEvidence(source);
    const fromDraft = claims.find(item => item.claim.length <= 155 && item.refs.every(ref => ref.sourceId === source.id));
    const primary = kind === '随机试验' && passages.find(ref => ref.sourceId === source.id && /\bprimary (?:outcome|end ?point)s? (?:was|were|included|consisted)\b/i.test(ref.quote));
    const annotation = supported(contribution, refs) && refs.every(ref => ref.sourceId === source.id) ? { claim: contribution, refs } :
      known ? { claim: known.scope, refs: [known.ref] } : fromDraft ?? (primary ? {
        claim: '原试验论文交代了主要终点的构成，可用来核对亚组分析与其他试验所报告的事件口径。', refs: [primary],
      } : undefined);
    const trialIds = new Set(source.research?.nctIds ?? []);
    const related = papers.flatMap(other => other.source.id !== source.id && other.source.research?.nctIds.some(id => trialIds.has(id)) ? [other.source.id] : []);
    const relations = studyRelations(source, trials, kind);
    return { date, dateKind, issueDate, kind, title: source.name, url: verifiedPublicLink(source.url), sourceId: source.id, related, relations,
      contribution: annotation?.claim ?? '本次已定位论文，具体新增结论待复核。', refs: annotation?.refs ?? [] };
  });
  for (const guide of guides) {
    if (!verifiedPublicLink(guide.url)) continue;
    const title = guides.filter(row => row.url === guide.url).length > 1 ? guide.name + ' · ' + guide.location.split(' · ').at(-1) : guide.name;
    const page = context?.sources.find(source => source.id === guide.refs[0]?.sourceId);
    milestones.push({ date: guide.date, dateKind: '发布日期', kind: guide.documentType ?? '指南或共识', title,
      contribution: guide.status === '已核对相关原文' ? guide.recommendation : guide.status + ' · ' + guide.recommendation,
      refs: guide.refs, url: guide.url, relations: guidelineRelations(page, trials) });
  }
  const questions = asRows(model.questions, 3).flatMap(row => {
    const gap = phrase(row.gap, 175), question = phrase(row.question, 140);
    const design = phrase(row.design, 170), data = phrase(row.data, 180);
    const refs = resolve(row.evidence, quotes);
    const gapType: ResearchQuestion['gapType'] = /未取得|尚未取得|仅有摘要|本轮未读|本次尚未|材料缺口/u.test(gap) || row.gapType === '本轮材料缺口'
      ? '本轮材料缺口' : '待研究的问题';
    const candidate = phrase(row.bias, 145);
    const bias = supported(candidate, refs) ? candidate : '预先明确入组时点和结局定义，记录失访与缺失数据，比较不同处理规则下的结果。';
    return [gap, question, design, data].every(text => supported(text, refs)) ? [{ gap, question, design, data, refs, gapType, bias }] : [];
  });
  const agenda = asRows(model.discussion, 4);
  const firstClaim = lead[0] ?? claims[0];
  const discussion = firstClaim && context ? discussionRoles.flatMap((role, index): ResearchDiscussion[] => {
    const item = agenda.find(row => row.role === role);
    const topic = phrase(item?.topic, 85), action = phrase(item?.action, 135), refs = resolve(item?.evidence, quotes);
    if (supported(topic, refs) && supported(action, refs)) return [{ role, topic, action, refs }];
    if (index === 2 && questions[0]) return [{ role, topic: questions[0].question,
      action: '会后把入组条件、主要结局和所需数据填入方案讨论记录。', refs: questions[0].refs }];
    const milestone = milestones.find(row => row.relations?.length);
    if (index === 1 && milestone?.relations?.[0]) return [{ role, topic: '核对主试验与后续报告的入组关系',
      action: milestone.relations[0].detail, refs: milestone.relations[0].refs }];
    return [{ role, topic: index === 0 ? '核对原试验适用人群和结局' : index === 1 ? '查回主要结论的原始估计和区间' : '记录下一步复核问题',
      action: index === 0 ? '会前标出入组、对照及随访，讨论时核对当前问题与原试验条件的差异。'
        : index === 1 ? '核对同一出处的终点定义、时间和分析人群，记下材料未给出的字段。' : '依据已读结果列出需要补取的完整方法和结果表。', refs: firstClaim.refs }];
  }) : [];
  return { lead: context?.comparison && !context.comparison.kind ? comparisonOpening(lead, context.comparison, context.sources) : lead, highlights: outcomeHighlights(draft),
    milestones: milestones.sort((a, b) => a.date.localeCompare(b.date)), questions, ...(discussion.length ? { discussion } : {}), comparison: context?.comparison };
}

export function researchReadingRefs(reading?: ResearchReading): EvidenceRef[] {
  const comparison = reading?.comparison;
  return [...[...reading?.lead ?? [], ...reading?.highlights ?? [], ...reading?.milestones ?? [], ...reading?.questions ?? [], ...reading?.discussion ?? []].flatMap(row => row.refs),
    ...(reading?.milestones.flatMap(row => row.relations?.flatMap(relation => relation.refs) ?? []) ?? []),
    ...(comparison?.columns.flatMap(column => column.population?.refs ?? []) ?? []),
    ...(comparison?.rows.flatMap(row => row.cells.flatMap(cell => cell?.refs ?? [])) ?? [])];
}

export function verifiedReadingNumbers(reading?: ResearchReading): boolean {
  if (!reading) return true;
  return [...reading.lead, ...reading.highlights].every(row => supported(row.claim, row.refs)) &&
    reading.milestones.every(row => (!row.refs.length || supported(row.contribution, row.refs)) && (!row.relations || row.relations.every(relation => supported(relation.detail, relation.refs)))) &&
    reading.questions.every(row => [row.gap, row.question, row.design, row.data, ...(row.bias ? [row.bias] : [])].every(text => supported(text, row.refs))) &&
    (!reading.discussion || reading.discussion.every(row => [row.topic, row.action].every(text => supported(text, row.refs)))) &&
    (!reading.comparison || reading.comparison.columns.every(column => !column.population || supported(column.population.claim, column.population.refs)) &&
      reading.comparison.rows.every(row => row.cells.every(cell => !cell || supported(cell.label + ' ' + comparisonEstimate(cell), cell.refs))));
}
