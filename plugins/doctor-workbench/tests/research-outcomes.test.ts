import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coveredByRows, fitsOutcome, fourOutcomeQuestions, hfpefOutcomeRows, hfpefSupportingEvidence, numericProvenance, relatedCoverageClaims, resultPassages, reviewCoverageClaims, specificOutcome } from '../src/research-outcomes.ts';
import { readSummitResults, summitSecondaryRows } from '../src/summit-results.ts';
import { paperSource } from '../src/research.ts';
import { validateBrief } from '../src/briefs.ts';
import { buildTrialComparison, comparisonOpening } from '../src/hfpef-comparison.ts';
import { verifiedReadingNumbers } from '../src/research-reading.ts';
import { dapaDiabetesInteraction, dapaPrimaryOutcomeIndex, dapaWithoutDiabetes, hfpefReviewInclusion, hfpefWeightResponderDetails, neoadjuvantEfs } from '../src/research-study-details.ts';
import { summitLabelDocument, summitLabelListing } from '../src/summit-label.ts';
import { readSummitAssessment, summitAssessment, summitHospitalization } from '../src/summit-hospitalization.ts';
import { importPublicSource } from '../src/public-sources.ts';
import { applyCoverageFields, checkedCoverageField, coverageRequirements, retainVerifiedOutcome } from '../src/research-coverage-audit.ts';
import { coverageStatus } from '../src/research-coverage.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import type { Job, Source } from '../src/types.ts';

const question = '请系统调研 GLP-1 受体激动剂治疗肥胖合并射血分数保留型心力衰竭的研究，梳理近五年系统综述与关键随机试验，比较体重、症状、运动能力和心血管结局，指出证据空白，附 DOI 或 PMID。';

test('the SUMMIT first-hospitalization evidence binds its own table, arms, denominator and CI', async () => {
  const text = 'Hospitalization for HF | Tirzepatide 12/364 (3.3%) | Placebo 26/367 (7.1%) | HR 0.44 (95% CI 0.22, 0.87)';
  const block = { id: 'b3', page: 38, paragraph: 3, table: 'Table 11', tableRow: 4, text };
  const source: Source = { id: 'S1', name: 'EMA assessment', text, sha256: 'selected-row-hash', url: summitAssessment.href, acquired: 'fulltext',
    evidence: { publisher: 'European Medicines Agency (EMA)', region: '欧盟', edition: summitAssessment.edition, currentness: 'unconfirmed',
      originalSha256: summitAssessment.sha256, selection: 'excerpts', blocks: [block] } };
  const outcome = summitHospitalization([source]);
  assert.match(outcome?.claim ?? '', /12\/364.*26\/367.*HR 0\.44.*95% CI 0\.22 至 0\.87/u);
  assert.equal(outcome?.refs[0]?.location?.page, 38);
  assert.equal(outcome?.refs[0]?.location?.table, 'Table 11');
  assert.equal(numericProvenance(outcome!.claim.replace('12/364', '12/367'), outcome!.refs), false);
  assert.equal(numericProvenance(outcome!.claim.replace('0.87', '0.98'), outcome!.refs), false);
  const recurrent = { ...source, evidence: { ...source.evidence!, blocks: [{ ...block, page: 39, table: 'Table 12' }] } };
  assert.equal(summitHospitalization([recurrent]), undefined);
  await assert.rejects(readSummitAssessment(new AbortController().signal, async () => new Response('%PDF-new')), /版本已变化/u);
});

test('the reviews use distinct inclusion-table rows and separate included trials from hospitalization contributors', () => {
  const make = (id: string, pmid: string, table: string, text: string, result?: string): Source => ({
    id, name: 'Open review ' + pmid, research: { kind: 'paper', pmid, nctIds: [] }, acquired: 'fulltext',
    text: [text, result].filter(Boolean).join('\n'), sha256: 'review-' + pmid,
    literatureDocument: { provider: 'PMC', part: 'article', paperSourceId: 'paper-' + id, license: 'CC BY 4.0' },
    evidence: { publisher: 'PMC', region: '国际', currentness: 'unconfirmed', originalSha256: 'xml-' + pmid, selection: 'complete',
      blocks: [{ id: 'b1', paragraph: 1, table, tableRow: 1, text }, ...(result ? [{ id: 'b2', paragraph: 2, text: result }] : [])] },
  });
  const behers = make('S1', '41745350', 'Table 2', 'Study | EXSCEL [18] | FLOW [19] | SELECT [20] | STEP-HFpEF [21] | STEP-HFpEF DM [22] | SUMMIT [23]');
  const musa = make('S2', '41906074', 'Table 1', 'Characteristic | SUMMIT (tirzepatide) | STEP-HFpEF (semaglutide) | STEP-HFpEF DM (semaglutide) | SELECT HFpEF subgroup (semaglutide)',
    'Two trials (SUMMIT, SELECT HFpEF subgroup) reported adjudicated first heart failure hospitalization.');
  const [overlap, contributes] = hfpefReviewInclusion([behers, musa]);
  assert.match(overlap?.claim ?? '', /Behers 另纳入 EXSCEL 与 FLOW/u);
  assert.deepEqual(overlap?.refs.map(ref => [ref.sourceId, ref.location?.table]), [['S1', 'Table 2'], ['S2', 'Table 1']]);
  assert.match(contributes?.claim ?? '', /只有 SUMMIT 与 SELECT 亚组/u);
  assert.equal(hfpefReviewInclusion([musa]).length, 1);
  assert.equal(hfpefReviewInclusion([behers, { ...musa, acquired: 'abstract' }]).length, 0);
});

test('STEP weight responses bind each observed cell to its own units, threshold and denominators', () => {
  const trials = [
    { pmid: '37622681', nctId: 'NCT04788511', result: '65.9 | Placebo · 9.5', denominator: '246 | Placebo: 242',
      header: 'Percentage of Participants Achieving 10 Percent (%) Weight Loss (Yes/No) · From baseline (week 0) to end of treatment (week 52) · Percentage of participants · NUMBER' },
    { pmid: '38587233', nctId: 'NCT04916470', result: '147 | Placebo · 29', denominator: '286 | Placebo: 278',
      header: 'Participants Achieving 10% Weight Loss or More (Yes/No) · At Week 52 · Participants · COUNT_OF_PARTICIPANTS' },
  ];
  const sources: Source[] = trials.flatMap(({ pmid, nctId, result, denominator, header }, index) => {
    const blocks = [`${header} · Denominator (Participants): Semaglutide 2.4 mg: ${denominator}`,
      `${header} · Yes · Semaglutide 2.4 mg · ${result}`].map((text, i) => ({ id: `b${i + 1}`, paragraph: i + 1, table: 'Outcome Measures', tableRow: 6, text }));
    return [{ id: `S${index + 1}`, name: pmid, sha256: pmid, text: pmid, acquired: 'abstract', research: { kind: 'paper', pmid, nctIds: [nctId] } },
      { id: `S${index + 3}`, name: nctId, sha256: nctId, text: blocks.map(block => block.text).join('\n'), acquired: 'results',
        trialMaterial: { nctId, part: 'results' }, evidence: { publisher: 'ClinicalTrials.gov', region: 'US', currentness: 'unconfirmed', originalSha256: nctId, selection: 'complete', blocks } }];
  });
  const [step, dm] = hfpefWeightResponderDetails(sources);
  assert.match(step?.claim ?? '', /至少 10%.*65\.9%.*9\.5%.*246 人和 242 人/u);
  assert.match(dm?.claim ?? '', /至少 10%.*147 人.*29 人.*286 人和 278 人/u);
  for (const row of [step!, dm!]) assert.deepEqual(row.refs.map(ref => ref.location?.tableRow), [6, 6]);
  for (const claim of [step!.claim.replace('65.9%', '−65.9%'), step!.claim.replace('65.9%', '65.9 kg'),
    step!.claim.replace('至少 10%', '大于 10%'), dm!.claim.replace('147 人', '147%')]) {
    assert.equal(numericProvenance(claim, claim.includes('STEP-HFpEF DM') ? dm!.refs : step!.refs), false);
  }
  assert.equal(hfpefWeightResponderDetails(sources.filter(row => row.id !== 'S2')).length, 1);
  const source = sources.find(row => row.id === 'S3')!;
  const detached = { ...source, evidence: { ...source.evidence!, blocks: source.evidence!.blocks.map((block, index) => ({ ...block, tableRow: 6 + index })) } };
  assert.equal(hfpefWeightResponderDetails([sources[0]!, detached]).length, 0);
  assert.equal(numericProvenance(step!.claim, step!.refs.map(ref => ({ ...ref, location: undefined }))), false);
});

test('a verified field does not turn an incomplete outcome into a complete answer', () => {
  const source = { id: 'S1', name: 'Prespecified analysis', sha256: 'source-1',
    text: 'The mean change was −2.12 mL/min/1.73 m² at two months.' };
  const ref = evidenceRef(source, source.text)!;
  assert.ok(ref?.location);
  const prompt = '列出初始变化，核对总斜率；不得用总体替代亚组。';
  assert.deepEqual(coverageRequirements(prompt), ['列出初始变化', '核对总斜率']);
  const early = checkedCoverageField('列出初始变化', '初始变化 −2.12 mL/min/1.73 m²。', [ref]);
  const missing = checkedCoverageField('核对总斜率', undefined, [], '补取总斜率按糖尿病状态分层的原始结果表。');
  const invalid = checkedCoverageField('核对总斜率', '总斜率 +2.12 mL/min/1.73 m²。', [ref]);
  assert.equal(early.status, '已核对');
  assert.equal(invalid.status, '有材料待核对');
  assert.equal(invalid.finding, undefined);
  const row = { question: prompt, boundary: '以同一分析集和时点解读。', refs: [] };
  const partial = applyCoverageFields(row, [early, missing]);
  assert.equal(coverageStatus(partial), '部分回答');
  assert.equal(partial.answer, early.finding);
  assert.equal(coverageStatus(applyCoverageFields(row, [missing])), '缺少原始材料');
  assert.equal(coverageStatus(applyCoverageFields(row, [early])), '完整回答');
  assert.equal(coverageStatus({ ...row, status: '已有依据待整理' }), '已有依据待整理');
  const retained = retainVerifiedOutcome({ ...partial, refs: [ref] }, [missing]);
  assert.deepEqual(retained.map(field => field.status), ['已核对', '待补原始材料']);
  assert.equal(retained[0]!.finding, early.finding);
});

test('the explicitly labelled DAPA-CKD comparison binds the nondiabetic effect to its own confidence interval', () => {
  const source = { id: 'S2', name: 'DAPA-CKD subgroup report', sha256: 'verified-abstract', acquired: 'abstract',
    research: { kind: 'paper', pmid: '33338413', nctIds: ['NCT03036150'] }, text: [
      'We conducted a prespecified subgroup analysis of the DAPA-CKD primary and secondary endpoints by presence or absence of type 2 diabetes.',
      'Patients were randomly assigned (1:1) to dapagliflozin 10 mg once daily or matching placebo.',
      'FINDINGS: The relative risk reduction for the primary composite outcome with dapagliflozin was consistent in participants with type 2 diabetes (hazard ratio [HR] 0·64, 95% CI 0·52-0·79) and those without diabetes (0·50, 0·35-0·72; p interaction =0·24).',
      'Effects differed by primary kidney disease, including diabetic nephropathy (P interaction =0·53).',
    ].join('\n') } satisfies Source;
  const effect = dapaWithoutDiabetes([source]);
  assert.match(effect?.claim ?? '', /HR 为 0\.50（95% CI 0\.35 至 0\.72）/u);
  assert.ok(effect?.refs.every(ref => ref.location?.snapshotSha256 === source.sha256));
  for (const edit of ['90% CI 0.35 至 0.72', '95% CI 0.52 至 0.72', '95% CI −0.35 至 0.72']) {
    assert.equal(numericProvenance('HR 0.50（' + edit + '）', effect!.refs), false);
  }
  assert.equal(dapaWithoutDiabetes([{ ...source, text: source.text.replace('without diabetes', 'without another condition') }]), undefined);
  const interaction = dapaDiabetesInteraction([source])!;
  assert.match(interaction.claim, /交互检验 P = 0\.24/u);
  assert.doesNotMatch(interaction.claim, /0\.53/u);
  assert.equal(numericProvenance(interaction.claim.replace('0.24', '0.53'), interaction.refs), false);
  const question = '糖尿病状态的交互作用检验：区分亚组疗效与交互作用';
  const passages = resultPassages(source, question);
  assert.equal(passages.length, 1);
  assert.ok(fitsOutcome(question, interaction.claim, passages));
  assert.equal(dapaDiabetesInteraction([{ ...source, text: source.text.replace('p interaction =0·24', 'p =0·24') }]), undefined);
});

test('no event-free survival row borrows overall-survival estimates or changes the confidence level', () => {
  const source: Source = { id: 'S1', name: 'CheckMate 816 primary report', sha256: 'trial-result-snapshot', acquired: 'abstract',
    research: { kind: 'paper', pmid: '35403841', nctIds: ['NCT02998528'] }, text: [
      'RESULTS: The median event-free survival was 30.1 months with nivolumab plus chemotherapy and 20.2 months with chemotherapy alone (hazard ratio for disease progression, disease recurrence, or death, 0.62; 97.38% CI, 0.42 to 0.90).',
      'Overall survival estimates yielded a hazard ratio of 0.57 (99.67% CI, 0.30 to 1.07).',
    ].join('\n') };
  const question = '无事件生存（EFS）：时间与效应量';
  const [row] = neoadjuvantEfs([source]);
  assert.match(row.claim, /30\.1 个月对 20\.2 个月.*HR 为 0\.62（97\.38% CI 0\.42/u);
  assert.ok(fitsOutcome(question, row.claim, row.refs));
  assert.ok(row.refs.every(ref => ref.location?.snapshotSha256 === source.sha256));
  assert.equal(numericProvenance(row.claim.replace('97.38%', '95%'), row.refs), false);
  const refs = resultPassages(source, question);
  assert.equal(refs.length, 1);
  assert.doesNotMatch(refs[0].quote, /0\.57/u);
  assert.deepEqual(neoadjuvantEfs([{ ...source, text: source.text.split('\n')[1] }]), []);
});

test('the DAPA-CKD primary result goes to the subgroup composite question even without an effect keyword', () => {
  assert.equal(dapaPrimaryOutcomeIndex(['糖尿病状态疗效交互作用', '无糖尿病人群的肾复合终点：核对定义', '肾保护疗效']), 1);
  assert.equal(dapaPrimaryOutcomeIndex(['无糖尿病亚组肾脏特异性复合终点', '安全性与疗效', '无糖尿病的心血管效应']), -1);
  assert.equal(dapaPrimaryOutcomeIndex(['收入人群', '无糖尿病的治疗效应']), 1);
  const combined = '亚组效应：核验无糖尿病分析是否预设、糖尿病状态交互作用及统计效能';
  assert.equal(specificOutcome(combined), 'diabetes-interaction');
  assert.equal(dapaPrimaryOutcomeIndex([combined]), -1);
  assert.equal(specificOutcome('亚组效应：只比较糖尿病亚组的风险比'), undefined);
  assert.equal(specificOutcome('生存结局：分别核对 EFS 和 OS'), undefined);
  assert.equal(specificOutcome('生存结局：核对无事件生存的组间差'), 'efs');
});

test('a label table CI is checked against the interval printed on its result row', () => {
  const evidence = [{ sourceId: 'S20', quote: '与安慰剂相比的差异 [95%\nCI] 30.3 ** [20.3, 40.3]' }];
  assert.equal(numericProvenance('组间差 30.3（95% CI 20.3 至 40.3）', evidence), true);
  assert.equal(numericProvenance('组间差 30.3（90% CI 20.3 至 40.3）', evidence), false);
  assert.equal(numericProvenance('组间差 30.3（95% CI −20.3 至 40.3）', evidence), false);
});

test('the issuer listing follows the original PDF for the selected device and refuses a foreign destination', () => {
  const original = '/file/raw/11111111-2222-3333-4444-555555555555/label.pdf';
  const script = (link: string) => '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props: { pageProps: { medicalBooks: [
    { Status: true, Name: '产品说明书（多剂量预装笔式注射器）', ApprovalDate: '2026-09-20', OriginalBookLink: link },
    { Status: true, Name: '产品说明书（预填充注射笔）', ApprovalDate: '2026-11-01', OriginalBookLink: '/other-device' },
  ] } } }) + '</script>';
  assert.deepEqual(summitLabelDocument(script(original)), { date: '2026-09-20', url: new URL(original, summitLabelListing).href });
  assert.throws(() => summitLabelDocument(script('https://example.org' + original)), /原发布页面/u);
});

test('a permission-restricted society guideline remains an official entry without fetching its text', async () => {
  await assert.rejects(importPublicSource('https://www.escardio.org/guidelines/clinical-practice-guidelines/all-esc-practice-guidelines/heart-failure/',
    new AbortController().signal, async () => assert.fail('should retain the link without fetching it')), /出版方许可/u);
});

test('the four required labels are stable independently of the model task card', () => {
  const result = fourOutcomeQuestions(['体重与运动：临床改善', '症状与健康状态：KCCQ', '运动能力', '心血管结局：住院与死亡', '安全性：停药']);
  assert.deepEqual(result.map(item => item.split('：')[0]), ['体重', '症状', '运动能力', '心血管结局', '安全性']);
  assert.deepEqual(fourOutcomeQuestions(result), result);
});

test('a verified walking result goes into coverage independently of the writer and preserves sign, unit and interval', () => {
  const source: Source = { ...paperSource({
    title: 'Semaglutide in Patients with Heart Failure with Preserved Ejection Fraction and Obesity.',
    abstract: [
      'METHODS: We randomly assigned 529 patients with heart failure and a BMI of at least 30 to semaglutide or placebo for 52 weeks.',
      'The dual primary end points were the change in KCCQ-CSS and the change in body weight. Confirmatory secondary end points included the change in 6-minute walk distance.',
      'RESULTS: The change in the 6-minute walk distance favored the intervention (estimated difference, 20.3 m; 95% CI, 8.6 to 32.1). NCT04788511.',
    ].join('\n'),
    pmid: '37622681', doi: '10.1056/NEJMoa2306963', pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/37622681/', pmcUrl: '', europePmcUrl: '', doiUrl: '',
    design: 'Randomized Controlled Trial', year: '2023', journal: 'Example', pubTypes: [], sources: ['Test'],
  }, '2026-11-25T00:00:00Z'), id: 'S7' };
  const job = { kind: 'literature', notes: question, sources: [source] } as Job;
  const rows = hfpefOutcomeRows(job, [source]);
  const walk = coveredByRows(rows, '运动能力', 2);
  assert.equal(walk?.status, '已回答');
  assert.match(walk!.answer!, /20\.3 m/);
  assert.ok(walk!.refs.every(ref => ref.sourceId === 'S7' && ref.location?.snapshotSha256 === source.sha256));
  assert.equal(numericProvenance(walk!.answer!.replace('+20.3 m', '−20.3 m'), walk!.refs), false);
  assert.equal(numericProvenance(walk!.answer!.replace('20.3 m', '20.3 cm'), walk!.refs), false);
  assert.equal(numericProvenance(walk!.answer!.replace('6 分钟', '6 小时'), walk!.refs), false);
  assert.equal(numericProvenance(walk!.answer!.replace('至 32.1', '至 33.1'), walk!.refs), false);
  assert.equal(coveredByRows(hfpefOutcomeRows(job, [{...source, acquired:'metadata'}]), '运动能力', 2), undefined);
  const comparison = buildTrialComparison(rows, [source]);
  assert.deepEqual(comparison?.columns.map(column => column.name), ['STEP-HFpEF', 'STEP-HFpEF DM', 'SUMMIT']);
  assert.deepEqual(comparison?.rows.map(row => row.cells.map(cell => cell?.value ?? null)),
    [[null, null, null], [null, null, null], ['+20.3 m', null, null], [null, null, null]]);
});

test('the matrix retains separate event estimands, verified time points and boundaries for the death result', () => {
  const trial = (id: string, pmid: string, abstract: string): Source => ({
    ...paperSource({ title: 'Registered randomized trial', abstract, pmid, doi: '', pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/',
      pmcUrl: '', europePmcUrl: '', doiUrl: '', design: 'Randomized Controlled Trial', year: '2024', journal: 'Example', pubTypes: [], sources: ['Test'] },
    '2026-11-25T00:00:00Z'), id,
  });
  const step = trial('S1', '37622681', [
    'METHODS: We randomly assigned 529 patients with heart failure and a BMI of at least 30 to semaglutide or placebo for 52 weeks.',
    'The dual primary end points were the change in KCCQ-CSS and the change in body weight.',
    'A hierarchical composite end point that included death, heart failure events, and differences in the change in the KCCQ-CSS and 6-minute walk distance was a confirmatory secondary end point.',
    'RESULTS: The hierarchical composite end point favored intervention (win ratio, 1.72; 95% CI, 1.37 to 2.15; P<0.001). NCT04788511.',
  ].join(' '));
  const summit = trial('S2', '39555826', [
    'METHODS: We randomly assigned 731 patients with heart failure, an ejection fraction of at least 50% and a BMI of at least 30 to tirzepatide or placebo for at least 52 weeks.',
    'The two primary end points were a composite of adjudicated death from cardiovascular causes or a worsening heart-failure event and the change in KCCQ-CSS (better quality of life).',
    'RESULTS: The median duration of follow-up was 104 weeks. The composite event occurred in 36 patients (9.9%) with tirzepatide and 56 patients (15.3%) with placebo (hazard ratio, 0.62; 95% confidence interval [CI], 0.41 to 0.95).',
    'Worsening heart-failure events occurred in 29 patients (hazard ratio, 0.54; 95% CI, 0.34 to 0.85), and death occurred in 8 and 5 patients (hazard ratio, 1.58; 95% CI, 0.52 to 4.83).',
    'The between-group difference, 6.9; 95% CI, 3.3 to 10.6, was from the KCCQ-CSS. NCT04847557.',
  ].join(' '));
  const sources = [step, summit];
  const job = { kind: 'literature', notes: question, sources } as Job;
  const comparison = buildTrialComparison(hfpefOutcomeRows(job, sources), sources)!;
  const cells = comparison.rows[3]!.cells;
  assert.deepEqual(cells.map(cell => cell?.value ?? null), ['1.72', null, '0.62']);
  assert.match(cells[0]!.label, /胜比.*52 周/);
  assert.match(cells[2]!.label, /104 周.*HR/);
  assert.ok(cells[2]!.refs.some(ref => ref.quote.includes('104 weeks') && ref.location?.snapshotSha256 === summit.sha256));
  assert.match(comparisonOpening([], comparison, sources)[0]!.claim, /单项心血管死亡的估计仍不精确/);
  const reading = { lead: [], highlights: [], milestones: [], questions: [], comparison };
  assert.ok(verifiedReadingNumbers(reading));
  cells[2]!.interval = '95% CI 0.34 至 0.85';
  assert.equal(verifiedReadingNumbers(reading), false);
});

test('an indexed, relevant review can be included at the abstract level with a known boundary', () => {
  const abstract = 'We performed a meta-analysis of randomised controlled trials (RCTs) assessing GLP-1 RAs in obese patients with HFpEF.';
  const source = { ...paperSource({ title: 'Systematic review', abstract, pmid: '40937512', doi: '', pubmedUrl: '', europePmcUrl: '', doiUrl: '', pmcUrl: '',
    design: 'Systematic Review', year: '2025', journal: 'Example', pubTypes: [], sources: ['Test'] }, '2026-11-25T00:00:00Z'), id: 'S3' };
  assert.equal(hfpefSupportingEvidence(source)?.ref.location?.snapshotSha256, source.sha256);
  assert.equal(hfpefSupportingEvidence({ ...source, acquired: 'metadata' }), undefined);
});

test('a checked review can fill an omission without duplicating a review already discussed', () => {
  const abstract = 'Studies evaluating GLP-1RA in combination with glucose-dependent insulinotropic polypeptide (GIP) were also included. The analyzed outcomes included cardiovascular (CV) death, worsening HF events and their composite.';
  const source = { ...paperSource({ title: 'GLP-1 in Heart Failure with Mildly Reduced or Preserved Ejection Fraction', abstract, pmid: '39993464', doi: '', pubmedUrl: '', europePmcUrl: '', doiUrl: '', pmcUrl: '',
    design: 'Systematic Review', year: '2025', journal: 'Example', pubTypes: [], sources: ['Test'] }, '2026-11-25T00:00:00Z'), id: 'S3' };
  const claims = reviewCoverageClaims([source], new Set());
  assert.equal(claims.length, 1);
  assert.ok(claims[0]!.refs.every(ref => ref.location?.snapshotSha256 === source.sha256));
  assert.deepEqual(reviewCoverageClaims([source], new Set(['39993464'])), []);
  assert.deepEqual(reviewCoverageClaims([{ ...source, acquired: 'metadata' }], new Set()), []);
});

test('an already acquired mechanism result restores the related research section with its original sign', () => {
  const abstract = 'In this double-blind, placebo-controlled trial, we randomly assigned patients with HFpEF and obesity to semaglutide or placebo. ' +
    'The primary outcome was the change in invasively measured pulmonary artery wedge pressure (PAWP) during low-intensity exercise. ' +
    'The groups differed (estimated difference, -10.6 mmHg; 95% CI: -13.3 to -8.0).';
  const source = { ...paperSource({ title: 'CAMEO-SEMA', abstract, pmid: '43000472', doi: '', pubmedUrl: '', europePmcUrl: '', doiUrl: '', pmcUrl: '',
    design: 'Randomized Controlled Trial', year: '2026', journal: 'Example', pubTypes: [], sources: ['Test'] }, '2026-11-25T00:00:00Z'), id: 'S3' };
  const restored = relatedCoverageClaims([source], new Set());
  assert.match(restored[0]!.claim, /−10\.6 mmHg/);
  assert.ok(restored[0]!.refs.every(ref => ref.location?.snapshotSha256 === source.sha256));
  assert.deepEqual(relatedCoverageClaims([source], new Set(['43000472'])), []);
  assert.deepEqual(relatedCoverageClaims([{ ...source, text: source.text.replace('-10.6 mmHg', '+10.6 mmHg') }], new Set()), []);
});

test('posted trial results require verified groups and cannot promote registration metadata', async () => {
  const signal = AbortSignal.timeout(1000);
  const raw = { protocolSection: { identificationModule: { nctId: 'NCT04847557', briefTitle: 'The SUMMIT Trial' } },
    resultsSection: { outcomeMeasuresModule: { outcomeMeasures: [{
      type: 'SECONDARY', reportingStatus: 'POSTED', timeFrame: 'Baseline, Week 52', title: 'Percent Change From Baseline in Body Weight',
      groups: [{ id: 'A', title: 'Tirzepatide - MTD' }, { id: 'B', title: 'Placebo' }],
      analyses: [{ groupIds: ['A', 'B'], paramType: 'LS Mean Difference', ciPctValue: '95', paramValue: '-11.62', ciLowerLimit: '-12.85', ciUpperLimit: '-10.38' }],
    }] } } };
  const fetcher = async () => new Response(JSON.stringify(raw));
  const source = { ...await readSummitResults(signal, fetcher), id: 'S1' };
  const trials = [{ outcome: '症状', status: '已取得依据', studyType: 'SUMMIT 主随机试验', population: '肥胖 HFpEF', followUp: '', finding: '', refs: [] }] as const;
  const rows = summitSecondaryRows([source], trials.map(row => ({ ...row, refs: [] })));
  assert.equal(rows[0]?.outcome, '体重');
  assert.ok(numericProvenance(rows[0]!.finding, rows[0]!.refs));
  const draft = { kind: 'literature', title: '结果核对', summary: '已读取正式结果表。', sections: [{ title: '研究结果', content: '结果见结局表。', refs: [] }], papers: [], checks: [], faqs: [], missing: ['论文正文待核。'], reviewNotes: ['人工复核。'], outcomes: rows };
  const job = { kind: 'literature', sources: [source] } as Job;
  assert.equal(validateBrief(draft, job).outcomes?.[0]?.status, '已取得依据');
  assert.throws(() => validateBrief(draft, { ...job, sources: [{ ...source, acquired: 'metadata' }] }), /需要研究摘要/);
  raw.resultsSection.outcomeMeasuresModule.outcomeMeasures[0]!.analyses[0]!.groupIds.reverse();
  await assert.rejects(readSummitResults(signal, fetcher), /没有可定位/);
});
