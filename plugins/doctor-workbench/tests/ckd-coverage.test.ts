import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ckdCoverageFields, ckdCoverageKind } from '../src/ckd-coverage.ts';
import { ckdRegulatoryReports } from '../src/ckd-regulatory.ts';
import { applyCoverageFields } from '../src/research-coverage-audit.ts';
import { numericProvenance } from '../src/research-outcomes.ts';
import { blockText } from '../src/source-evidence.ts';
import type { Source, SourceBlock } from '../src/types.ts';

const composites = '区分主要复合终点、肾脏特异性复合终点及各组成事件，提取无糖尿病人群事件数、分母、风险比及95%置信区间；可获得时报告绝对风险差，并说明随访期限。';
const slopes = '提取总体及无糖尿病人群的eGFR变化证据，区分初始下降、总斜率与慢性斜率；明确分析时段、单位、效应及不确定性。';

function paper(pmid: string, text: string): Source {
  return { id: `pmid-${pmid}`, name: 'CKD test snapshot', text, sha256: `hash-${pmid}`, acquired: 'abstract', research: { kind: 'paper', pmid, nctIds: [] } };
}

const dapa = paper('33338413', [
  'Patients were randomly assigned (1:1) to dapagliflozin 10 mg once daily or matching placebo.',
  'Secondary efficacy outcomes were a kidney-specific composite (the same as the primary outcome but excluding cardiovascular death).',
  'In this study, we conducted a prespecified subgroup analysis of the DAPA-CKD primary and secondary endpoints by presence or absence of type 2 diabetes.',
  '4304 participants were randomly assigned (2152 to dapagliflozin and 2152 to placebo) and were followed up for a median of 2·4 years.',
  'The relative risk reduction for the primary composite outcome with dapagliflozin was consistent in participants with type 2 diabetes (hazard ratio [HR] 0·64, 95% CI 0·52-0·79) and those without diabetes (0·50, 0·35-0·72; p interaction =0·24). Similar findings were seen for the secondary outcomes: kidney-specific composite outcome (0·57 [0·45-0·73] vs 0·51 [0·34-0·75]; P interaction =0·57).',
].join('\n'));
const empa = paper('36331190', 'A total of 6609 patients underwent randomization. During a median of 2.0 years of follow-up, the primary outcome occurred in 432 of 3304 patients versus 558 of 3305 (hazard ratio 0.72; 95% CI 0.64 to 0.82). Results were consistent among patients with or without diabetes.');
const review = paper('36351458', 'Standardised kidney progression. EMPA-KIDNEY, no diabetes: 119/1779 versus 157/1790, HR 0.74 (95% CI 0.59–0.95).');
const empaSlope = paper('38061371', [
  'We explored the effects of 10 mg oral empagliflozin once daily versus placebo on the annualised rate of change in estimated glomerular filtration rate (eGFR slope), a tertiary outcome. We studied the acute slope (from randomisation to 2 months) and chronic slope (from 2 months onwards) separately.',
  'Overall, allocation to empagliflozin caused an acute 2·12 mL/min per 1·73 m 2 (95% CI 1·83-2·41) reduction in eGFR, equivalent to a dip in the first 2 months. After this, it halved the chronic slope from -2·75 to -1·37 mL/min per 1·73 m 2 per year (relative difference 50%, 95% CI 42-58).',
].join('\n'));
const dapaSlope = paper('34619108', [
  'From baseline to the end of treatment, dapagliflozin compared with placebo slowed eGFR decline by 0·95 mL/min per 1·73 m 2 per year (95% CI 0·63 to 1·27) in the overall cohort.',
  'Between baseline and end of treatment, the effect of dapagliflozin compared with placebo on the decline of total eGFR slope in patients with type 2 diabetes was 1·18 mL/min per 1·73 m 2 per year (0·79 to 1·56) and without type 2 diabetes was 0·46 mL/min per 1·73 m 2 per year (-0·10 to 1·03; p interaction =0·040).',
].join('\n'));

function empaDocument(part: 'article' | 'supplement', rows: Pick<SourceBlock, 'text' | 'heading' | 'page'>[]): Source {
  const id = empaSlope.id + '-' + part;
  const blocks = rows.map((row, i) => ({ ...row, id: 'b' + (i + 1), paragraph: i + 1 }));
  return {
    ...empaSlope, id, acquired: 'fulltext', text: blockText(blocks), sha256: id,
    literatureDocument: { paperSourceId: empaSlope.id, part, provider: 'PMC', version: 'PMC7615591.358', license: 'CC BY 4.0',
      ...(part === 'supplement' ? { file: 'EMS193625-supplement-Supplement.pdf' } : {}) },
    evidence: { publisher: 'PMC', region: '国际', originalSha256: 'original-' + id, selection: 'complete', currentness: 'unconfirmed', blocks },
  };
}

const empaBody = empaDocument('article', [
  { heading: 'Methods', text: 'Participants were randomly allocated to receive empagliflozin (10 mg once daily) or matching placebo.' },
  { heading: 'Methods / Outcomes', text: 'Annual rate of change in eGFR calculated separately for the period from baseline to the final follow-up visit (i.e. “total slope”) and for the period from 2 months to the final follow-up visit (i.e. “chronic slope”) were tertiary outcomes in the original protocol, with exploratory analyses of these outcomes pre-specified. Acute dips in eGFR were calculated as the difference in eGFR between baseline and the 2 month follow-up visit.' },
  { heading: 'Methods / Statistical analyses', text: 'For subgroup analyses, absolute differences in chronic slopes were calculated and from these relative differences were calculated by dividing the absolute effect and its 95% confidence interval (CI) by the mean slope in the placebo arm.' },
  { heading: 'Results / Effect of empagliflozin on acute changes in eGFR and albuminuria', text: 'Between randomization and the 2 month follow-up visit, the placebo-adjusted ‘acute dip’ in eGFR with empagliflozin was 2.12 (95% CI 1.83–2.41) mL/min/1.73m2, or, in relative terms, 6% (5–6%).' },
  { heading: 'Results / Effect of empagliflozin on chronic eGFR slopes', text: 'Overall, allocation to empagliflozin slowed the rate of decline in eGFR from 2 months to final follow-up (the ‘chronic slope’) by 1·37 (95% CI 1·16–1·59) mL/min/1·73m2/year, which represented a 50% (42–58%) relative reduction in the mean chronic slope. Larger relative effects were observed among those with diabetes than those without diabetes (62% [50–73%] vs 40% [29–51%] respectively, p for heterogeneity 0.0074, Figure 2).' },
  { heading: 'Results / Effect of empagliflozin on total eGFR slopes', text: 'Overall, allocation to empagliflozin slowed the rate of decline in eGFR from baseline to final follow-up by 0.75 (95% CI 0.54-0.96) mL/min/1·73m2/year, which represents a 26% (19-33%) relative reduction in the mean total slope (Figure 2).' },
  { text: 'Figure 1. Effect of allocation to empagliflozin on acute changes in estimated glomerular filtration rate, by key subgroups. The caption describes the heterogeneity tests.' },
  { text: 'Figure 2. Absolute and relative effects of allocation to empagliflozin on ‘total slopes’ and ‘chronic slopes’, by pre-specified diabetes subgroup, and post-hoc expanded eGFR and uACR subgroupsP values for test of heterogeneity for chronic slopes are 0.0085, 0.0013 and <0.0001 respectively.' },
]);
const slopeFigureLines = [
  "Webfigure 2: Absolute and relative effects of allocation to empagliflozin on 'total slopes' and 'chronic slopes',",
  'by diabetes status', 'Mean (SE) slope', '(mL/min/1.73m²/yr)', 'Empagliflozin   Placebo',
  'Absolute difference', '(95% CI)', 'Relative difference, %', '(95% CI)',
  'Difference in mean eGFR slopes (mL/min/1.73m²/yr)   Difference in slopes as a percentage of the placebo slope, %',
  'CHRONIC SLOPE', 'Diabetes mellitus', 'No diabetes   −27%   −1.66 (0.11)   −2.75 (0.11)   1.09 (0.79, 1.39)',
  'All participants   −19%   −1.37 (0.08)   −2.75 (0.08)   1.37 (1.16, 1.59)',
  'TOTAL SLOPE', 'Diabetes mellitus', 'No diabetes   −27%   −2.30 (0.10)   −2.92 (0.10)   0.62 (0.33, 0.91)',
  'All participants   −19%   −2.16 (0.08)   −2.92 (0.08)   0.75 (0.54, 0.96)',
];
const empaSlopeFigure = empaDocument('supplement', slopeFigureLines.map(text => ({ text, page: 22 })));

test('CKD composite fields retain supported estimates and never borrow from the overall or review endpoint', () => {
  const rows = ckdCoverageFields(composites, [dapa, empa, review])!;
  assert.equal(rows.length, 10);
  const verified = rows.filter(row => row.status === '已核对');
  assert.equal(verified.length, 4);
  assert.match(verified[0]!.finding!, /HR 为 0\.50（95% CI 0\.35 至 0\.72）/u);
  assert.match(verified[1]!.finding!, /0\.51（区间 0\.34 至 0\.75）/u);
  assert.doesNotMatch(verified[1]!.finding!, /95%/u);
  assert.match(verified[2]!.finding!, /总体.*2\.4 年/u);
  assert.match(verified[3]!.finding!, /总体.*2\.0 年/u);
  assert.ok(rows.filter(row => row.status === '待补原始材料').every(row => row.needed && !row.finding && !row.refs.length));
  assert.ok(verified.every(row => row.refs.every(ref => ref.location?.snapshotSha256 && ref.sourceId !== review.id)));
  const invalidOrder = { ...dapa, text: dapa.text.replace('and those without diabetes', 'and those with kidney disease') };
  const noDirectResult = ckdCoverageFields(composites, [invalidOrder, empa, review])!;
  assert.equal(noDirectResult[0]!.status, '待补原始材料');
  assert.equal(noDirectResult[1]!.status, '待补原始材料');
});

test('EMA results are labelled as assessment text and denominator fields keep their original-material gap', () => {
  const regulatory = (key: keyof typeof ckdRegulatoryReports, paragraphs: [number, string][]): Source => {
    const entry = ckdRegulatoryReports[key];
    const blocks = paragraphs.map(([page, text], i) => ({ id: 'b' + (i + 1), paragraph: 1, page, text }));
    return { id: 'ema-' + key, name: entry.title, url: entry.href, sha256: 'hash-' + key, text: blockText(blocks), acquired: 'fulltext',
      evidence: { publisher: 'European Medicines Agency (EMA)', region: '欧盟', edition: entry.edition, currentness: 'unconfirmed',
        originalSha256: entry.sha256, selection: 'excerpts', blocks } };
  };
  const dapaReport = regulatory('dapa', [
    [48, 'The reduction on the incidence of the primary endpoint was consistent in subgroups of patients with T2DM (HR 0.64 [95% CI 0.52, 0.79]) and without diabetes (HR 0.50 [95% CI 0.35, 0.72])'],
    [51, 'The benefit of dapagliflozin on the secondary endpoint renal composite without CV death was consistent between subgroups of patients with T2DM (HR 0.57 [95% CI 0.45, 0.73]) and without diabetes (HR 0.51 [95% CI 0.34, 0.75])'],
  ]);
  const empaReport = regulatory('empa', [
    [47, 'Further, although the primary results did appear to be consistent across the key subgroup of baseline eGFR, this appeared less consistent for diabetes status and albuminuria level. In non-diabetic patients, the effect was slightly less apparent (HR 0.82 (0.68, 0.99) vs diabetic (HR 0.64 (0.54, 0.77), although the p-value for interaction did not reach significance (0.0598).'],
  ]);
  const rows = ckdCoverageFields(composites, [dapa, empa, dapaReport, empaReport])!;
  assert.equal(rows.length, 10);
  assert.equal(rows.filter(row => row.status === '已核对').length, 5);
  assert.ok(rows[0].refs.every(ref => ref.sourceId === dapa.id));
  assert.match(rows[1].finding!, /EMA 审评正文.*0\.51（95% CI 0\.34 至 0\.75）/u);
  assert.equal(rows[1].refs[0].location?.page, 51);
  assert.match(rows[5].finding!, /EMA 审评正文.*0\.82（区间 0\.68 至 0\.99）.*P = 0\.0598.*置信水平待期刊原图确认/u);
  assert.doesNotMatch(rows[5].finding!, /95%/u);
  assert.ok(rows[5].refs.every(ref => ref.sourceId === empaReport.id && ref.location?.page === 47));
  assert.ok([rows[2], rows[3], rows[6], rows[7], rows[9]].every(field => field.status === '待补原始材料' && !field.finding));
  const reportsOnly = ckdCoverageFields(composites, [dapaReport, empaReport])!;
  assert.equal(reportsOnly.filter(row => row.status === '已核对').length, 3);
  assert.match(reportsOnly[0].finding!, /EMA 审评正文.*0\.50（95% CI 0\.35 至 0\.72）/u);
});

test('CKD slope fields preserve the phase, signed measurements, units and limits of a screened snapshot', () => {
  const rows = ckdCoverageFields(slopes, [empaSlope, dapa, empa, review])!;
  assert.equal(rows.length, 12);
  const verified = rows.filter(row => row.status === '已核对');
  assert.equal(verified.length, 2);
  assert.match(verified[0]!.finding!, /第 2 个月.*2\.12 mL\/min\/1\.73 m²（95% CI 1\.83 至 2\.41）/u);
  assert.match(verified[1]!.finding!, /安慰剂组 -2\.75.*恩格列净组 -1\.37 mL\/min\/1\.73 m²\/年.*95% CI 42 至 58/u);
  assert.ok(verified.every(row => row.refs.every(ref => ref.location?.snapshotSha256 === empaSlope.sha256)));
  assert.equal(numericProvenance(verified[1]!.finding!.replace('-1.37', '1.37'), verified[1]!.refs), false);
  assert.equal(numericProvenance(verified[0]!.finding!.replace('1.83', '-1.83'), verified[0]!.refs), false);
  assert.ok(rows.filter(row => row.label.startsWith('DAPA-CKD') || row.label.includes('无糖尿病')).every(row => row.status === '待补原始材料'));
  const rerun = ckdCoverageFields(slopes, [empaSlope, dapaSlope])!;
  const dapaTotal = rerun.find(row => row.label === 'DAPA-CKD｜无糖尿病总斜率')!;
  assert.equal(dapaTotal.status, '已核对');
  assert.match(dapaTotal.finding!, /0\.46 mL\/min\/1\.73 m²\/年（区间 -0\.10 至 1\.03）/u);
  assert.equal(numericProvenance(dapaTotal.finding!.replace('-0.10', '0.10'), dapaTotal.refs), false);
});

test('the acquired EMPA-KIDNEY manuscript adds overall total slope and a correctly labelled subgroup relative effect', () => {
  const fields = ckdCoverageFields(slopes, [empaBody, review])!;
  const [acute, total, chronic, noDiabetesAcute, noDiabetesTotal, noDiabetesChronic] = fields.slice(6);
  assert.equal(fields.filter(row => row.status === '已核对').length, 4);
  assert.match(acute.finding!, /2\.12 mL\/min\/1\.73 m²（95% CI 1\.83 至 2\.41）/u);
  assert.match(total.finding!, /基线至末次随访.*0\.75 mL\/min\/1\.73 m²\/年（95% CI 0\.54 至 0\.96）/u);
  assert.match(chronic.finding!, /第 2 个月至末次随访.*1\.37 mL\/min\/1\.73 m²\/年（95% CI 1\.16 至 1\.59）/u);
  assert.equal(noDiabetesAcute.status, '有材料待核对');
  assert.match(noDiabetesAcute.needed!, /图 1.*图内数值/u);
  assert.equal(noDiabetesAcute.refs[0]?.location?.blockId, 'b7');
  assert.equal(noDiabetesTotal.status, '有材料待核对');
  assert.equal(noDiabetesTotal.refs[0]?.location?.blockId, 'b8');
  assert.match(noDiabetesChronic.finding!, /相对减缓 40%（报告区间 29 至 51%/u);
  assert.doesNotMatch(noDiabetesChronic.finding!, /mL\/min/u);
  assert.ok(fields.flatMap(row => row.refs).every(ref => ref.location?.snapshotSha256 === empaBody.sha256));
});

test('same-version PDF text rows recover no-diabetes absolute estimates without borrowing another phase or population', () => {
  const fields = ckdCoverageFields(slopes, [empaBody, empaSlopeFigure])!;
  assert.equal(fields.filter(row => row.status === '已核对').length, 5);
  const [subgroupAcute, subgroupTotal, subgroupChronic] = fields.slice(-3);
  assert.equal(subgroupAcute.status, '有材料待核对');
  assert.match(subgroupTotal.finding!, /基线至末次.*绝对组间差为 0\.62 mL\/min\/1\.73 m²\/年（报告区间 0\.33 至 0\.91）/u);
  assert.match(subgroupChronic.finding!, /第 2 个月.*绝对组间差为 1\.09 mL\/min\/1\.73 m²\/年（报告区间 0\.79 至 1\.39）/u);
  for (const [field, id] of [[subgroupTotal, 'b17'], [subgroupChronic, 'b13']] as const) {
    const figureRow = field.refs.find(ref => ref.sourceId === empaSlopeFigure.id && ref.location?.blockId === id);
    assert.equal(figureRow?.location?.page, 22);
    assert.equal(figureRow?.location?.snapshotSha256, empaSlopeFigure.sha256);
    assert.match(figureRow!.quote, /^No diabetes/u);
  }
  const outcome = applyCoverageFields({ question: slopes, boundary: '各时段分列。', refs: [] }, fields);
  assert.equal(outcome.status, '部分回答');
  assert.ok(numericProvenance(outcome.answer!, outcome.refs));
  assert.equal(numericProvenance(subgroupTotal.finding!.replace('0.62', '0.75'), subgroupTotal.refs), false);
  assert.equal(numericProvenance(subgroupChronic.finding!.replace('1.09', '-1.09'), subgroupChronic.refs), false);
  for (const incompatible of [
    { ...empaSlopeFigure, literatureDocument: { ...empaSlopeFigure.literatureDocument!, version: 'PMC7615591.1' } },
    empaDocument('supplement', slopeFigureLines.map(text => ({ text: text.replace('Empagliflozin   Placebo', 'Placebo   Empagliflozin'), page: 22 }))),
    empaDocument('supplement', slopeFigureLines.map(text => ({ text: text.replace('by diabetes status', 'by baseline uACR'), page: 22 }))),
    empaDocument('supplement', slopeFigureLines.map(text => ({ text: text.replaceAll('(95% CI)', '(90% CI)'), page: 22 }))),
  ]) {
    const rows = ckdCoverageFields(slopes, [empaBody, incompatible])!;
    assert.equal(rows.at(-2)!.status, '有材料待核对');
    assert.match(rows.at(-1)!.finding!, /相对减缓 40%/u);
    assert.ok(rows.every(row => row.refs.every(ref => ref.sourceId !== incompatible.id)));
  }
});

test('CKD field extraction only applies to the detailed two-trial evidence questions', () => {
  for (const question of [
    '无糖尿病患者肾功能如何，恩格列净有什么风险？',
    '只核对 DAPA-CKD：' + slopes,
    '限定 IgA 肾病：' + slopes,
    '比较两种药哪个好：' + composites,
    '请做用药选择：' + composites,
    '报告糖尿病状态交互作用检验，并核验eGFR、ACR及CKD病因等分层分析的预设性。',
  ]) assert.equal(ckdCoverageFields(question, []), undefined);
  assert.equal(ckdCoverageFields('比较 DAPA-CKD 与 EMPA-KIDNEY：' + composites, [])?.length, 10);
});

test('fresh CKD task-card wording can inherit precise trial and population scope from the original question', () => {
  const parent = '对于无糖尿病的成年慢性肾病患者，SGLT2 抑制剂相较安慰剂在延缓肾功能下降方面证据如何？比较 DAPA-CKD 的无糖尿病预设亚组（PMID 33338413）和 EMPA-KIDNEY（PMID 36331190），并补核 DAPA-CKD 主试验（PMID 32970396）。分别交代无糖尿病人群、肾复合终点定义、效应及安全性证据。';
  const events = '分别提取无糖尿病人群的事件数、分析人数、效应量及95%置信区间；可获得时报告绝对风险差和相应时间范围。总体人群数据单独标注。';
  const phases = '提取eGFR总斜率、慢性斜率及起始治疗后的急性变化，记录估计时段、单位及其与临床复合终点的区别。';
  const sources = [dapa, empa, review];
  assert.equal(ckdCoverageFields(events, sources, parent)?.filter(row => row.status === '已核对').length, 4);
  const withoutSlopeMaterial = ckdCoverageFields(phases, sources, parent)!;
  assert.equal(withoutSlopeMaterial.length, 12);
  assert.ok(withoutSlopeMaterial.every(row => row.status === '待补原始材料'));
  const byPmid = '对于无糖尿病的成年慢性肾病患者，比较 PMID 33338413 和 PMID 36331190 的安慰剂对照结果。';
  assert.equal(ckdCoverageFields(phases, [empaSlope], byPmid)?.filter(row => row.status === '已核对').length, 2);
  for (const invalidParent of [undefined, '比较达格列净和恩格列净的相关论文。', '比较无糖尿病 CKD 中的 DAPA-CKD。', '比较 DAPA-CKD 和 EMPA-KIDNEY 在无糖尿病患者中的证据。', '结合 PMID 33338413、PMID 36331190 核对合并糖尿病的慢性肾病患者。']) {
    assert.equal(ckdCoverageFields(events, sources, invalidParent), undefined);
    assert.equal(ckdCoverageFields(phases, sources, invalidParent), undefined);
  }
  for (const adjacent of ['安全性方面，' + events, '分别提取无糖尿病的单项心血管死亡事件数、分析人数、效应量及95%置信区间。',
    '哪个药更适合我的用药建议？' + events, '只核对 PMID 36331190：' + events, '仅纳入合并糖尿病的患者：' + phases,
    events.replace('及95%置信区间', ''), phases.replace('慢性斜率及', '')]) {
    assert.equal(ckdCoverageFields(adjacent, sources, parent), undefined);
  }
});

test('the two CKD field groups recognize live model wording without claiming the endpoint-definition row', () => {
  const parent = '对于无糖尿病的成年慢性肾病患者，SGLT2 抑制剂相较安慰剂的证据如何？比较 DAPA-CKD（PMID 33338413）和 EMPA-KIDNEY（PMID 36331190）。';
  const slopeRow = '肾功能变化：提取总体及慢性 eGFR 斜率、早期 eGFR 变化，并区分替代结局与临床事件结局。';
  const eventRow = '疗效：分别提取无糖尿病亚组的风险比及95%置信区间、事件比例和可得的绝对效应；需要计算绝对风险差或治疗获益人数时注明方法与时间跨度。';
  const definition = '肾复合终点：逐项核对原文定义、组成事件、事件判定、持续时间或确认间隔，并单独列出无糖尿病亚组所用结局。';
  assert.equal(ckdCoverageKind(slopeRow, parent), 'slope');
  assert.equal(ckdCoverageFields(slopeRow, [empaBody, empaSlopeFigure], parent)?.filter(row => row.status === '已核对').length, 5);
  assert.equal(ckdCoverageKind(eventRow, parent), 'composite');
  assert.equal(ckdCoverageFields(eventRow, [dapa, empa], parent)?.length, 10);
  for (const unrelated of [definition, definition + eventRow, '仅核对无糖尿病亚组单项心血管死亡的风险比、95%置信区间、事件比例和绝对风险差。',
    '给我选药建议：' + eventRow, '仅比较无糖尿病亚组早期 eGFR 变化和慢性 eGFR 斜率。']) {
    assert.equal(ckdCoverageKind(unrelated, parent), undefined);
  }
  assert.equal(ckdCoverageKind(slopeRow), undefined);
  assert.equal(ckdCoverageKind(eventRow), undefined);
});
