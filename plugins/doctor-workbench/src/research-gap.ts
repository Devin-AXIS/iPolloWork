import { verifiedPublicLink } from './research-intent.ts';
import { trialGapLabel, trialGaps, trialOutcomeRules, type TrialGap } from './research-gap-trial-targets.ts';
import { trialMaterialLabels, type Job, type LiteratureSearch, type Source, type TrialMaterialPart } from './types.ts';
import type { OutcomeCoverage, OutcomeCoverageField } from './research-coverage.ts';

type TargetBase = { id: string; title: string; sourceIds: string[]; url?: string };
export type ResearchGapTarget = TargetBase & (
  { kind: 'field'; fieldKey: string; question: string; label: string; evidenceSourceIds: string[]; trial?: TrialGap } |
  { kind: 'paper'; paperSourceId: string; part: 'article' | 'supplement'; name?: string } |
  { kind: 'trial'; nctId: string; part: TrialMaterialPart } |
  { kind: 'guideline'; location: string }
);
export type ResearchGapStatus = '已读' | '许可待确认' | '未取得' | '已取得可核对材料' | '已核对字段' | '有材料待核对';
export type ResearchGapPreview = {
  id: string;
  targetId: string;
  target: ResearchGapTarget;
  title: string;
  baseVersion: number;
  requestPmid?: string;
  sourceSnapshot: { id: string; sha256: string }[];
  status: ResearchGapStatus;
  detail: string;
  newSourceIds: string[];
  field?: { key: string; question: string; label: string; before: OutcomeCoverageField; after: OutcomeCoverageField };
  stagedSource?: Source;
  trialSearch?: { query: string; status: '已取得对应结果' | '未核对到结果' | '检索未完成'; trace?: Omit<LiteratureSearch, 'sourceIds'> };
  paragraph?: { sectionTitle: string };
};

const clean = (text: string) => text.normalize('NFKC').trim().replace(/\s+/gu, ' ');
export const researchFieldKey = (question: string, label: string): string => JSON.stringify([clean(question), clean(label)]);

function targetId(kind: ResearchGapTarget['kind'], identity: string): string {
  let value = 0xcbf29ce484222325n;
  for (const char of identity) value = BigInt.asUintN(64, (value ^ BigInt(char.codePointAt(0)!)) * 0x100000001b3n);
  return 'gap-' + kind + '-' + value.toString(16).padStart(16, '0');
}

const gapToken = 'gap-(?:field|paper|trial|guideline)-[a-f0-9]{16}';
export const researchGapPrompt = (id: string, pmid?: string): string => '请核对文献调研缺口 ' + id +
  (pmid ? '，指定 PMID ' + pmid : '') + '，先生成预览供我确认。';
export function readResearchGapRequest(text: string): { targetId: string; pmid?: string } | undefined {
  const match = new RegExp('^请核对文献调研缺口 (' + gapToken + ')(?:，指定 PMID ([0-9]{6,9}))?，先生成预览供我确认。$').exec(text.trim());
  return match ? { targetId: match[1]!, ...(match[2] ? { pmid: match[2] } : {}) } : undefined;
}
export const readResearchGapPrompt = (text: string): string | undefined => readResearchGapRequest(text)?.targetId;

export function researchGapTargets(job: Job): ResearchGapTarget[] {
  const sop = job.researchSop;
  if (!sop?.release || !sop.sourceSnapshot || !job.native || job.kind !== 'literature' || job.materialScope !== 'public') return [];
  const directed = (sop.coverage ?? []).flatMap(row => trialGaps(job, row).map(({ trial, sourceIds }): ResearchGapTarget => {
    const label = trialGapLabel(trial);
    const fieldKey = researchFieldKey(row.question, label);
    return { id: targetId('field', fieldKey), kind: 'field', fieldKey, question: row.question, label, title: label,
      sourceIds, evidenceSourceIds: [], trial };
  }));
  const fields = (sop.coverage ?? []).flatMap(row => (row.fields ?? []).flatMap((field): ResearchGapTarget[] => {
    if (field.status === '已核对') return [];
    const fieldKey = researchFieldKey(row.question, field.label);
    const evidenceSourceIds = [...new Set(field.refs.map(ref => ref.sourceId))];
    return [{ id: targetId('field', fieldKey), kind: 'field', fieldKey, question: row.question, label: field.label,
      title: field.label.includes(row.question) ? field.label : row.question + ' · ' + field.label,
      evidenceSourceIds, sourceIds: evidenceSourceIds.length ? evidenceSourceIds : [...new Set(row.refs.map(ref => ref.sourceId))] }];
  }));
  const paperIds = new Set([...(sop.fullTextTargets ?? []).map(t => t.paperSourceId), ...(job.fullTextAttempts ?? []).map(t => t.paperSourceId)]);
  const papers = [...paperIds].flatMap((paperSourceId): ResearchGapTarget[] => {
    const paper = job.sources.find(s => s.id === paperSourceId && s.research?.kind === 'paper' && !s.literatureDocument);
    if (!paper) return [];
    const attempt = job.fullTextAttempts?.find(row => row.paperSourceId === paper.id);
    const common = { kind: 'paper' as const, paperSourceId, sourceIds: [paper.id], url: verifiedPublicLink(attempt?.publisherUrl ?? paper.url) };
    const read = hasPaperMaterial(job.sources, { ...common, part: 'article' });
    const main: ResearchGapTarget[] = read ? [] : [{ ...common, id: targetId('paper', paperSourceId), part: 'article', title: paper.name }];
    return [...main, ...(attempt?.supplements ?? []).flatMap((entry): ResearchGapTarget[] => {
      if (entry.status === '已取得' || entry.name === '其余补充材料') return [];
      return [{ ...common, id: targetId('paper', JSON.stringify([paper.id, entry.name])), part: 'supplement', name: entry.name,
        title: paper.name + ' · ' + entry.name }];
    })];
  });
  const trials = (job.trialMaterialAttempts ?? []).flatMap(({ nctId, entries }) => {
    const sourceIds = job.sources.filter(s => s.research?.nctIds.includes(nctId)).map(s => s.id);
    if (!sourceIds.length) return [];
    return entries.flatMap((entry): ResearchGapTarget[] => {
      if (entry.status === '已取得' || job.sources.some(s => s.trialMaterial?.nctId === nctId && s.trialMaterial.part === entry.part)) return [];
      return [{ id: targetId('trial', nctId + ' ' + entry.part), kind: 'trial', nctId, part: entry.part,
        title: nctId + ' · ' + trialMaterialLabels[entry.part], sourceIds, url: verifiedPublicLink(entry.url) }];
    });
  });
  const guides = (sop.guidelineComparison ?? []).flatMap((entry): ResearchGapTarget[] => {
    const url = verifiedPublicLink(entry.url);
    if (!url || entry.status === '已核对相关原文') return [];
    return [{ id: targetId('guideline', JSON.stringify([url, entry.location])), kind: 'guideline', title: entry.name,
      sourceIds: [...new Set(entry.refs.map(ref => ref.sourceId))], url, location: entry.location }];
  });
  const targets = [...directed, ...fields.filter(item => !directed.some(other => other.id === item.id)), ...papers, ...trials, ...guides];
  const counts = new Map<string, number>();
  for (const { id } of targets) counts.set(id, (counts.get(id) ?? 0) + 1);
  return targets.filter(target => counts.get(target.id) === 1);
}

type PaperMaterial = Pick<Extract<ResearchGapTarget, { kind: 'paper' }>, 'paperSourceId' | 'part' | 'name'>;
export function hasPaperMaterial(sources: Source[], target: PaperMaterial): boolean {
  return sources.some(source => target.part === 'article' && source.id === target.paperSourceId && source.acquired === 'fulltext' ||
    source.literatureDocument?.paperSourceId === target.paperSourceId && source.literatureDocument.part === target.part &&
    (target.part === 'article' || source.literatureDocument.file === target.name));
}

export function researchGapField(coverage: OutcomeCoverage[] | undefined, key: string) {
  const fields = (coverage ?? []).flatMap(row => (row.fields ?? []).flatMap(field =>
    researchFieldKey(row.question, field.label) === key ? [{ row, field }] : []));
  return fields.length === 1 ? fields[0] : undefined;
}

export function gapFieldBaseline(coverage: OutcomeCoverage[] | undefined, target: Extract<ResearchGapTarget, { kind: 'field' }>) {
  const baseline = researchGapField(coverage, target.fieldKey);
  if (!target.trial || baseline) return baseline;
  const rows = (coverage ?? []).filter(row => row.question === target.question && !row.fields?.some(field => field.label === target.label));
  if (rows.length !== 1 || target.label !== trialGapLabel(target.trial)) return;
  const field: OutcomeCoverageField = { label: target.label, status: '待补原始材料', refs: [], needed: trialOutcomeRules[target.trial.outcome].needs };
  return { row: rows[0]!, field };
}

export const researchGapSnapshot = (job: Job): ResearchGapPreview['sourceSnapshot'] =>
  job.sources.map(({ id, sha256 }) => ({ id, sha256 }));
export const matchesResearchGapSnapshot = (job: Job, snapshot: ResearchGapPreview['sourceSnapshot']): boolean =>
  job.sources.length === snapshot.length && snapshot.every(({ id, sha256 }, index) =>
    id === job.sources[index]?.id && sha256 === job.sources[index]?.sha256);

export const gapPreviewSources = (job: Job, preview: ResearchGapPreview): Source[] =>
  preview.stagedSource ? [...job.sources, preview.stagedSource] : job.sources;
export const matchesGapPreview = (job: Job, preview: ResearchGapPreview): boolean =>
  matchesResearchGapSnapshot({ ...job, sources: gapPreviewSources(job, preview) }, preview.sourceSnapshot);

export function savedGapParagraphs(job: Job, version: number) {
  const changes = job.researchSop?.gapChanges ?? [];
  const active = [];
  for (let index = changes.length - 1; index >= 0; index--) {
    const change = changes[index]!;
    if (change.version > version) continue;
    if (change.version !== version) break;
    if (change.paragraph && change.field?.after.finding) active.unshift({
      sectionTitle: change.paragraph.sectionTitle, text: change.field.after.finding, refs: change.field.after.refs,
    });
    version = change.baseVersion;
  }
  return active;
}

export function canSaveResearchGap(job: Job, preview: ResearchGapPreview): boolean {
  const sop = job.researchSop;
  if (!sop?.sourceSnapshot || sop.release?.version !== preview.baseVersion ||
      job.briefRevisions?.at(-1)?.version !== preview.baseVersion || !matchesGapPreview(job, preview)) return false;
  const previous = new Map(sop.sourceSnapshot.map(({ id, sha256 }) => [id, sha256]));
  if (sop.sourceSnapshot.some(({ id, sha256 }) => !job.sources.some(source => source.id === id && source.sha256 === sha256))) return false;
  const additions = gapPreviewSources(job, preview).filter(source => !previous.has(source.id));
  if (JSON.stringify(additions.map(source => source.id)) !== JSON.stringify(preview.newSourceIds)) return false;
  const target = preview.target;
  if (!target || target.id !== preview.targetId) return false;
  if (target.kind === 'field' && target.trial && !researchGapTargets(job).some(item =>
      item.kind === 'field' && item.id === target.id && item.trial?.nctId === target.trial?.nctId && item.trial?.outcome === target.trial?.outcome)) return false;
  if (preview.stagedSource && (target.kind !== 'field' || !target.trial ||
      preview.stagedSource.id !== `S${job.sources.length + 1}` || !preview.field)) return false;
  const allowed = additions.every(source => {
    if (target.kind === 'field') return target.trial ?
      source === preview.stagedSource && source.acquired === 'abstract' && source.research?.nctIds.length === 1 && source.research.nctIds[0] === target.trial.nctId :
      Boolean(preview.requestPmid && source.research?.pmid === preview.requestPmid);
    if (target.kind === 'trial') return source.trialMaterial?.nctId === target.nctId && source.trialMaterial.part === target.part;
    if (target.kind === 'guideline') return source.name === target.title && source.acquired === 'fulltext';
    if (source.literatureDocument?.paperSourceId !== target.paperSourceId || source.literatureDocument.part !== target.part) return false;
    return target.part === 'article' || source.literatureDocument.file === target.name ||
      job.fullTextAttempts?.some(row => row.paperSourceId === target.paperSourceId &&
        row.supplements?.some(entry => entry.name === target.name && entry.sourceIds?.includes(source.id)));
  });
  if (!allowed) return false;
  if (!preview.field) return preview.status === '已取得可核对材料' && additions.length > 0;
  const amend = preview.field;
  const baseline = target.kind === 'field' ? gapFieldBaseline(sop.coverage, target) : undefined;
  return preview.status === '已核对字段' && target.kind === 'field' && amend.key === target.fieldKey &&
    amend.label === target.label && amend.question === target.question && amend.after.label === amend.label &&
    baseline?.field.status !== '已核对' && JSON.stringify(baseline?.field) === JSON.stringify(amend.before) &&
    amend.after.status === '已核对' && Boolean(amend.after.finding?.trim() && amend.after.refs.length) &&
    amend.after.refs.every(ref => preview.sourceSnapshot.some(source => source.id === ref.sourceId && source.sha256 === ref.location?.snapshotSha256));
}
