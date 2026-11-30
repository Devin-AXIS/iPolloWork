import { empaOverallChronicSlope } from './ckd-coverage.ts';
import { checkedCoverageField } from './research-coverage-audit.ts';
import { indexedDate } from './research-reading.ts';
import { auxiliaryTrialReport } from './research-recall.ts';
import { permitsSecondaryReport, trialGapLabel, trialOutcomeRules, type TrialGap } from './research-gap-trial-targets.ts';
import type { ResearchQuery } from './research.ts';
import { evidenceRef } from './source-evidence.ts';
import type { Job, Source } from './types.ts';

type Candidate = Omit<Source, 'id'>;

export function dateInTask(source: Pick<Source, 'research'>, job: Job): boolean {
  const sop = job.researchSop;
  if (!sop) return false;
  const period = sop.card?.period ?? '';
  const dates = [...new Set(period.match(/\d{4}-\d{2}-\d{2}/gu) ?? [])].sort();
  const planned = sop.plan?.flatMap(plan => plan.queries).find(query => query.from && query.to);
  const end = dates.length === 2 ? dates[1] : planned?.to ?? (dates.length === 1 && /建库至|截至|截止|through|up to/iu.test(period) ? dates[0] : undefined);
  const start = dates.length === 2 ? dates[0] : planned?.from;
  const meta = source.research;
  const date = indexedDate(meta?.onlinePublicationDate ?? meta?.publicationDate ?? meta?.issuePublicationDate ?? meta?.year);
  if (!end || !date || dates.length > 2) return false;
  const publishedFrom = date.length === 4 ? date + '-01-01' : date.length === 7 ? date + '-01' : date;
  const publishedThrough = date.length === 4 ? date + '-12-31' : date.length === 7 ?
    new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5)), 0)).toISOString().slice(0, 10) : date;
  return (!start || publishedFrom >= start) && publishedThrough <= end;
}

export function trialGapQuery(gap: TrialGap): ResearchQuery {
  return { field: 'literature', value: '"' + gap.nctId + '" AND ' + trialOutcomeRules[gap.outcome].search };
}

function mortalityFinding(source: Source, label: string) {
  const methods = source.text.match(/Perioperative mortality was defined as death from any cause within 30 days and 90 days of surgical intervention[^.\n]{0,120}\./iu)?.[0];
  const results = /patients died by 30 days, [a-z\d]+ \(([\d.·]+%)\) after lobar resection and [a-z\d]+ \(([\d.·]+%)\) after sublobar resection; by 90 days, [^;\n]{1,70}patients had died, [a-z\d]+ \(([\d.·]+%)\) after lobar resection and [a-z\d]+ \(([\d.·]+%)\) after sublobar resection/iu.exec(source.text);
  if (!methods || !results || !/\bpost[- ]hoc\b/iu.test(source.name)) return;
  const [lobar30, sublobar30, lobar90, sublobar90] = results.slice(1, 5).map(value => value.replace('·', '.'));
  const references = [evidenceRef(source, methods), evidenceRef(source, results[0])];
  if (references.some(ref => !ref?.location)) return;
  return checkedCoverageField(label, `围术期事后分析显示，术后30天全因死亡率在亚肺叶切除组和肺叶切除组分别为${sublobar30}和${lobar30}，术后90天分别为${sublobar90}和${lobar90}。`, references.map(ref => ref!));
}

export function trialGapFinding(job: Job, gap: TrialGap, source: Candidate, id: string) {
  const paper = { ...source, id };
  const pmid = paper.research?.pmid;
  const excluded = job.researchSop?.screening?.some(row => row.decision === '排除' && job.sources.some(item => item.id === row.sourceId && item.research?.pmid === pmid));
  const explicitlyExcluded = job.researchSop?.question.split(/[。；;\n]/u).some(text => /排除|不纳入|不使用|不看/u.test(text) &&
    Boolean(pmid && text.includes(pmid) || /事后分析|次要分析|二次分析|随访报告/iu.test(text)));
  if (!permitsSecondaryReport(job) || excluded || explicitlyExcluded || !pmid || !/^\d{1,9}$/u.test(pmid) ||
      paper.research?.kind !== 'paper' || paper.acquired !== 'abstract' || paper.literatureDocument ||
      paper.research.nctIds.length !== 1 || paper.research.nctIds[0] !== gap.nctId || !dateInTask(paper, job) ||
      !auxiliaryTrialReport(paper) || /\bmeta[- ]analysis|systematic review|pooled analysis\b/iu.test(paper.name)) return;
  const label = trialGapLabel(gap);
  const result = gap.outcome === 'perioperative-mortality' ? mortalityFinding(paper, label) : empaOverallChronicSlope(paper);
  return result?.status === '已核对' ? { ...result, label } : undefined;
}
