import type { BriefDraft, EvidenceClaim, Job, ModelSelection, Source } from './types.ts';

export const comparisonFields = [
  ['design', '研究设计'],
  ['population', '研究对象'],
  ['sample', '样本量与分组'],
  ['intervention', '随机比较的干预'],
  ['followUp', '中位随访'],
  ['endpoint', '主要终点'],
  ['primary', '主要结果'],
  ['secondary', '其他生存或关键次要结果'],
  ['recurrence', '复发'],
  ['function', '功能结局'],
  ['safety', '安全性'],
  ['limits', '适用人群与局限'],
] as const;

export const comparisonOpening = '核心结论';
export const comparisonInterpretation = '如何理解研究差异';

export type ComparisonIdentifier = { field: 'pmid' | 'doi'; value: string };
export type ComparisonColumn = { identifier: ComparisonIdentifier; sourceId?: string; label: string };
export interface AbstractComparison {
  columns: ComparisonColumn[];
  model?: ModelSelection;
  reviewIssues?: string[];
}

export function comparisonSource(sources: Source[], identifier: ComparisonIdentifier): Source | undefined {
  const matching = sources.filter(source => !source.literatureDocument && source.research?.kind === 'paper' &&
    source.research[identifier.field]?.toLowerCase() === identifier.value.toLowerCase());
  return matching.find(source => source.acquired === 'abstract') ?? matching.find(source => source.acquired === 'metadata');
}

export function comparisonColumn(identifier: ComparisonIdentifier, source?: Source, alias?: string): ComparisonColumn {
  const officialAlias = alias && /^[A-Za-z][A-Za-z\d ()/-]{1,40}$/u.test(alias) &&
    source?.text.toLowerCase().includes(alias.toLowerCase()) ? alias : undefined;
  const author = source?.research?.authors?.[0];
  const label = officialAlias ?? (author ? author + ' 等 ' + (source?.research?.year ?? '') : undefined) ??
    `${identifier.field.toUpperCase()} ${identifier.value}`;
  return { identifier, label: label.trim(), ...(source && { sourceId: source.id }) };
}

export function comparisonLink(column: ComparisonColumn, source?: Source): string {
  const pmid = source?.research?.pmid ?? (column.identifier.field === 'pmid' ? column.identifier.value : undefined);
  return pmid ? 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/' : 'https://doi.org/' + column.identifier.value;
}

export function comparisonCell(draft: BriefDraft, field: string, column: ComparisonColumn): EvidenceClaim | undefined {
  return draft.sections.find(section => section.title === field)?.claimEvidence?.find(claim =>
    claim.refs.length && !claim.reviewWarnings?.length && claim.refs.every(ref => ref.sourceId === column.sourceId));
}

/** Bind the saved layout to the actual requested paper identities, including on editor saves. */
export function validateAbstractComparison(input: unknown, job: Job): AbstractComparison {
  if (job.kind !== 'literature' || job.materialScope !== 'public' || !input || typeof input !== 'object' || !('columns' in input) ||
    !Array.isArray(input.columns) || input.columns.length < 2 || input.columns.length > 3) throw Error('摘要对读需要两到三篇公开论文');
  const seen = new Set<string>();
  const columns = input.columns.map(({ identifier, sourceId, label }: ComparisonColumn) => {
    if (!identifier || typeof identifier.value !== 'string' ||
      !(identifier.field === 'pmid' && /^\d{1,9}$/u.test(identifier.value) ||
        identifier.field === 'doi' && /^10\.\d{4,9}\/[\w().;:/-]{1,150}$/u.test(identifier.value))) throw Error('摘要对读的论文编号不正确');
    const source = sourceId ? comparisonSource(job.sources.filter(row => row.id === sourceId), identifier) : undefined;
    if (sourceId && !source) throw Error('摘要对读的来源与论文编号不一致');
    const key = source?.id ?? identifier.field + ':' + identifier.value;
    if (seen.has(key)) throw Error('摘要对读需要不同的论文，同一论文的多个标识不能重复列入');
    seen.add(key);
    return comparisonColumn(identifier, source, label);
  });
  const model = 'model' in input && input.model && typeof input.model === 'object' && 'provider' in input.model && 'model' in input.model &&
    typeof input.model.provider === 'string' && typeof input.model.model === 'string' ?
    { provider: input.model.provider.slice(0, 80), model: input.model.model.slice(0, 80) } : undefined;
  const reviewIssues = 'reviewIssues' in input && Array.isArray(input.reviewIssues) ?
    input.reviewIssues.filter((row): row is string => typeof row === 'string').slice(0, 50).map(row => row.slice(0, 300)) : undefined;
  return { columns, ...(model && { model }), ...(reviewIssues?.length && { reviewIssues }) };
}
