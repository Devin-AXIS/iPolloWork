import type { Job, Source } from './types.ts';
import type { ResearchAttempt, ResearchQuery } from './research.ts';

/** Reuse an identified readable record, without rewriting an old evidence snapshot. */
export function existingResearchSource(job: Pick<Job, 'sources'>, query: ResearchQuery): Source | undefined {
  return job.sources.find(source => {
    const item = source.research;
    if (!item) return false;
    if (query.field === 'pmid') return item.kind === 'paper' && item.pmid === query.value && ['abstract', 'fulltext'].includes(source.acquired ?? '');
    if (query.field === 'doi') return item.kind === 'paper' && item.doi?.toLowerCase() === query.value.toLowerCase() && ['abstract', 'fulltext'].includes(source.acquired ?? '');
    if (query.field === 'nct') return item.kind === 'trial' && item.nctIds.some(id => id.toUpperCase() === query.value.toUpperCase());
    return false;
  });
}

/** Older no-new records may represent capacity, reuse or an ambiguous outcome. */
export function attemptStatus(attempt: ResearchAttempt): ResearchAttempt['status'] | 'unknown' {
  if (attempt.status !== 'no-new') return attempt.status;
  if (/容量|范围已满/u.test(attempt.note ?? '')) return 'capacity';
  return attempt.sourceIds.length ? 'duplicate' : 'unknown';
}

export function attemptLabel(attempt: ResearchAttempt): string {
  const labels: Record<ReturnType<typeof attemptStatus>, string> = {
    pending: '查询中', found: '已取得新来源', duplicate: '已入库，复用', empty: '无匹配', failed: '查询失败',
    capacity: '容量已满，未完整保存', partial: '部分来源取得，部分服务失败', 'no-new': '无新增', unknown: '旧记录无新增，原因待核对',
  };
  return labels[attemptStatus(attempt)];
}
