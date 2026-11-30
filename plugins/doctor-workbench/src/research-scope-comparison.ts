import type { ResearchSop } from './research-sop.ts';
import type { Source } from './types.ts';

type ScreeningRow = NonNullable<ResearchSop['screening']>[number];
type Decision = Pick<ScreeningRow, 'sourceId' | 'decision' | 'reason'>;
export const scopeChangeLabels = ['新增纳入', '继续纳入', '不再纳入', '其他筛选记录'] as const;
export type ScopeChangeLabel = typeof scopeChangeLabels[number];
export interface ScopeComparisonRow { title: string; status: ScopeChangeLabel; before?: Decision; after?: Decision }
export interface ResearchScopeComparison {
  baseVersion: number;
  currentVersion?: number;
  beforePeriod?: string;
  afterPeriod: string;
  restriction?: '仅纳入随机试验主报告';
  rows: ScopeComparisonRow[];
}

function screeningIdentities(sources: Source[]) {
  const identities = new Map<string, string>();
  const seen = new Map<string, string>();
  for (const source of sources) {
    const parent = source.literatureDocument?.paperSourceId ?? source.id;
    const matches = [source.research?.pmid && 'pmid:' + source.research.pmid, source.research?.doi && 'doi:' + source.research.doi.toLowerCase()]
      .filter((value): value is string => Boolean(value));
    const identity = identities.get(parent) ?? matches.map(value => seen.get(value)).find(Boolean) ?? parent;
    identities.set(parent, identity);
    identities.set(source.id, identity);
    for (const match of matches) seen.set(match, identity);
  }
  return identities;
}

const priority: Record<Decision['decision'], number> = { 纳入: 3, 待定: 2, 排除: 1, 登记背景: 0 };

function byIdentity(rows: Decision[], identities: Map<string, string>): Map<string, Decision> {
  const map = new Map<string, Decision>();
  for (const { sourceId, decision, reason } of rows) {
    const key = identities.get(sourceId) ?? sourceId;
    const prior = map.get(key);
    if (!prior || priority[decision] > priority[prior.decision]) map.set(key, { sourceId, decision, reason });
  }
  return map;
}

export function compareScopeScreening(baseVersion: number, archive: {
  researchSop?: Pick<ResearchSop, 'screening' | 'card'>; sources?: Source[];
}, current: { rows: Decision[]; sources: Source[]; period: string; primaryOnly?: true }): ResearchScopeComparison | undefined {
  const previous = archive?.researchSop?.screening;
  if (!Array.isArray(previous)) return;
  const oldSources = Array.isArray(archive.sources) ? archive.sources : [];
  const sources = new Map([...oldSources, ...current.sources].map(source => [source.id, source]));
  // The original paper is ordered before its attached contents when it is first added to the library.
  const identities = screeningIdentities([...sources.values()]);
  const before = byIdentity(previous, identities);
  const after = byIdentity(current.rows, identities);
  const rows = [...new Set([...after.keys(), ...before.keys()])].map(key => {
    const old = before.get(key);
    const next = after.get(key);
    const status = next?.decision === '纳入' ? (old?.decision === '纳入' ? '继续纳入' : '新增纳入')
      : old?.decision === '纳入' ? '不再纳入' : '其他筛选记录';
    const id = next?.sourceId ?? old!.sourceId;
    return { title: sources.get(id)?.name ?? id, status, ...(old ? { before: old } : {}), ...(next ? { after: next } : {}) } satisfies ScopeComparisonRow;
  });
  return { baseVersion, beforePeriod: archive.researchSop?.card?.period, afterPeriod: current.period,
    ...(current.primaryOnly ? { restriction: '仅纳入随机试验主报告' } : {}), rows };
}

export function scopeComparisonGroups(comparison: ResearchScopeComparison) {
  return scopeChangeLabels.map(status => ({ status, rows: comparison.rows.filter(row => row.status === status) }));
}

export const scopeDecisionLabel = (decision?: Decision): string => decision?.decision ?? '无筛选记录';
