import { hfpefSynthesis } from './hfpef-synthesis.ts';
import { citationQuantityTokens, quantityTokens, unmatchedConfidenceIntervals } from './quantity-match.ts';
import { evidenceRef } from './source-evidence.ts';
import { summitSecondaryRows } from './summit-results.ts';
import { outcomeNames } from './types.ts';
import type { EvidenceRef, Job, OutcomeEvidence, Source } from './types.ts';
import type { OutcomeCoverage } from './research-coverage.ts';

export { coverageStatus } from './research-coverage.ts';
export type { OutcomeCoverage, OutcomeCoverageField } from './research-coverage.ts';
export const outcomePatterns = [/体重|weight/i, /症状|健康状态|生活质量|KCCQ/i, /运动|步行|walking|exercise/i, /心血管|心衰事件|住院|死亡|mortality|cardiovascular/i];
const eventFreeSurvival = /无事件生存|\bevent[-\s‐‑–]+free survival\b|\bEFS\b/iu;
const overallSurvival = /总生存|总体生存|\boverall survival\b|\bOS\b/iu;
const diabetes = /糖尿病|\bdiabet\w*\b/iu;
const diabetesStrata = /(?:with|without) (?:type 2 )?diabetes[^.]{0,180}(?:with|without) (?:type 2 )?diabetes|(?:by|according to) (?:baseline )?diabetes status|按糖尿病状态|有无糖尿病/iu;
const effectModification = /交互|效应修饰|疗效修饰|\binteraction\b|\beffect modification\b/iu;
const estimates = /\bhazard ratio\b|\bHR\b|风险比|\d[.·]?\d*\s*%|\d[.·]?\d*\s*(?:months|个月)/iu;

export function specificOutcome(question: string): 'efs' | 'diabetes-interaction' | undefined {
  const label = question.split(/[：:]/u)[0]!;
  if (eventFreeSurvival.test(label) && !overallSurvival.test(label)) return 'efs';
  if (/^(?:生存结局|生存|survival outcomes?)$/iu.test(label.trim()) &&
      eventFreeSurvival.test(question) && !overallSurvival.test(question)) return 'efs';
  if (diabetes.test(label) && effectModification.test(label)) return 'diabetes-interaction';
  if (/^(?:亚组(?:效应|分析|差异|结果)?|效应修饰|异质性|subgroup(?: effects?| analysis)?)$/iu.test(label.trim()) &&
      diabetes.test(question) && effectModification.test(question)) return 'diabetes-interaction';
}

function outcomeResult(topic: NonNullable<ReturnType<typeof specificOutcome>>, quote: string): boolean {
  if (topic === 'efs') return eventFreeSurvival.test(quote) && estimates.test(quote) && !overallSurvival.test(quote);
  return diabetesStrata.test(quote) && /\bp[\s_]*(?:for\s+)?interaction\s*[:=<≤>]\s*\d|交互(?:作用|检验)?\s*[pP]\s*[:=<≤>]\s*\d/iu.test(quote);
}

export function fitsOutcome(question: string, answer: string, refs: EvidenceRef[]): boolean {
  const topic = specificOutcome(question);
  if (!topic) return true;
  const directlyAnswers = topic === 'efs' ? eventFreeSurvival.test(answer) && estimates.test(answer)
    : diabetes.test(answer) && effectModification.test(answer) && /\bP\s*[:=<≤>]\s*\d/iu.test(answer);
  return directlyAnswers && refs.some(ref => outcomeResult(topic, ref.quote));
}

export function numericProvenance(claim: string, refs: EvidenceRef[]): boolean {
  const available = new Set(refs.flatMap(citationQuantityTokens));
  return quantityTokens(claim, true).every(value => available.has(value)) && !unmatchedConfidenceIntervals(claim, refs).length;
}

const supportingPapers: Record<string, { scope: string; anchor: RegExp }> = {
  '39993464': { scope: '间接综述。涵盖射血分数轻度降低或保留的人群，并允许纳入双靶点药物。', anchor: /Studies evaluating GLP-1RA in combination with glucose-dependent insulinotropic polypeptide \(GIP\) were also included/i },
  '41745350': { scope: '间接综述。限定 HFpEF，整体汇总仍不能代表全部符合肥胖阈值的人群。', anchor: /six randomized controlled trials with 5564 total participants[^.]*?patients with HFpEF/i },
  '41906074': { scope: '相关综述。纳入肥胖相关 HFpEF 的试验，并包含 SELECT 的 HFpEF 亚组；首次住院与较宽心衰事件分别分析。', anchor: /Four trials \(n\s*=\s*4,149\) met criteria\. Two trials contributed adjudicated first heart failure hospitalization/i },
  '40937512': { scope: '直接相关的综述。针对肥胖合并 HFpEF 的随机试验，注意所含药物与原试验重叠。', anchor: /We performed a meta-analysis of randomised controlled trials \(RCTs\) assessing GLP-1 RAs in obese patients with HFpEF\./i },
  '41173128': { scope: '混合设计综述。合并了随机试验与匹配队列，不能将总体效应直接当作随机证据。', anchor: /Five studies \(4 RCTs, 1 propensity-matched cohort\) comprising 5,561 patients met inclusion criteria/i },
  '38599221': { scope: '预设合并分析。两项 STEP 的原始受试者，不计作新增随机试验。', anchor: /We conducted a prespecified pooled analysis of individual patient data from STEP-HFpEF and STEP-HFpEF DM/i },
  '39222642': { scope: '事后合并分析。含研究者报告的 HFpEF，且与 STEP 和 SELECT 原始报告共享受试者。', anchor: /We conducted a post-hoc pooled, participant-level analysis of four randomised, placebo-controlled trials \(SELECT, FLOW, STEP-HFpEF, and STEP-HFpEF DM\)/i },
  '43000472': { scope: '机制随机试验。运动充盈压用于解释生理效应，不能替代心衰住院或死亡。', anchor: /in this double-blind, placebo-controlled trial, we randomly assigned[^.]*?with HFpEF and obesity to semaglutide/i },
  '39181597': { scope: 'SELECT 的预设心衰亚组。人群和病史定义与专门的肥胖 HFpEF 试验有差别。', anchor: /prespecified analysis of the effect of once-weekly subcutaneous semaglutide[^.]{0,180}on ischaemic and heart failure cardiovascular outcomes/i },
  '40886075': { scope: '观察性目标试验模拟。可讨论外部一致性，不能据此断定两药优效或等效。', anchor: /Five cohort studies using national US health care claims data[^.]*?\.\s+Two cohort studies emulated the STEP-HFpEF DM/i },
};

export function hfpefSupportingEvidence(source: Source) {
  const entry = supportingPapers[source.research?.pmid ?? ''];
  if (!entry || !['abstract', 'fulltext'].includes(source.acquired ?? '')) return;
  const quote = source.text.match(entry.anchor)?.[0];
  const ref = quote && evidenceRef(source, quote);
  if (ref && ref.location) return { scope: entry.scope, ref };
}

const reviewExplanations = [
  { pmid: '39993464', claim: 'Waqas 等比较心血管死亡和心衰恶化的复合结局，纳入范围涵盖射血分数轻度降低或保留，也允许双靶点干预。',
    results: /The analyzed outcomes included cardiovascular \(CV\) death, worsening HF events and their composite/i },
  { pmid: '41745350', claim: 'Behers 等限定 HFpEF 人群，整体心血管死亡与心衰恶化均未达显著，排除艾塞那肽后的心衰事件获益来自敏感性分析。',
    results: /Overall, no significant effect was noted[^.]{0,360}?worsening heart failure \(HF\) events[^.]{0,200}\.\s*[\s\S]{0,500}?sensitivity analyses excluding older-generation agents \(exenatide\) revealed a significant[^.]{0,170}?reduction in HF events/i },
  { pmid: '40937512', claim: 'Talavera 等聚焦肥胖合并 HFpEF 的随机试验，摘要报告心衰事件减少，单项心血管死亡的差异仍不明确。',
    results: /There was no difference between groups regarding cardiovascular mortality[\s\S]{0,470}?reduced heart failure events/i },
] as const;

export function reviewCoverageClaims(sources: Source[], alreadyCited: Set<string>): { claim: string; refs: EvidenceRef[] }[] {
  const additional: { claim: string; refs: EvidenceRef[] }[] = [];
  for (const item of reviewExplanations) {
    if (alreadyCited.size + additional.length >= 2) break;
    if (alreadyCited.has(item.pmid)) continue;
    for (const source of sources.filter(row => row.research?.pmid === item.pmid && !row.literatureDocument?.file)) {
      const scope = hfpefSupportingEvidence(source)?.ref;
      const result = source.text.match(item.results)?.[0];
      const ref = result && result.length <= 650 ? evidenceRef(source, result) : undefined;
      const title = evidenceRef(source, source.name);
      if (!scope || !ref?.location || !title?.location) continue;
      additional.push({ claim: item.claim, refs: [title, scope, ref] });
      break;
    }
  }
  return additional;
}

const relatedFindings = [
  { pmid: '43000472', claim: 'CAMEO-SEMA 在低强度运动下观察到更明显的肺动脉楔压下降，司美格鲁肽与安慰剂的估计差为 −10.6 mmHg。这项机制研究回答的是充盈压变化。',
    results: [/change in invasively measured pulmonary artery wedge pressure \(PAWP\)[^.]*during low-intensity exercise/i, /estimated difference, [-−]10\.6 mmHg; 95% CI: [-−]13\.3 to [-−]8\.0/i] },
  { pmid: '39181597', claim: 'SELECT 的预设分析在动脉粥样硬化性心血管病且超重或肥胖的人群中观察到心衰复合结局获益。这里的入选人群宽于专门的肥胖 HFpEF 试验。',
    results: [/In patients with atherosclerotic cardiovascular \w+ and overweight or obesity[^.]{0,280}composite heart failure endpoints compared with placebo[^.]{0,160}/i] },
  { pmid: '40886075', claim: '理赔数据中的目标试验模拟发现，两药使用者相较西格列汀使用者的主要终点风险更低。观察关联仍受研究设计与人群差异约束。',
    results: [/Initiators of semaglutide[^.]{0,10}0\.58[\s\S]{0,240}?had substantially lower risk of the primary end point compared with sitagliptin/i] },
] as const;

export function relatedCoverageClaims(sources: Source[], alreadyCited: Set<string>): { claim: string; refs: EvidenceRef[] }[] {
  return relatedFindings.flatMap(item => {
    if (alreadyCited.has(item.pmid)) return [];
    const source = sources.find(row => row.research?.pmid === item.pmid && hfpefSupportingEvidence(row));
    if (!source) return [];
    const context = hfpefSupportingEvidence(source)!.ref;
    const refs = item.results.map(pattern => {
      const quote = source.text.match(pattern)?.[0];
      return quote && evidenceRef(source, quote);
    });
    if (!refs.every((ref): ref is EvidenceRef => Boolean(ref && ref.location)) || !numericProvenance(item.claim, refs)) return [];
    return [{ claim: item.claim, refs: [context, ...refs] }];
  });
}

export function hfpefOutcomeRows(job: Job, sources: Source[]): OutcomeEvidence[] {
  const synthesis = hfpefSynthesis({ ...job, sources });
  const rows = synthesis?.outcomes ?? [];
  return [...rows, ...summitSecondaryRows(sources, rows)].filter(row => row.status === '已取得依据' &&
    row.refs.length && row.refs.every(ref => ref.location?.snapshotSha256 === sources.find(source => source.id === ref.sourceId)?.sha256) &&
    numericProvenance(row.finding, row.refs));
}

export function fourOutcomeQuestions(questions: string[]): string[] {
  const details = ['体重变化与组间差', '心衰相关症状及健康状态', '步行距离与功能', '复合事件及其组成和单项死亡'];
  const label = (question: string) => question.split(/[：:]/)[0]!;
  const first = outcomeNames.map((name, index) => {
    const candidate = questions.find(q => outcomePatterns[index]!.test(label(q)) &&
      outcomePatterns.filter(pattern => pattern.test(label(q))).length === 1);
    const detail = candidate?.split(/[：:]/).slice(1).join('：');
    return name + '：' + (detail || details[index]);
  });
  return [...first, ...questions.filter(q => !outcomePatterns.some(pattern => pattern.test(label(q))))].slice(0, 10);
}

export function coveredByRows(rows: OutcomeEvidence[], question: string, index: number): OutcomeCoverage | undefined {
  const outcome = outcomeNames[index];
  const matches = rows.filter(row => row.outcome === outcome);
  if (!matches.length) return undefined;
  const weight = '两项 STEP 的人群设定不同，组间估计量适用于各自的试验条件。';
  const boundary = [
    weight + ' SUMMIT 次要终点用官方结果表的估计量。',
    '症状和活动受限由患者报告的 KCCQ-CSS 衡量，结论以各试验的比较时点为准。',
    '步行距离是功能结局，应结合入组人群和次要终点层级解读。',
    '替尔泊肽为双靶点药物，复合终点应与单项心血管死亡分别解读。',
  ][index]!;
  const refs = [...new Map(matches.flatMap(row => row.refs).map(ref => [ref.sourceId + '\n' + ref.quote, ref])).values()];
  const answer = matches.map(row => row.studyType.replace(' 主随机试验', '') + ' ' + row.finding).join(' ');
  return { question, answer, boundary, refs, status: '已回答' };
}

export function resultPassages(source: Source, question: string): EvidenceRef[] {
  if (source.research?.kind !== 'paper' || !['fulltext', 'abstract'].includes(source.acquired ?? '')) return [];
  const label = question.split(/[：:]/)[0]!;
  const topic = specificOutcome(question);
  const index = outcomePatterns.findIndex(pattern => pattern.test(label));
  const thoracic = /肺功能|肺通气|pulmonary function/i.test(label) ? /\b(?:FEV|FVC|DLCO)|forced expiratory volume/i
    : /生存|survival/i.test(label) ? /overall survival|disease-free survival|relapse-free survival/i
      : /复发|recurrence/i.test(label) ? /(?:local|locoregional|distant) (?:relapse|recurrence)/i
        : /手术安全|围术期|术后并发症/i.test(label) ? /postoperative (?:complications|morbidity)|(?:30|90)-day mortality/i : undefined;
  const pattern = thoracic ?? (index >= 0 ? [
    /body weight|weight loss|体重/i, /symptoms|health status|KCCQ|生活质量|症状/i,
    /walk distance|exercise capacity|运动耐|步行距离/i, /hazard ratio|all.cause|worsening heart failure|events?|住院|死亡/i,
  ][index]! : /肾|SGLT2|renal|kidney/i.test(label) ? /kidney|renal|eGFR|hazard ratio|glomerular|serious adverse/i : undefined);
  if (!topic && !pattern) return [];
  const body = source.acquired === 'abstract' ? source.text.split(/\b(?:RESULTS?|FINDINGS)\s*[:：]\s*/i)[1]?.split(/\b(?:CONCLUSIONS?|INTERPRETATION|DISCUSSION|FUNDING)\s*[:：]/i)[0] : undefined;
  const passages = body?.split(/(?<=[.!?])\s+(?=[A-Z0-9])|\n+/u) ??
    (source.evidence?.blocks ?? []).filter(block => block.tableRow || /results|结果/i.test(block.heading ?? '')).map(block => block.text);
  const candidates = topic === 'efs' ? passages.flatMap(line => line.split(/;\s+(?=[^;]{0,25}(?:overall survival|OS)\b)/iu)) : passages;
  return candidates.filter(line => line.length >= 30 && line.length <= 650 && (topic ? outcomeResult(topic, line) : pattern!.test(line)))
    .slice(0, 3).flatMap(line => {
      const ref = evidenceRef(source, line.trim());
      return ref?.location ? [ref] : [];
    });
}
