import { coverageStatus, type OutcomeCoverage } from './research-coverage.ts';
import { primaryTrialCandidate } from './research-recall.ts';
import type { Job } from './types.ts';

export type TrialOutcome = 'perioperative-mortality' | 'chronic-egfr-slope';
export type TrialGap = { nctId: string; outcome: TrialOutcome };

export const trialOutcomeRules = {
  'perioperative-mortality': {
    label: '术后30天和90天全因死亡率',
    needs: '核对该试验随机组术后30天和90天全因死亡的比例及报告口径。',
    study: /lobectomy|lobar resection|segmentectomy|lung.{0,35}resection/iu,
    topic: /手术安全|围(?:手术|术)期|术后.{0,16}(?:死亡|并发症)/u,
    search: '(perioperative OR postoperative) AND (mortality OR death)',
  },
  'chronic-egfr-slope': {
    label: '总体慢性 eGFR 斜率',
    needs: '核对该试验总体慢性 eGFR 斜率、随机组、起算时点及统计单位。',
    study: /kidney|renal|\bCKD\b/iu,
    topic: /(?:慢性[^。]{0,12}(?:eGFR\s*)?斜率|eGFR[^。]{0,20}斜率)/iu,
    search: '("chronic slope" OR "eGFR slope") AND (progression OR slope)',
  },
} as const;

export const trialGapLabel = (gap: TrialGap) => gap.nctId + ' · ' + trialOutcomeRules[gap.outcome].label;

export function permitsSecondaryReport(job: Job): boolean {
  const intent = job.researchSop?.intent;
  return !intent?.chinaOnly && !intent?.primaryTrialReportsOnly && (!intent || ['all', 'trials'].includes(intent.scope));
}

export function trialGaps(job: Job, row: OutcomeCoverage): { trial: TrialGap; sourceIds: string[] }[] {
  if (coverageStatus(row) === '完整回答' || !permitsSecondaryReport(job) || job.researchSop?.intent?.reportLayout) return [];
  const question = row.question;
  const outcome: TrialOutcome | undefined = trialOutcomeRules['perioperative-mortality'].topic.test(question) && /死亡/u.test(question)
    ? 'perioperative-mortality'
    : trialOutcomeRules['chronic-egfr-slope'].topic.test(question) && /慢性/u.test(question) &&
      (/总体|整体|全体/u.test(question) || !/亚组|糖尿病|蛋白尿分层/u.test(question)) ? 'chronic-egfr-slope' : undefined;
  if (!outcome) return [];
  const selected = new Set(job.researchSop?.screening?.filter(row => row.decision === '纳入').map(row => row.sourceId));
  const trials = new Map<string, string[]>();
  for (const source of job.sources) {
    if (!selected.has(source.id) || source.literatureDocument || !primaryTrialCandidate(source) ||
        !trialOutcomeRules[outcome].study.test(source.name)) continue;
    const nctId = source.research?.nctIds.length === 1 ? source.research.nctIds[0] : undefined;
    if (!nctId || !/^NCT\d{8}$/u.test(nctId)) continue;
    trials.set(nctId, [...(trials.get(nctId) ?? []), source.id]);
  }
  return [...trials].slice(0, 3).flatMap(([nctId, sourceIds]) => {
    const trial = { nctId, outcome };
    const already = row.fields?.some(field => field.status === '已核对' && (field.label === trialGapLabel(trial) ||
      outcome === 'chronic-egfr-slope' && /总体慢性斜率/u.test(field.label) && field.refs.some(ref =>
        job.sources.find(source => source.id === ref.sourceId)?.research?.nctIds.includes(nctId))));
    return already ? [] : [{ trial, sourceIds }];
  });
}
