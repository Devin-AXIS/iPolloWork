import { confidenceMethodSentences, registryWeightResponse } from './quantity-match.ts';
import { hfpefSupportingEvidence, numericProvenance, specificOutcome } from './research-outcomes.ts';
import { evidenceRef } from './source-evidence.ts';
import type { EvidenceClaim, EvidenceRef, Source } from './types.ts';

const paper = (sources: Source[], pmid: string) => sources.find(source => source.research?.pmid === pmid &&
  !source.literatureDocument && (source.acquired === 'abstract' || source.acquired === 'fulltext'));

function passage(source: Source | undefined, pattern: RegExp): EvidenceRef | undefined {
  const quote = source?.text.match(pattern)?.[0];
  if (source && quote && quote.length <= 650) return evidenceRef(source, quote);
}

function supported(claim: string, evidence: (EvidenceRef | undefined)[]): EvidenceClaim[] {
  return evidence.length && evidence.every((ref): ref is EvidenceRef => Boolean(ref?.location)) && numericProvenance(claim, evidence)
    ? [{ claim, refs: evidence }] : [];
}

export function dapaWithoutDiabetes(sources: Source[]): EvidenceClaim | undefined {
  const study = paper(sources, '33338413');
  const method = passage(study, /we conducted a prespecified subgroup analysis of the DAPA-CKD primary and secondary endpoints by presence or absence of type 2 diabetes/i);
  const result = passage(study, /The relative risk reduction for the primary composite outcome with dapagliflozin[^\n]{1,340}?and those without diabetes \(0[.·]50, 0[.·]35[-–]0[.·]72; p interaction\s*=\s*0[.·]24\)/i);
  return supported('DAPA-CKD 的预设无糖尿病亚组中，达格列净相对安慰剂的主要复合终点 HR 为 0.50（95% CI 0.35 至 0.72）。',
    [method, passage(study, /were randomly assigned \(1:1\) to dapagliflozin[^.]{0,95}or matching placebo/i), result])[0];
}

export function dapaPrimaryOutcomeIndex(questions: string[]): number {
  const labels = questions.map(question => question.split(/[：:]/u)[0]!);
  const primary = labels.findIndex(label => /无糖尿病|不合并糖尿病|非糖尿病|without diabetes|non[- ]?diabetic/iu.test(label) &&
    /复合(?:终点|结局)|主要(?:肾脏?)?(?:终点|结局)|composite|primary endpoint/iu.test(label) &&
    !/肾脏特异|肾特异|次要|交互|kidney[- ]specific|secondary|interaction/iu.test(label));
  return primary >= 0 ? primary : labels.findIndex((label, index) => !specificOutcome(questions[index]!) && /疗效|效应|effect/iu.test(label) &&
    !/交互|效应修饰|心血管|死亡|安全|特异|次要|interaction|modification|cardiovascular|mortality|safety|secondary/iu.test(label));
}

export function dapaDiabetesInteraction(sources: Source[]): EvidenceClaim | undefined {
  const study = paper(sources, '33338413');
  const method = passage(study, /we conducted a prespecified subgroup analysis of the DAPA-CKD primary and secondary endpoints by presence or absence of type 2 diabetes/i);
  const result = passage(study, /The relative risk reduction for the primary composite outcome with dapagliflozin[^\n]{1,350}?and those without diabetes \(0[.·]\d+, 0[.·]\d+[-–]0[.·]\d+; p interaction\s*=\s*0[.·]\d+\)/i);
  const primary = result?.quote.match(/p interaction\s*=\s*(0[.·]\d+)/i)?.[1]?.replace('·', '.');
  if (!primary) return;
  const kidney = passage(study, /kidney-specific composite outcome \(0[.·]\d+ \[0[.·]\d+[-–]0[.·]\d+\] vs 0[.·]\d+ \[0[.·]\d+[-–]0[.·]\d+\]; P interaction\s*=\s*0[.·]\d+\)/i);
  const secondary = kidney?.quote.match(/p interaction\s*=\s*(0[.·]\d+)/i)?.[1]?.replace('·', '.');
  return supported('DAPA-CKD 按糖尿病状态做了预设亚组分析，主要复合终点的交互检验 P = ' + primary +
    (secondary ? '，肾脏特异性复合终点的交互检验 P = ' + secondary : '') + '。',
  [method, result, ...(secondary ? [kidney] : [])])[0];
}

export function neoadjuvantEfs(sources: Source[]): EvidenceClaim[] {
  const checkmate = paper(sources, '35403841');
  const cm = passage(checkmate, /The median event-free survival was \d+\.\d+ months[^\n]{1,410}?hazard ratio for disease progression, disease recurrence, or death, 0\.\d+; \d+(?:\.\d+)?% CI, 0\.\d+ to 0\.\d+/i);
  const cmValues = cm?.quote.match(/was (\d+\.\d+) months.*? and (\d+\.\d+) months.*?death, (0\.\d+); (\d+(?:\.\d+)?% CI), (0\.\d+) to (0\.\d+)/i);
  const update = paper(sources, '42628840');
  const maturity = passage(update, /We report results from KEYNOTE-671 after 5 years of follow-up\./i);
  const kn = passage(update, /Five-year EFS was \d+\.\d+%[^\n]{1,320}?in the placebo arm \[hazard ratio \(HR\) 0\.\d+, 95% CI 0\.\d+[-–]0\.\d+\]/i);
  const knValues = kn?.quote.match(/was (\d+\.\d+)%.*? and (\d+\.\d+)%.*?\(HR\) (0\.\d+), 95% CI (0\.\d+)[-–](0\.\d+)/i);
  const keynote = paper(sources, '37272513');
  const firstAnalysis = passage(keynote, /At the prespecified first interim analysis, the median follow-up was \d+\.\d+ months\./i);
  const early = passage(keynote, /Event-free survival at 24 months was \d+\.\d+%[^\n]{1,310}?hazard ratio for progression, recurrence, or death, 0\.\d+; 95% confidence interval \[CI\], 0\.\d+ to 0\.\d+/i);
  const earlyValues = early?.quote.match(/was (\d+\.\d+)%.*? and (\d+\.\d+)%.*?death, (0\.\d+); 95% confidence interval \[CI\], (0\.\d+) to (0\.\d+)/i);
  const aegean = paper(sources, '37870974');
  const ae = passage(aegean, /The duration of event-free survival was significantly longer with durvalumab than with placebo; the stratified hazard ratio for disease progression, recurrence, or death was 0\.\d+ \(95% confidence interval \[CI\], 0\.\d+ to 0\.\d+; P = 0\.\d+\) at the first interim analysis/i);
  const aeValues = ae?.quote.match(/death was (0\.\d+) \(95% confidence interval \[CI\], (0\.\d+) to (0\.\d+)/i);
  const updated = knValues ? supported(`KEYNOTE-671 五年更新中，围手术期帕博利珠单抗策略与安慰剂策略的无事件生存率为 ${knValues[1]}% 对 ${knValues[2]}%，HR ${knValues[3]}（95% CI ${knValues[4]} 至 ${knValues[5]}）。`, [maturity, kn]) : [];
  return [
    ...(cmValues ? supported(`CheckMate 816 中，纳武利尤单抗联合化疗与单纯化疗的中位无事件生存为 ${cmValues[1]} 个月对 ${cmValues[2]} 个月，进展、复发或死亡的 HR 为 ${cmValues[3]}（${cmValues[4]} ${cmValues[5]} 至 ${cmValues[6]}）。`, [cm]) : []),
    ...(updated.length ? updated : earlyValues ? supported(`KEYNOTE-671 首次中期分析中，帕博利珠单抗组与安慰剂组 24 个月无事件生存率为 ${earlyValues[1]}% 对 ${earlyValues[2]}%，HR ${earlyValues[3]}（95% CI ${earlyValues[4]} 至 ${earlyValues[5]}）。`, [firstAnalysis, early]) : []),
    ...(aeValues ? supported(`AEGEAN 首次中期分析中，度伐利尤单抗组与安慰剂组比较的无事件生存分层 HR 为 ${aeValues[1]}（95% CI ${aeValues[2]} 至 ${aeValues[3]}）。`, [ae]) : []),
  ];
}

export function ckdTrialSafety(sources: Source[]): EvidenceClaim[] {
  return [
    ...supported('DAPA-CKD 亚组论文报告，严重不良事件和因不良事件停药的组间表现未随糖尿病状态而异。这条摘要可以解释分层结果，具体发生率需查全文或附表。',
      [passage(paper(sources, '33338413'), /the dapagliflozin and placebo groups who had serious adverse events or discontinued study drug due to adverse events did not vary between those with and those without type 2 diabetes\./i)]),
    ...supported('EMPA-KIDNEY 主文摘要报告两组严重不良事件发生率相近，所述口径覆盖试验总体。',
      [passage(paper(sources, '36331190'), /The rates of serious adverse events were similar in the two groups\./i)]),
  ];
}

export function hfpefTrialDetails(sources: Source[]): EvidenceClaim[][] {
  const step = paper(sources, '37622681'), dm = paper(sources, '38587233'), summit = paper(sources, '39555826');
  const summitResults = summit && sources.find(row => row.acquired === 'results' && row.trialMaterial?.part === 'results' && row.trialMaterial.nctId === 'NCT04847557');
  const activeSafety = passage(summitResults, /Tirzepatide - MTD · Baseline Up To 162 Weeks · All-cause mortality: \d+\/\d+ · Participants with serious adverse events: \d+\/\d+/u);
  const controlSafety = passage(summitResults, /Placebo · Baseline Up To 162 Weeks · All-cause mortality: \d+\/\d+ · Participants with serious adverse events: \d+\/\d+/u);
  const trials = [
    { source: step, name: 'STEP-HFpEF', population: '肥胖 HFpEF', count: '529',
      methods: /We randomly assigned 529 patients[\s\S]{0,600}?placebo for 52 weeks\./i,
      countRef: /randomly assigned 529 patients/i, safety: ['13.3%', '26.7%'] },
    { source: dm, name: 'STEP-HFpEF DM', population: '肥胖且合并 2 型糖尿病的 HFpEF', count: '616',
      methods: /We randomly assigned patients[\s\S]{0,600}?and type 2 diabetes[\s\S]{0,130}?placebo for 52 weeks\./i,
      countRef: /A total of 616 participants underwent randomization\./i, safety: ['17.7%', '28.8%'] },
  ];
  return [...trials.map(({ source, name, population, count, methods, countRef, safety }) => [
    ...supported(`${name} 随机纳入 ${count} 人，在${population} 人群中比较司美格鲁肽与安慰剂的 52 周结果。共同主要终点是 KCCQ-CSS 和体重变化。`,
      [passage(source, methods), passage(source, countRef), passage(source, /The (?:dual )?primary end points were the change from baseline in the Kansas City Cardiomyopathy Questionnaire clinical summary score[^.]{0,300}?and the change in body weight\./i)]),
    ...supported(`${name} 报告的严重不良事件比例为 ${safety[0]} 对 ${safety[1]}，对应司美格鲁肽和安慰剂组。`,
      [passage(source, /Serious adverse events were reported in [^\n]{0,350}?in the placebo group\./i)]),
  ]), [
    ...supported('SUMMIT 随机纳入 731 人，纳入肥胖、LVEF ≥50% 的人群。共同主要终点包括首次心血管死亡或心衰恶化的复合事件，以及第 52 周的 KCCQ-CSS 变化。',
      [passage(summit, /731 patients with heart failure[\s\S]{0,370}?or placebo for at least 52 weeks/i),
        passage(summit, /The two primary end points were a composite[\s\S]{0,390}?KCCQ-CSS/i)]),
    ...supported('SUMMIT 中替尔泊肽与安慰剂因不良事件停药的比例为 6.3% 对 1.4%，主要为胃肠道事件。两项 STEP 汇报的严重不良事件属于另一项安全性指标。',
      [passage(summit, /Adverse events \(mainly gastrointestinal\) leading to discontinuation[\s\S]{0,270}?in the placebo group\./i),
        passage(step, /Serious adverse events were reported[^\n]{0,300}?in the placebo group\./i),
        passage(dm, /Serious adverse events were reported[^\n]{0,300}?in the placebo group\./i)]),
    ...(activeSafety && controlSafety ? supported(`SUMMIT 登记结果的不良事件记录窗口最多 162 周，严重不良事件发生比例为 ${activeSafety.quote.split(': ').at(-1)}（替尔泊肽组）对 ${controlSafety.quote.split(': ').at(-1)}（安慰剂组）。`,
      [activeSafety, controlSafety]) : []),
  ]].filter(rows => rows.length);
}

export function hfpefWeightResponderDetails(sources: Source[]): (EvidenceClaim & { trial: string; threshold: string })[] {
  const trials = [
    { trial: 'STEP-HFpEF', pmid: '37622681', nctId: 'NCT04788511', kind: 'percentage' },
    { trial: 'STEP-HFpEF DM', pmid: '38587233', nctId: 'NCT04916470', kind: 'count' },
  ] as const;
  return trials.flatMap(({ trial, pmid, nctId, kind }) => {
    if (!paper(sources, pmid)) return [];
    const source = sources.find(row => row.acquired === 'results' && row.trialMaterial?.part === 'results' && row.trialMaterial.nctId === nctId);
    if (!source) return [];
    const rows = (source.evidence?.blocks ?? []).flatMap(block => {
      if (block.table !== 'Outcome Measures' || !block.tableRow) return [];
      const row = registryWeightResponse(block.text);
      return row ? [{ ...row, block }] : [];
    });
    return rows.flatMap(row => {
      if (row.kind !== kind) return [];
      const sameOutcome = rows.filter(candidate => candidate.block.tableRow === row.block.tableRow && candidate.threshold === row.threshold);
      const denominators = sameOutcome.filter(candidate => candidate.kind === 'denominator');
      if (sameOutcome.filter(candidate => candidate.kind === kind).length !== 1 || denominators.length !== 1) return [];
      const denominator = denominators[0]!;
      if (kind === 'count' && (Number(row.active) > Number(denominator.active) || Number(row.control) > Number(denominator.control))) return [];
      const outcome = kind === 'percentage' ? `司美格鲁肽组 ${row.active}%、安慰剂组 ${row.control}%` : `司美格鲁肽组 ${row.active} 人、安慰剂组 ${row.control} 人`;
      return supported(`${trial} 第 52 周有观察记录者中，达到至少 ${row.threshold}% 减重的结果为${outcome}，两组观察分母分别为 ${denominator.active} 人和 ${denominator.control} 人。`,
        [evidenceRef(source, row.block.text), evidenceRef(source, denominator.block.text)]).map(claim => ({ ...claim, trial, threshold: row.threshold }));
    });
  });
}

export function hfpefReviewDetails(sources: Source[]): EvidenceClaim[][] {
  const waqas = paper(sources, '39993464');
  const talavera = paper(sources, '40937512');
  const behers = sources.find(source => source.research?.pmid === '41745350' && source.literatureDocument?.part === 'article' && source.acquired === 'fulltext');
  const design = waqas && confidenceMethodSentences(waqas.text)[0];
  return [[
    ...supported('Waqas 等汇总了射血分数轻度降低或保留人群中的随机试验，也纳入双靶点药物。摘要以随机效应模型合并心血管死亡或心衰恶化，复合终点 HR 为 0.68（95% CI 0.51 至 0.89）。',
      [passage(waqas, /mildly reduced or preserved ejection fraction/i), waqas && hfpefSupportingEvidence(waqas)?.ref,
        waqas && design ? evidenceRef(waqas, design) : undefined,
        passage(waqas, /reduced the composite outcome of CV death or worsening HF events \(HR:\s*0\.68 \[0\.51[-–]0\.89\]/i)]),
  ], [
    ...supported('Talavera 等只汇总肥胖合并 HFpEF 的随机试验。摘要报告心衰事件 RR 0.40（95% CI 0.22 至 0.73），单项心血管死亡的区间较宽。',
      [talavera && hfpefSupportingEvidence(talavera)?.ref, passage(talavera, /cardiovascular mortality \(RR:\s*0\.79; 95% CI:\s*0\.22[-–]2\.88/i),
        passage(talavera, /significantly reduced heart failure events \(RR:\s*0\.40; 95% CI:\s*0\.22[-–]0\.73/i)]),
    ...supported('Talavera 的摘要还报告因不良事件停药增加，安全性和疗效宜分别判断。该篇按已取得摘要评价，正式偏倚风险表待正文核对。',
      [passage(talavera, /increased the risk of drug discontinuation due to adverse events/i)]),
  ], [
    ...supported('Behers 的纳入清单包括 STEP-HFpEF、STEP-HFpEF DM 和 SUMMIT，也包括 EXSCEL、FLOW 与 SELECT；因此总体结果覆盖专门的肥胖 HFpEF 试验和更宽范围的试验人群。',
      [passage(behers, /Study \| EXSCEL \[18\] \| FLOW \[19\] \| SELECT \[20\] \| STEP-HFpEF \[21\] \| STEP-HFpEF DM \[22\] \| SUMMIT \[23\]/i),
        passage(behers, /In the EXSCEL and FLOW trials, HF events were investigator-reported without central adjudication[^.]{0,300}\./i)]),
    ...supported('Behers 等全文按 Cochrane RoB 2 评定纳入试验，作者的总体判断是低偏倚风险。EXSCEL 与 FLOW 的心衰事件由研究者报告，属于其逐项注明的测量局限。',
      [passage(behers, /Using the Cochrane Risk of Bias 2\.0 tool, all included trials were ultimately judged to be at low risk of bias across domains\./i),
        passage(behers, /In the EXSCEL and FLOW trials, HF events were investigator-reported without central adjudication[^.]{0,300}\./i)]),
    ...supported('Behers 的主分析中心衰事件 RR 为 0.67（95% CI 0.42 至 1.06）。去除 EXSCEL 的敏感性分析为 0.59（95% CI 0.41 至 0.86），提示结论受纳入试验影响。',
      [passage(behers, /GLP-1 RAs also had no significant effect on HF events \(RR: 0\.67; 95% CI: 0\.42, 1\.06; p = 0\.08\)/i),
        passage(behers, /Removal of the EXSCEL trial[\s\S]{1,390}?\(RR: 0\.59; 95% CI: 0\.41, 0\.86; p = 0\.005\)/i)]),
  ]].filter(rows => rows.length);
}

export const musaHfpefReviewPmid = '41906074';

/** Compare the review authors' own inclusion tables, including the shared trial populations. */
export function hfpefReviewInclusion(sources: Source[]): EvidenceClaim[] {
  const openReview = (pmid: string) => sources.find(source => source.research?.pmid === pmid && source.acquired === 'fulltext' &&
    source.literatureDocument?.part === 'article' && /^CC BY(?:[- ]|$)/u.test(source.literatureDocument.license));
  const behers = openReview('41745350');
  const musa = openReview(musaHfpefReviewPmid);
  const tableHeader = (source: Source | undefined, table: string, pattern: RegExp) => {
    const row = source?.evidence?.blocks.find(block => block.table === table && block.tableRow === 1 && pattern.test(block.text));
    return source && row ? evidenceRef(source, row.text) : undefined;
  };
  const behersList = tableHeader(behers, 'Table 2', /^Study \| EXSCEL \[\d+\] \| FLOW \[\d+\] \| SELECT \[\d+\] \| STEP-HFpEF \[\d+\] \| STEP-HFpEF DM \[\d+\] \| SUMMIT \[\d+\]$/u);
  const musaList = tableHeader(musa, 'Table 1', /^Characteristic \| SUMMIT \(tirzepatide\) \| STEP-HFpEF \(semaglutide\) \| STEP-HFpEF DM \(semaglutide\) \| SELECT HFpEF subgroup \(semaglutide\)$/iu);
  const endpoints = passage(musa, /Two trials \(SUMMIT, SELECT HFpEF subgroup\) reported adjudicated first heart failure hospitalization\./iu);
  return [
    ...supported('Behers 和 Musa 均纳入两项 STEP、SUMMIT 和 SELECT 的相关 HFpEF 数据，Behers 另纳入 EXSCEL 与 FLOW。', [behersList, musaList]),
    ...supported('Musa 虽纳入两项 STEP、SUMMIT 和 SELECT 的 HFpEF 亚组，只有 SUMMIT 与 SELECT 亚组为经裁定的首次心衰住院提供直接估计。', [musaList, endpoints]),
  ];
}

export function cameoRemission(sources: Source[]): EvidenceClaim[] {
  const study = paper(sources, '43000472');
  return supported('CAMEO-SEMA 在第 52 周把静息和运动时肺动脉楔压均恢复正常定义为血流动力学缓解，司美格鲁肽组为 53.7%，安慰剂组为 7.4%。这项机制终点用于解释充盈压变化。',
    [passage(study, /hemodynamic HFpEF remission \(defined as normal PAWP under conditions of both rest and exercise at 52 weeks\)/i),
      passage(study, /semaglutide-treated patients were more likely to experience hemodynamic remission \(53\.7% versus 7\.4%/i)]);
}
