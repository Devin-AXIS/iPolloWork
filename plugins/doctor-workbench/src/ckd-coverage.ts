import { ckdRegulatoryEvidence } from './ckd-regulatory.ts';
import { numericProvenance } from './research-outcomes.ts';
import type { OutcomeCoverageField } from './research-outcomes.ts';
import { dapaWithoutDiabetes } from './research-study-details.ts';
import { evidenceRef } from './source-evidence.ts';
import type { EvidenceRef, Source, SourceBlock } from './types.ts';

const noDiabetes = /无(?:[二2]\s*型)?糖尿病|不合并(?:[二2]\s*型)?糖尿病|非糖尿病|\bwithout (?:type 2 )?diabetes\b|\bnondiabetic\b/iu;
const dapaTrial = /\bDAPA[-‐‑– ]CKD\b|\b(?:33338413|32970396|34619108)\b/iu;
const empaTrial = /\bEMPA[-‐‑– ]KIDNEY\b|\b(?:36331190|38061371)\b/iu;
const unit = 'mL/min/1.73 m²';
const perYear = unit + '/年';
const empaSlopePmid = '38061371';

/** The caller supplies screened, in-scope snapshots. A registered result or
 * another paper from the same trial does not stand in for a subgroup report. */
function paper(sources: Source[], pmid: string): Source | undefined {
  return sources.find(item => item.research?.kind === 'paper' && item.research.pmid === pmid &&
    (item.acquired === 'abstract' || item.acquired === 'fulltext') && !item.literatureDocument);
}

function passage(source: Source | undefined, pattern: RegExp) {
  const match = source?.text.match(pattern);
  if (!source || !match || match[0].length > 650) return;
  const ref = evidenceRef(source, match[0]);
  if (ref?.location) return { ref, match };
}

function articlePassage(source: Source | undefined, heading: RegExp, pattern: RegExp) {
  if (!source) return;
  for (const block of source.evidence?.blocks ?? []) {
    if (!heading.test(block.heading ?? '')) continue;
    const match = block.text.match(pattern);
    if (!match || match[0].length > 650) continue;
    const ref = evidenceRef(source, match[0]);
    if (ref?.location?.blockId === block.id) return { ref, match };
  }
}

function verified(label: string, finding: string | undefined, refs: (EvidenceRef | undefined)[], needed: string): OutcomeCoverageField {
  return finding && refs.length && refs.every((ref): ref is EvidenceRef => Boolean(ref?.location)) && numericProvenance(finding, refs)
    ? { label, status: '已核对', finding, refs }
    : { label, status: '待补原始材料', needed, refs: [] };
}

function originalTable(sources: Source[], pmid: string, label: string, needed: string, refs: EvidenceRef[] = []): OutcomeCoverageField {
  const original = sources.some(source => source.research?.pmid === pmid && source.acquired === 'fulltext' && source.literatureDocument);
  return { label, status: original ? '有材料待核对' : '待补原始材料', needed, refs };
}

function normalized(value: string): string { return value.replace('·', '.').replace('−', '-'); }

function blockProof(source: Source, block: SourceBlock | undefined): EvidenceRef | undefined {
  if (!block || block.text.length > 650) return;
  const ref = evidenceRef(source, block.text);
  return ref?.location?.blockId === block.id ? ref : undefined;
}

/** The manuscript PDF's row carries the treatment difference, while its
 * column labels and phase headings occupy separate real PDF text blocks. */
function empaDiabetesSlopeTable(sources: Source[], article: Source | undefined) {
  const identity = article?.literatureDocument;
  if (!identity?.version || !identity.license) return;
  const supplement = sources.find(source => source.research?.pmid === empaSlopePmid && source.acquired === 'fulltext' &&
    source.literatureDocument?.part === 'supplement' && source.literatureDocument.paperSourceId === identity.paperSourceId &&
    source.literatureDocument.version === identity.version && source.literatureDocument.license === identity.license &&
    /^EMS193625-supplement-Supplement\.pdf$/i.test(source.literatureDocument.file ?? '') &&
    source.evidence?.selection === 'complete');
  if (!supplement) return;
  const blocks = supplement.evidence!.blocks;
  const title = blocks.find(block => block.page !== undefined && /^Webfigure 2: Absolute and relative effects of allocation to empagliflozin on ['‘]total slopes['’] and ['‘]chronic slopes['’],?$/i.test(block.text));
  if (!title) return;
  const page = blocks.filter(block => block.page === title.page && block.paragraph >= title.paragraph);
  const chronic = page.findIndex(block => block.text === 'CHRONIC SLOPE');
  const total = page.findIndex(block => block.text === 'TOTAL SLOPE');
  if (chronic < 0 || total <= chronic || page[1]?.text !== 'by diabetes status') return;
  const headers = page.slice(2, chronic);
  const scale = headers.find(block => /^Difference in mean eGFR slopes \(mL\/min\/1\.73\s*m(?:²|2)\/yr\)/i.test(block.text));
  const arms = headers.findIndex(block => /^Empagliflozin\s+Placebo$/i.test(block.text));
  if (!scale || arms < 1 || !/^\(mL\/min\/1\.73\s*m(?:²|2)\/yr\)$/i.test(headers[arms - 1]!.text) ||
    headers[arms + 1]?.text !== 'Absolute difference' || headers[arms + 2]?.text !== '(95% CI)') return;
  const titleRef = blockProof(supplement, title);
  const scaleRef = blockProof(supplement, scale);
  if (!titleRef || !scaleRef) return;
  const estimate = (first: number, end: number) => {
    if (end <= first) return;
    const all = page.slice(first + 1, end).filter(block => /^No diabetes\s/u.test(block.text));
    const row = all.length === 1 ? all[0] : undefined;
    const match = row?.text.match(/^No diabetes\s+[+−-]?\d+%\s+[+−-]?\d+\.\d+\s+\(\d+\.\d+\)\s+[+−-]?\d+\.\d+\s+\(\d+\.\d+\)\s+([+−-]?\d+\.\d+)\s+\(([+−-]?\d+\.\d+),\s*([+−-]?\d+\.\d+)\)$/u);
    const phaseRef = blockProof(supplement, page[first]);
    const rowRef = blockProof(supplement, row);
    if (match && phaseRef && rowRef) return { match, refs: [titleRef, scaleRef, phaseRef, rowRef] };
  };
  const totalEnd = page.findIndex((block, index) => index > total && /^All participants\s/u.test(block.text));
  return { chronic: estimate(chronic, total), total: estimate(total, totalEnd) };
}

function compositeFields(sources: Source[]): OutcomeCoverageField[] {
  const dapa = paper(sources, '33338413');
  const empa = paper(sources, '36331190');
  const dapaPrimary = dapaWithoutDiabetes(dapa ? [dapa] : []);
  const assessment = Object.fromEntries(sources.flatMap(source => Object.entries(ckdRegulatoryEvidence(source))
    .filter(([, finding]) => finding))) as ReturnType<typeof ckdRegulatoryEvidence>;
  // In this abstract the preceding paragraph gives the arm-by-diabetes order
  // and the next sentence uses it again without repeating the HR or CI labels.
  const dapaKidney = passage(dapa, /The relative risk reduction for the primary composite outcome with dapagliflozin was consistent in participants with type 2 diabetes \(hazard ratio \[HR\][^\n]{0,125}?\) and those without diabetes \([^\n]{0,110}?\)\. Similar findings were seen for the secondary outcomes: kidney-specific composite outcome \(\d[.·]\d+ \[\d[.·]\d+[-–]\d[.·]\d+\] vs (\d[.·]\d+) \[(\d[.·]\d+)[-–](\d[.·]\d+)\]; P interaction\s*=\s*\d[.·]\d+\)/i);
  const dapaKidneyDefinition = passage(dapa, /a kidney-specific composite \(the same as the primary outcome but excluding cardiovascular death\)/i);
  const dapaArms = passage(dapa, /were randomly assigned \(1:1\) to dapagliflozin[^.]{0,90}or matching placebo/i);
  const dapaFollowUp = passage(dapa, /\d+ participants were randomly assigned \([^\n]{1,100}?\) and were followed up for a median of (\d+[.·]\d+) years/i);
  const empaFollowUp = passage(empa, /A total of \d+ patients underwent randomization\. During a median of (\d+[.·]\d+) years of follow-up/i);
  const dapaTable = 'DAPA-CKD 无糖尿病预设亚组的原始结果图表或附录（PMID 33338413），含随机组、事件数和分析分母。';
  const empaTable = 'EMPA-KIDNEY 主报告图 2（PMID 36331190）中基线无糖尿病的主要终点一行。';
  const dapaPrimaryFinding = dapaPrimary?.claim ?? (assessment.dapaPrimary && 'EMA 审评正文报告 ' + assessment.dapaPrimary.claim);
  const dapaKidneyFinding = assessment.dapaKidney ? 'EMA 审评正文报告 ' + assessment.dapaKidney.claim : dapaKidney &&
    `达格列净对安慰剂的风险比估计为 ${normalized(dapaKidney.match[1]!)}（区间 ${normalized(dapaKidney.match[2]!)} 至 ${normalized(dapaKidney.match[3]!)}）。该项排除心血管死亡。摘要在该项未重印置信水平。`;
  const empaFinding = assessment.empaPrimary && 'EMA 审评正文报告 ' + assessment.empaPrimary.claim +
    (assessment.empaInteraction ? assessment.empaInteraction.claim : '') + ' 置信水平待期刊原图确认。';

  return [
    verified('DAPA-CKD｜无糖尿病主要复合终点：HR 与置信区间', dapaPrimaryFinding, dapaPrimary?.refs ?? assessment.dapaPrimary?.refs ?? [], dapaTable),
    verified('DAPA-CKD｜无糖尿病肾脏特异性复合终点：效应与区间', dapaKidneyFinding,
      assessment.dapaKidney?.refs ?? [dapaArms?.ref, dapaKidney?.ref, dapaKidneyDefinition?.ref], dapaTable),
    originalTable(sources, '33338413', 'DAPA-CKD｜无糖尿病事件数和分母', dapaTable),
    originalTable(sources, '33338413', 'DAPA-CKD｜无糖尿病各组成事件', '无糖尿病按随机组分列的持续 eGFR 下降、肾衰竭、肾脏死亡与心血管死亡原始结果。'),
    verified('DAPA-CKD｜总体中位随访', dapaFollowUp && `总体随机队列中位随访 ${normalized(dapaFollowUp.match[1]!)} 年。`, [dapaFollowUp?.ref], 'DAPA-CKD 主报告或无糖尿病亚组论文的总体随访段落。'),
    empaFinding ? verified('EMPA-KIDNEY｜无糖尿病主要复合终点：HR 与区间', empaFinding,
      [...assessment.empaPrimary?.refs ?? [], ...assessment.empaInteraction?.refs ?? []], empaTable) :
      originalTable(sources, '36331190', 'EMPA-KIDNEY｜无糖尿病主要复合终点：HR 与置信区间', empaTable),
    originalTable(sources, '36331190', 'EMPA-KIDNEY｜无糖尿病主要复合终点：事件数和分母', empaTable),
    originalTable(sources, '36331190', 'EMPA-KIDNEY｜无糖尿病肾脏特异性复合终点与各组成事件', '主报告或附表按糖尿病状态与随机组同时分列的肾病进展及组成事件，含事件数、分母与效应区间。'),
    verified('EMPA-KIDNEY｜总体中位随访', empaFollowUp && `总体随机队列中位随访 ${normalized(empaFollowUp.match[1]!)} 年。`, [empaFollowUp?.ref], 'EMPA-KIDNEY 主报告中总体随机队列的随访段落。'),
    { label: '两试验｜无糖尿病绝对风险差与观察时点', status: '待补原始材料', needed: '各试验无糖尿病亚组在同一终点、同一时点的组别风险及其估计口径，或原文直接报告的绝对风险差。', refs: [] },
  ];
}

function slopeFields(sources: Source[]): OutcomeCoverageField[] {
  const dapa = paper(sources, '34619108');
  const empa = paper(sources, empaSlopePmid);
  const empaArticle = sources.find(source => source.research?.kind === 'paper' && source.research.pmid === empaSlopePmid &&
    source.acquired === 'fulltext' && source.literatureDocument?.part === 'article' && source.evidence?.blocks.length);
  const dapaAcute = passage(dapa, /Between baseline and week 2, dapagliflozin compared with placebo resulted in an acute eGFR decline of [^\n]{1,240}?and (\d[.·]\d+) mL\/min per 1[.·]73\s*m\s*2 \((\d[.·]\d+) to (\d[.·]\d+)\) in those without type 2 diabetes\./i);
  const dapaTotal = passage(dapa, /From baseline to the end of treatment, dapagliflozin compared with placebo slowed eGFR decline by (\d[.·]\d+) mL\/min per 1[.·]73\s*m\s*2 per year \(95% CI (\d[.·]\d+) to (\d[.·]\d+)\) in the overall cohort\./i);
  const dapaSubgroupTotal = passage(dapa, /Between baseline and end of treatment, the effect of dapagliflozin compared with placebo on the decline of total eGFR slope [^\n]{1,200}?and without type 2 diabetes was (\d[.·]\d+) mL\/min per 1[.·]73\s*m\s*2 per year \(([-−]\d[.·]\d+) to (\d[.·]\d+); p interaction\s*=\s*\d[.·]\d+\)\./i);
  const dapaChronic = passage(dapa, /Between week 2 and end of treatment, dapagliflozin compared with placebo reduced the mean rate of eGFR decline [^\n]{1,250}?than in those without type 2 diabetes \((\d[.·]\d+) mL\/min per 1[.·]73\s*m\s*2 per year \[(\d[.·]\d+) to (\d[.·]\d+)\]; p interaction\s*=\s*\d[.·]\d+\)\./i);
  const empaMethods = passage(empa, /We explored the effects of \d+ mg oral empagliflozin once daily versus placebo on the annualised rate of change in estimated glomerular filtration rate \(eGFR slope\), a tertiary outcome\. We studied the acute slope \(from randomisation to 2 months\) and chronic slope \(from 2 months onwards\) separately[^.]{0,100}\./i);
  const empaAcute = passage(empa, /Overall, allocation to empagliflozin caused an acute (\d[.·]\d+) mL\/min per 1[.·]73\s*m\s*2 \(95% CI (\d[.·]\d+)[-–](\d[.·]\d+)\) reduction in eGFR,[^.]{1,105}?in the first 2 months\./i);
  const empaChronic = passage(empa, /After this, it halved the chronic slope from ([-−]\d[.·]\d+) to ([-−]\d[.·]\d+) mL\/min per 1[.·]73\s*m\s*2 per year \(relative difference (\d+%), 95% CI (\d+)[-–](\d+)\)\./i);
  const comparison = articlePassage(empaArticle, /^Methods$/u, /were randomly allocated to receive empagliflozin \(\d+ mg once daily\) or matching placebo\./i);
  const periods = articlePassage(empaArticle, /^Methods \/ Outcomes$/u, /Annual rate of change in eGFR calculated separately[^\n]{1,520}?the 2 month follow-up visit\./i);
  const relativeMethod = articlePassage(empaArticle, /^Methods \/ Statistical analyses$/u, /For subgroup analyses, absolute differences in chronic slopes were calculated and from these relative differences were calculated by dividing the absolute effect and its 95% confidence interval \(CI\) by the mean slope in the placebo arm\./i);
  const overallAcute = articlePassage(empaArticle, /Results \/ Effect of empagliflozin on acute changes in eGFR/u,
    /Between randomization and the 2 month follow-up visit, the placebo-adjusted [‘']acute dip[’'] in eGFR with empagliflozin was (\d[.·]\d+) \(95% CI (\d[.·]\d+)[-–](\d[.·]\d+)\) mL\/min\/1[.·]73\s*m\s*(?:²|2),/i);
  const overallTotal = articlePassage(empaArticle, /Results \/ Effect of empagliflozin on total eGFR slopes/u,
    /Overall, allocation to empagliflozin slowed the rate of decline in eGFR from baseline to final follow-up by (\d[.·]\d+) \(95% CI (\d[.·]\d+)[-–](\d[.·]\d+)\) mL\/min\/1[.·]73\s*m\s*(?:²|2)\/year, which represents a \d+% \(\d+[-–]\d+%\) relative reduction in the mean total slope \(Figure 2\)\./i);
  const overallChronic = articlePassage(empaArticle, /Results \/ Effect of empagliflozin on chronic eGFR slopes/u,
    /Overall, allocation to empagliflozin slowed the rate of decline in eGFR from 2 months to final follow-up \(the [‘']chronic slope[’']\) by (\d[.·]\d+) \(95% CI (\d[.·]\d+)[-–](\d[.·]\d+)\) mL\/min\/1[.·]73\s*m\s*(?:²|2)\/year, which represented a \d+% \(\d+[-–]\d+%\) relative reduction in the mean chronic slope\./i);
  const relativeNoDiabetes = articlePassage(empaArticle, /Results \/ Effect of empagliflozin on chronic eGFR slopes/u,
    /Larger relative effects were observed among those with diabetes than those without diabetes \(\d+% \[\d+[-–]\d+%\] vs (\d+)% \[(\d+)[-–](\d+)%\] respectively, p for heterogeneity \d[.·]\d+, Figure 2\)\./i);
  const figure1 = empaArticle && blockProof(empaArticle, empaArticle.evidence?.blocks.find(block => /^Figure 1\. Effect of allocation to empagliflozin on acute changes in estimated glomerular filtration rate,/i.test(block.text)));
  const figure2 = empaArticle && articlePassage(empaArticle, /^$/u,
    /^Figure 2\. Absolute and relative effects of allocation to empagliflozin on [‘']total slopes[’'] and [‘']chronic slopes[’'], by pre-specified diabetes subgroup, and post-hoc expanded eGFR and uACR subgroups\s*P values for test of heterogeneity[^\n]{1,340}? respectively\./i)?.ref;
  const direct = empaDiabetesSlopeTable(sources, empaArticle);
  const dapaNeeded = 'DAPA-CKD 预设斜率分析正文或附表中同一人群与时段的达格列净对安慰剂效应和区间。';
  const empaNeeded = 'EMPA-KIDNEY 预设斜率分析正文图或附图中同一人群、同一时段的恩格列净对安慰剂效应和区间。';
  const acuteNeeded = 'EMPA-KIDNEY 斜率分析图 1 中基线无糖尿病组的恩格列净对安慰剂初始差与区间。' +
    (figure1 ? '已定位正文图注，图内数值待人工核对或取得可解析表格。' : '待取得原图或可解析表格。');
  const subgroupNeeded = 'EMPA-KIDNEY 斜率分析图 2 或补充 PDF Webfigure 2 中基线无糖尿病组的恩格列净对安慰剂差值、单位及区间。';
  const values = (match: RegExpMatchArray, scale: string, interval: string) => `${normalized(match[1]!)} ${scale}（${interval} ${normalized(match[2]!)} 至 ${normalized(match[3]!)}）`;
  const acuteLabel = 'EMPA-KIDNEY｜总体初始下降';
  const totalLabel = 'EMPA-KIDNEY｜总体总斜率';
  const chronicLabel = 'EMPA-KIDNEY｜总体慢性斜率';
  const subgroupTotalLabel = 'EMPA-KIDNEY｜无糖尿病总斜率';
  const subgroupChronicLabel = 'EMPA-KIDNEY｜无糖尿病慢性斜率';
  const fullAcute = verified(acuteLabel, overallAcute && `随机至第 2 个月，恩格列净较安慰剂引起总体 eGFR 初始下降 ${values(overallAcute.match, unit, '95% CI')}。`, [overallAcute?.ref], empaNeeded);
  const fullTotal = verified(totalLabel, overallTotal && `基线至末次随访，恩格列净较安慰剂减缓总体 eGFR 下降 ${values(overallTotal.match, perYear, '95% CI')}。`, [comparison?.ref, overallTotal?.ref], empaNeeded);
  const fullChronic = verified(chronicLabel, overallChronic && `随机后第 2 个月至末次随访，恩格列净较安慰剂减缓总体慢性 eGFR 下降 ${values(overallChronic.match, perYear, '95% CI')}。`, [comparison?.ref, overallChronic?.ref], empaNeeded);
  const subgroupAbsolute = (result: NonNullable<typeof direct>['chronic'], label: string, phase: string) => verified(label,
    result && `${phase}，无糖尿病人群恩格列净对安慰剂的 eGFR 斜率绝对组间差为 ${values(result.match, perYear, '报告区间')}。原图列标题标注 95% CI。`,
    [...result?.refs ?? [], periods?.ref, relativeMethod?.ref], subgroupNeeded);
  const subgroupTotal = subgroupAbsolute(direct?.total, subgroupTotalLabel, '基线至末次随访');
  const subgroupChronic = subgroupAbsolute(direct?.chronic, subgroupChronicLabel, '随机后第 2 个月至末次随访');
  const relativeChronic = verified(subgroupChronicLabel, relativeNoDiabetes &&
    `随机后第 2 个月至末次随访，恩格列净较安慰剂使无糖尿病人群的慢性 eGFR 下降速度相对减缓 ${relativeNoDiabetes.match[1]}%（报告区间 ${relativeNoDiabetes.match[2]} 至 ${relativeNoDiabetes.match[3]}%，按原文方法的 95% 置信区间口径）。绝对组间差见图 2 或对应附图。`,
    [comparison?.ref, periods?.ref, relativeMethod?.ref, relativeNoDiabetes?.ref], subgroupNeeded);

  return [
    originalTable(sources, '34619108', 'DAPA-CKD｜总体初始下降', dapaNeeded),
    verified('DAPA-CKD｜总体总斜率', dapaTotal && `基线至治疗结束，达格列净较安慰剂减缓 eGFR 下降 ${values(dapaTotal.match, perYear, '95% CI')}。`, [dapaTotal?.ref], dapaNeeded),
    originalTable(sources, '34619108', 'DAPA-CKD｜总体慢性斜率', dapaNeeded),
    verified('DAPA-CKD｜无糖尿病初始下降', dapaAcute && `无 2 型糖尿病者从基线至第 2 周，达格列净较安慰剂引起 eGFR 初始下降 ${values(dapaAcute.match, unit, '区间')}。`, [dapaAcute?.ref], dapaNeeded),
    verified('DAPA-CKD｜无糖尿病总斜率', dapaSubgroupTotal && `无 2 型糖尿病者从基线至治疗结束，达格列净较安慰剂减缓 eGFR 下降 ${values(dapaSubgroupTotal.match, perYear, '区间')}，区间跨过零。`, [dapaSubgroupTotal?.ref], dapaNeeded),
    verified('DAPA-CKD｜无糖尿病慢性斜率', dapaChronic && `无 2 型糖尿病者从第 2 周至治疗结束，达格列净较安慰剂减缓 eGFR 下降 ${values(dapaChronic.match, perYear, '区间')}。`, [dapaChronic?.ref], dapaNeeded),
    fullAcute.status === '已核对' ? fullAcute : verified(acuteLabel, empaAcute && `随机至第 2 个月，恩格列净较安慰剂引起总体 eGFR 初始下降 ${values(empaAcute.match, unit, '95% CI')}。`, [empaMethods?.ref, empaAcute?.ref], empaNeeded),
    fullTotal.status === '已核对' ? fullTotal : originalTable(sources, empaSlopePmid, totalLabel, empaNeeded),
    fullChronic.status === '已核对' ? fullChronic : verified(chronicLabel, empaChronic && `随机后第 2 个月起，总体慢性 eGFR 斜率由安慰剂组 ${normalized(empaChronic.match[1]!)} 改善至恩格列净组 ${normalized(empaChronic.match[2]!)} ${perYear}，相对差 ${empaChronic.match[3]}（95% CI ${empaChronic.match[4]} 至 ${empaChronic.match[5]}，以百分比计）。`, [empaMethods?.ref, empaAcute?.ref, empaChronic?.ref], empaNeeded),
    originalTable(sources, empaSlopePmid, 'EMPA-KIDNEY｜无糖尿病初始下降', acuteNeeded, figure1 ? [figure1] : []),
    subgroupTotal.status === '已核对' ? subgroupTotal : originalTable(sources, empaSlopePmid, subgroupTotalLabel, subgroupNeeded, figure2 ? [figure2] : []),
    subgroupChronic.status === '已核对' ? subgroupChronic : relativeChronic.status === '已核对' ? relativeChronic :
      originalTable(sources, empaSlopePmid, subgroupChronicLabel, subgroupNeeded, figure2 ? [figure2] : []),
  ];
}

function twoTrialQuestion(question: string): boolean {
  const population = question.replace(/\bDAPA[-‐‑– ]CKD\b/giu, '');
  return dapaTrial.test(question) && empaTrial.test(question) && noDiabetes.test(population) && /慢性肾(?:脏)?病|\bCKD\b|\bchronic kidney disease\b/iu.test(population);
}

export function ckdCoverageKind(question: string, taskQuestion?: string): 'composite' | 'slope' | undefined {
  if (/\bIgA\b|移植|血液透析|急性肾损伤|\bAKI\b|多囊肾|心力衰竭|\bheart failure\b|头对头|\bhead[- ]to[- ]head\b|用药选择|推荐用药|选药|用药建议|剂量调整|处方|哪个好|哪种更好|安全性|不良事件|停药|\bsafety\b|\badverse events?\b/iu.test(question)) return;
  const dapaNamed = dapaTrial.test(question) || /达格列净|\bdapagliflozin\b/iu.test(question);
  const empaNamed = empaTrial.test(question) || /恩格列净|\bempagliflozin\b/iu.test(question);
  if (dapaNamed !== empaNamed) return;
  const subgroup = noDiabetes.test(question);
  const inheritsScope = Boolean(taskQuestion && twoTrialQuestion(taskQuestion));
  const totalSlope = /总斜率|\btotal slope\b/iu.test(question) ||
    (inheritsScope && /总体\s*(?:及|和|与)\s*慢性\s*(?:eGFR\s*)?斜率/iu.test(question));
  const stages = /\b(?:eGFR|estimated glomerular filtration rate)\b|估算肾小球滤过率/iu.test(question) &&
      /初始下降|急性(?:期|变化|下降|斜率)|早期\s*(?:eGFR\s*)?(?:变化|下降)|\bacute\b|\binitial dip\b/iu.test(question) &&
      totalSlope && /慢性\s*(?:eGFR\s*)?斜率|\bchronic (?:eGFR )?slope\b/iu.test(question);
  if (stages) {
    const restricted = /(?:只|仅).{0,12}(?:总体|糖尿病)/u.test(question);
    const diabetesOnly = /(?:合并|伴有|有)\s*(?:[二2]\s*型)?糖尿病|糖尿病患者|糖尿病亚组|\bwith (?:type 2 )?diabetes\b/iu.test(question.replace(new RegExp(noDiabetes.source, 'giu'), ''));
    const specifiesBothPopulations = subgroup && /总体|全体|整体|\boverall\b/iu.test(question);
    if (!restricted && (specifiesBothPopulations || (inheritsScope && !diabetesOnly))) return 'slope';
  }
  if (!subgroup || /^(?:肾脏?|主要|肾脏?特异性)?复合(?:终点|结局)\s*[：:]\s*[^。；;]{0,45}定义/u.test(question)) return;
  const eventCounts = /事件数|\bevent counts?\b/iu.test(question);
  const eventProportions = /事件(?:比例|率)|\bevent (?:proportions?|rates?)\b/iu.test(question);
  const namesBothOutcomes = /主要.{0,12}复合(?:终点|结局)|\bprimary composite\b/iu.test(question) &&
      /肾脏?特异(?:性)?.{0,10}复合(?:终点|结局)|\bkidney[- ]specific composite\b/iu.test(question);
  const effect = /风险比|危险比|效应量|\bHR\b|\bhazard ratios?\b|\beffect (?:size|estimates?)\b/iu.test(question);
  const interval = /置信区间|\bCI\b|\bconfidence intervals?\b/iu.test(question);
  if (namesBothOutcomes && eventCounts && /分母|\bdenominators?\b/iu.test(question) && (effect || interval)) return 'composite';
  if (!inheritsScope || !effect || !interval || /单项|单一|死亡|病死|住院|透析率|肾衰竭率|\bmortality\b|\bdeaths?\b/iu.test(question)) return;
  const denominators = /分母|分析人数|分析例数|组别人数|各组人数|分组人数|\bdenominators?\b|\bnumbers? analy[sz]ed\b/iu.test(question);
  const absolute = /绝对(?:效应|风险差|风险降低)|治疗获益人数|\babsolute (?:effect|risk difference|risk reduction)\b|\bNNT\b/iu.test(question);
  if ((eventCounts && denominators) || (eventProportions && (absolute || denominators))) return 'composite';
}

export function ckdCoverageFields(question: string, sources: Source[], taskQuestion?: string): OutcomeCoverageField[] | undefined {
  const kind = ckdCoverageKind(question, taskQuestion);
  if (kind === 'slope') return slopeFields(sources);
  if (kind === 'composite') return compositeFields(sources);
}

export function empaOverallChronicSlope(source: Source): OutcomeCoverageField | undefined {
  return source.research?.pmid === empaSlopePmid ? slopeFields([source]).find(row => row.label === 'EMPA-KIDNEY｜总体慢性斜率') : undefined;
}
