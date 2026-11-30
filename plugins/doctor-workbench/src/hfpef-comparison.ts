import { numericProvenance, relatedCoverageClaims } from './research-outcomes.ts';
import { evidenceRef } from './source-evidence.ts';
import { comparisonEstimate, outcomeNames } from './types.ts';
import type { ClinicalEstimate, EvidenceClaim, EvidenceRef, OutcomeEvidence, Source, TrialComparison } from './types.ts';

const studies = [
  { name: 'STEP-HFpEF', pmid: '37622681', nct: 'NCT04788511', population: '肥胖 HFpEF，无糖尿病' },
  { name: 'STEP-HFpEF DM', pmid: '38587233', nct: 'NCT04916470', population: '肥胖 HFpEF，合并 2 型糖尿病' },
  { name: 'SUMMIT', pmid: '39555826', nct: 'NCT04847557', population: '肥胖 HFpEF' },
] as const;
const measures = ['体重百分比变化 · 52 周', 'KCCQ-CSS · 52 周', '6 分钟步行距离 · 52 周', undefined];
const formatted = (value: string) => value.replace(/-/g, '−');

function estimate(label: string, value: string, lower: string, upper: string, refs: EvidenceRef[]): ClinicalEstimate | null {
  const cell = { label, value: formatted(value), interval: '95% CI ' + formatted(lower) + ' 至 ' + formatted(upper), refs };
  return refs.length && refs.every(ref => ref.location) && numericProvenance(label + ' ' + comparisonEstimate(cell), refs) ? cell : null;
}

function stepComposite(source?: Source): ClinicalEstimate | null {
  if (!source) return null;
  const endPoint = source.text.match(/hierarchical composite end point that included death, heart failure events, and differences in the change in the KCCQ-CSS and 6-minute walk distance/i)?.[0];
  const result = source.text.match(/win ratio(?: for hierarchical composite end point)?,\s*(\d+(?:\.\d+)?)\s*[;\[]\s*95% CI,\s*(\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/i);
  const schedule = source.text.match(/placebo for 52 weeks/i)?.[0];
  if (!endPoint || !result || !schedule) return null;
  const refs = [endPoint, result[0], schedule].flatMap(quote => evidenceRef(source, quote) ?? []);
  if (refs.length !== 3) return null;
  return estimate('分层复合胜比 · 52 周', result[1]!, result[2]!, result[3]!, refs);
}

export function buildTrialComparison(rows: OutcomeEvidence[], sources: Source[]): TrialComparison | undefined {
  if (!rows.length) return undefined;
  const acceptedTrial = studies.map(study => sources.find(source => source.research?.pmid === study.pmid &&
    source.research.nctIds.includes(study.nct) && (source.acquired === 'abstract' || source.acquired === 'fulltext')));
  const pooled = sources.find(source => source.research?.pmid === '38599221' &&
    studies.slice(0, 2).every(study => source.research!.nctIds.includes(study.nct)));
  const noDiabetes = pooled?.text.match(/In STEP-HFpEF, people with diabetes or glycated haemoglobin[^.]{0,95}?were excluded/i)?.[0];
  const columns = studies.map((study, index): TrialComparison['columns'][number] => {
    const result = rows.find(row => row.studyType === study.name + ' 主随机试验' && row.outcome === '症状');
    const methods = result?.refs.find(ref => /randomly assigned|patients with heart failure, an ejection fraction/i.test(ref.quote));
    const excluded = noDiabetes && pooled && evidenceRef(pooled, noDiabetes);
    const claim = (index === 0 && !excluded ? '肥胖 HFpEF' : study.population) + ' · ' + (index === 2 ? '替尔泊肽' : '司美格鲁肽');
    const refs = methods ? [methods, ...(index === 0 && excluded ? [excluded] : [])] : [];
    return { name: study.name, ...(refs.length && numericProvenance(claim, refs) ? { population: { claim, refs } } : {}) };
  });
  const outcomes = outcomeNames.map((outcome, rowIndex) => ({
    outcome, measure: measures[rowIndex],
    cells: studies.map((study, columnIndex): ClinicalEstimate | null => {
      if (rowIndex === 3 && columnIndex < 2) return stepComposite(acceptedTrial[columnIndex]);
      const registry = columnIndex === 2 && (rowIndex === 0 || rowIndex === 2);
      const type = registry ? 'SUMMIT 官方登记结果' : study.name + ' 主随机试验';
      const row = rows.find(item => item.outcome === outcome && item.studyType === type && item.status === '已取得依据');
      const result = row?.finding.match(/([+−-]?\d+(?:\.\d+)?(?: 个百分点| 分| m)?)\s*（95% CI ([+−-]?\d+(?:\.\d+)?)(?: 至 |–)([+−-]?\d+(?:\.\d+)?)）/u);
      if (!row || !result) return null;
      const label = rowIndex === 3 ? '中位 104 周 · 心血管死亡或心衰恶化 HR'
        : !registry ? '组间估计差' : rowIndex === 0 ? '登记最小二乘均值差' : '登记组间中位差';
      const refs = rowIndex === 3 ? row.refs.filter(ref => !/Worsening heart-failure events occurred/i.test(ref.quote)) : row.refs;
      const followUp = rowIndex === 3 && acceptedTrial[columnIndex] && evidenceRef(acceptedTrial[columnIndex]!,
        acceptedTrial[columnIndex]!.text.match(/the median duration of follow-up was 104 weeks/i)?.[0] ?? '');
      return estimate(label, result[1]!, result[2]!, result[3]!, followUp ? [...refs, followUp] : refs);
    }),
  }));
  return outcomes.some(row => row.cells.some(Boolean)) ? { columns, rows: outcomes } : undefined;
}

const unique = (refs: EvidenceRef[]) => [...new Map(refs.map(ref => [ref.sourceId + '\n' + ref.quote, ref])).values()];

export function comparisonOpening(lead: EvidenceClaim[], comparison: TrialComparison, sources: Source[]): EvidenceClaim[] {
  const results = comparison.rows.slice(0, 3);
  const benefitRefs = unique(results.flatMap(row => row.cells.flatMap(cell => cell?.refs ?? [])));
  const symptomIds = comparison.rows[1]?.cells.map(cell => cell?.refs[0]?.sourceId) ?? [];
  const diabetesScope = comparison.columns[0]?.population?.claim.includes('无糖尿病');
  const benefits = lead.find(row => row.claim.length <= 120 && /肥胖/u.test(row.claim) && /HFpEF|射血分数保留/u.test(row.claim) &&
    /体重|减重/u.test(row.claim) && /症状|健康状态/u.test(row.claim) && /步行|运动/u.test(row.claim) &&
    symptomIds.slice(0, 2).every(id => id && row.refs.some(ref => ref.sourceId === id)) &&
    (!/替尔泊肽|SUMMIT/u.test(row.claim) || row.refs.some(ref => ref.sourceId === symptomIds[2])) &&
    (!diabetesScope || /(?:无|不合并)糖尿病/u.test(row.claim) && /合并\s*2\s*型糖尿病/u.test(row.claim)) &&
    !/(?:\bHR\b|95%|个百分点|mmHg|\d+\s*(?:分|米)|心血管|死亡|事件)/iu.test(row.claim));
  const root = benefits ?? (results.length === 3 && results.every(row => row.cells.every(Boolean)) ? {
    claim: '在肥胖合并射血分数保留型心力衰竭（HFpEF）的人群中，司美格鲁肽和替尔泊肽在各自的安慰剂对照试验中均改善了体重、心衰症状和步行能力。' +
      (diabetesScope ? '司美格鲁肽的证据涵盖无糖尿病及合并 2 型糖尿病的患者。' : ''),
    refs: unique([...benefitRefs, ...comparison.columns.flatMap(column => column.population?.refs ?? [])]),
  } : lead[0]);
  const summit = comparison.rows[3]?.cells[2];
  const death = sources.find(source => source.id === summit?.refs[0]?.sourceId);
  const components = death?.text.match(/Worsening heart-failure events occurred in 29 patients[\s\S]{0,370}?1\.58; 95% CI, 0\.52 to 4\.83/i)?.[0];
  const boundary = summit && death && components && evidenceRef(death, components);
  const events = boundary && { claim: 'SUMMIT 观察到心血管死亡或心衰恶化的复合风险下降，获益主要体现在心衰恶化。单项心血管死亡的估计仍不精确。', refs: [summit.refs[0]!, boundary] };
  const cameo = sources.find(source => source.research?.pmid === '43000472' && source.acquired === 'abstract');
  const mechanism = relatedCoverageClaims(cameo ? [cameo] : [], new Set())[0];
  const interval = cameo?.text.match(/After 52 weeks, the mean change in PAWP during exercise[\s\S]{1,590}?estimated difference, [-−]10\.6 mmHg; 95% CI: [-−]13\.3 to [-−]8\.0/i)?.[0];
  const exercise = cameo && interval ? evidenceRef(cameo, interval) : undefined;
  const explanation = mechanism && (exercise?.location ? {
    claim: 'CAMEO-SEMA 的机制随机试验中，52 周低强度运动的肺动脉楔压组间差为 −10.6 mmHg（95% CI −13.3 至 −8.0）。这为症状改善提供了充盈压方面的线索。',
    refs: [...mechanism.refs, exercise],
  } : { claim: 'CAMEO-SEMA 的机制随机试验观察到司美格鲁肽降低低强度运动时的肺动脉楔压。', refs: mechanism.refs });
  return [root, events, explanation].flatMap(row => row && numericProvenance(row.claim, row.refs) ? [row] : []);
}
