import type { ResearchMilestone } from './research-reading.ts';
import type { Job, LiteratureSearch } from './types.ts';

export function literatureServiceLabel(service: LiteratureSearch['services'][number]): string {
  const status: Record<string, string> = { ok: '成功', partial: '题录或部分摘要', timeout: '超时', unavailable: '不可用',
    'rate-limit': '限流', invalid: '查询无效', 'not-run': '未运行' };
  const steps = service.steps?.filter(row => row.attempt > 1 || row.status !== 'ok').map(row =>
    `${row.stage} 第${row.attempt}次${status[row.status] ?? row.status}`);
  return [service.name + ' ' + (status[service.status] ?? service.status),
    service.hitCount === undefined ? '' : '命中 ' + service.hitCount,
    service.returned === undefined ? '' : '返回 ' + service.returned + ' 条记录',
    service.abstracts === undefined ? '' : '含摘要 ' + service.abstracts + ' 条', ...(steps ?? [])].filter(Boolean).join(' · ');
}

export function currentLiteratureTraces(job: Job) {
  const searches = job.researchSop?.searches ?? [];
  return (job.researchAttempts ?? []).flatMap(attempt => attempt.searchTrace && searches.some(row =>
    row.query.field === attempt.field && row.query.value === attempt.value &&
    (!('from' in row.query) || row.query.from === attempt.from && row.query.to === attempt.to)) ? [attempt.searchTrace] : []);
}

export function milestoneDateLabel(row: Pick<ResearchMilestone, 'date' | 'dateKind' | 'issueDate'>): string {
  const issue = row.issueDate && row.dateKind === '线上首发' && row.issueDate < row.date &&
    row.issueDate === row.date.slice(0, 7) + '-01' ? row.issueDate.slice(0, 7) : row.issueDate;
  return [row.dateKind ? row.dateKind + ' ' + row.date : row.date,
    issue && issue !== row.date ? '正式刊期 ' + issue : undefined].filter(Boolean).join(' · ');
}

export function researchSearchSummary(job: Job, compact = false): string {
  const sop = job.researchSop;
  if (!sop?.card || !sop.searches?.length) return '';
  const traces = currentLiteratureTraces(job);
  const dates = [...new Set(traces.map(trace => {
    const date = new Date(trace.searchedAt);
    return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(date) : '';
  }).filter(Boolean))].sort();
  const datesLabel = dates.length > 1 ? dates[0] + ' 至 ' + dates.at(-1) : dates[0];
  const services = [...new Set(traces.flatMap(trace => trace.services.filter(row => row.status !== 'not-run').map(row => row.name)))];
  if (sop.searches.some(row => row.query.field === 'nct' || row.query.field === 'trial' || row.query.field === 'registry-results')) services.push('ClinicalTrials.gov');
  if (sop.searches.some(row => row.query.field === 'trial-original')) services.push('试验研究组及公开原件');
  if (sop.searches.some(row => row.query.field === 'official-china' || row.query.field === 'official-international')) services.push('指南发布方及官方入口');
  const screening = sop.screening?.length ? '筛选 ' + sop.screening.length + ' 条来源记录，纳入 ' + sop.screening.filter(row => row.decision === '纳入').length + ' 条。' : '';
  if (compact) return (datesLabel ? '检索日期 ' + datesLabel + '（北京时间）。' : '') +
    (services.length ? '查询 ' + services.join('、') + '。' : '') + screening + '发表范围和筛选条件见依据档案。';
  const followUp = sop.fullTextTargets?.length ? '按纳入条件逐篇筛选，针对关键结局和缺失字段补查原始材料。' : '按任务卡纳入条件逐篇筛选。';
  const outages = [...new Set(traces.flatMap(trace => trace.services.filter(row => row.status !== 'ok' && row.status !== 'not-run').map(row => row.name)))];
  return (datesLabel ? '文献数据库检索日期 ' + datesLabel + '（北京时间）。' : '') +
    (services.length ? '本轮查询 ' + services.join('、') + '。' : '') +
    '发表范围 ' + sop.card.period.replace(/[。.]$/u, '') + '。' + sop.card.languages.replace(/[。.]$/u, '') + '。' + screening + followUp +
    (outages.length ? outages.join('、') + '有查询部分完成或失败，已取得材料继续用于筛选。' : '') +
    '分层检索式、服务返回情况及资料缺口见依据档案。';
}
