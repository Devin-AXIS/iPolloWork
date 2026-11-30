import { digest } from './materials.ts';
import { publicBytes } from './public-sources.ts';
import { blockText, evidenceRef } from './source-evidence.ts';
import type { OutcomeEvidence, Source } from './types.ts';

export const summitNct = 'NCT04847557';
const resultsPage = `https://clinicaltrials.gov/study/${summitNct}?tab=results`;
const endpoint = new URL(`https://clinicaltrials.gov/api/v2/studies/${summitNct}`);
endpoint.searchParams.set('fields', 'NCTId,BriefTitle,OutcomeMeasuresModule');
const measures = [
  { outcome: '体重', title: 'Percent Change From Baseline in Body Weight', unit: 'percentage points', estimate: 'LS Mean Difference', label: '体重百分比变化的组间差', chineseUnit: '个百分点' },
  { outcome: '运动能力', title: 'Change From Baseline in Exercise Capacity as Measured by 6-Minute Walk Distance (6MWD)', unit: 'm', estimate: 'Median Difference (Net)', label: '6 分钟步行距离组间中位差', chineseUnit: 'm' },
] as const;

interface RegistryOutcome {
  title?: string;
  type?: string;
  timeFrame?: string;
  reportingStatus?: string;
  groups?: { id: string; title: string }[];
  analyses?: { groupIds?: string[]; paramType?: string; paramValue?: string; ciPctValue?: string; ciLowerLimit?: string; ciUpperLimit?: string }[];
}

export async function readSummitResults(signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<Omit<Source, 'id'>> {
  const data = await publicBytes(endpoint.href, signal, fetcher, { approve: input => {
    const url = new URL(input);
    if (url.href !== endpoint.href || url.username || url.password) throw Error('SUMMIT 登记结果地址发生变化');
    return url;
  }, accept: 'application/json', timeoutMs: 12_000 });
  if (data.status !== 200) throw Error('未能打开 SUMMIT 官方登记结果');
  const body = JSON.parse(new TextDecoder().decode(data.bytes)) as {
    protocolSection?: { identificationModule?: { nctId?: string; briefTitle?: string } };
    resultsSection?: { outcomeMeasuresModule?: { outcomeMeasures?: RegistryOutcome[] } };
  };
  const study = body.protocolSection?.identificationModule;
  if (study?.nctId !== summitNct || !study.briefTitle?.includes('SUMMIT Trial')) throw Error('SUMMIT 登记身份不符');
  const bodyOutcomes = body.resultsSection?.outcomeMeasuresModule?.outcomeMeasures ?? [];
  const blocks = measures.flatMap((measure, index) => {
    const row = bodyOutcomes.find(item => item.title === measure.title && item.timeFrame === 'Baseline, Week 52' && item.type === 'SECONDARY' && item.reportingStatus === 'POSTED');
    const active = row?.groups?.find(group => group.title === 'Tirzepatide - MTD');
    const placebo = row?.groups?.find(group => group.title === 'Placebo');
    if (!active || !placebo) return [];
    const estimate = row?.analyses?.find(item => item.groupIds?.join(',') === `${active.id},${placebo.id}` && item.paramType === measure.estimate && item.ciPctValue === '95');
    const [value, lower, upper] = [estimate?.paramValue, estimate?.ciLowerLimit, estimate?.ciUpperLimit];
    if (!value || !lower || !upper || ![value, lower, upper].every(number => /^[-+]?\d+(?:\.\d+)?$/.test(number)) || +lower > +value || +upper < +value) return [];
    return [{ id: 'b' + (index + 1), paragraph: index + 1, heading: 'Posted secondary outcome measures',
      table: 'Outcome Measures', tableRow: bodyOutcomes.indexOf(row!) + 1,
      text: `${measure.title} · ${row!.timeFrame} · Tirzepatide - MTD vs Placebo · ${measure.estimate}: ${value} ${measure.unit} (95% CI ${lower} to ${upper})` }];
  });
  if (!blocks.length) throw Error('登记结果中没有可定位的 SUMMIT 次要终点数值');
  const name = 'SUMMIT · ClinicalTrials.gov 已发布次要结局结果';
  const header = { id: 'b0', paragraph: 0, text: `${name} · ${summitNct}\n根据官方结果表字段转录，组别及估计量沿用原登记。` };
  const text = blockText([header, ...blocks]);
  return { name, url: resultsPage, text, sha256: digest(text), acquired: 'results', retrievedAt: new Date().toISOString(),
    evidence: { publisher: 'ClinicalTrials.gov · 研究申办方提交的结果', region: '美国', currentness: 'unconfirmed', originalSha256: digest(new TextDecoder().decode(data.bytes)), selection: 'excerpts', blocks: [header, ...blocks] } };
}

export function summitSecondaryRows(sources: Source[], trialRows: OutcomeEvidence[]): OutcomeEvidence[] {
  const trial = trialRows.find(row => row.studyType === 'SUMMIT 主随机试验');
  const source = sources.find(row => row.url === resultsPage && row.acquired === 'results');
  if (!trial || !source) return [];
  return measures.flatMap(measure => {
    const block = source.evidence?.blocks.find(item => item.text.startsWith(measure.title + ' · '));
    const quote = block?.text.match(/: ([-+]?\d+(?:\.\d+)?) .*?\(95% CI ([-+]?\d+(?:\.\d+)?) to ([-+]?\d+(?:\.\d+)?)\)$/);
    const ref = quote && evidenceRef(source, block!.text);
    if (!ref?.location || !quote) return [];
    const [, value, lower, upper] = quote;
    return [{ outcome: measure.outcome, status: '已取得依据', studyType: 'SUMMIT 官方登记结果', population: trial.population,
      followUp: '52 周，替尔泊肽对安慰剂', refs: [ref],
      finding: `第 52 周次要终点，${measure.label} ${value} ${measure.chineseUnit}（95% CI ${lower} 至 ${upper}）。` }];
  });
}
