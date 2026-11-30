import assert from 'node:assert/strict';
import test from 'node:test';
import { numericProvenance } from '../src/research-outcomes.ts';
import { readingPapers } from '../src/research-reading.ts';
import { milestoneDateLabel } from '../src/research-reading-labels.ts';
import { guidelineRelations, studyRelations } from '../src/research-relations.ts';
import { blockText } from '../src/source-evidence.ts';
import type { Source, SourceBlock } from '../src/types.ts';

function paper(id: string, pmid: string, name: string, method: string, nctIds: string[] = [], doi?: string): Source {
  return {
    id, name, url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    sha256: 'snapshot-' + id, acquired: 'abstract', text: [name, `PMID：${pmid}；DOI：${doi ?? ''}`, method].join('\n'),
    research: { kind: 'paper', pmid, nctIds, doi, year: '2024', design: 'Randomized Controlled Trial' },
  };
}

function original(id: string, blocks: Pick<SourceBlock, 'text' | 'heading' | 'page' | 'table' | 'tableRow'>[]): Source {
  const located = blocks.map((block, index) => ({ ...block, id: 'b' + (index + 1), paragraph: index + 1 }));
  return { id, name: 'Original document', text: blockText(located), sha256: 'snapshot-' + id, acquired: 'fulltext',
    evidence: { publisher: 'Test publisher', region: 'Test region', currentness: 'unconfirmed', originalSha256: 'original-' + id,
      selection: 'excerpts', blocks: located } };
}

test('a bibliography entry with a misprinted DOI is matched by exact paper title and year', () => {
  const step = paper('S1', '37622681', 'Semaglutide in Patients with Heart Failure with Preserved Ejection Fraction and Obesity.', '', [],
    '10.1056/NEJMoa2306963');
  const diabetes = paper('S2', '38587233', 'Semaglutide in Patients with Obesity-Related Heart Failure and Type 2 Diabetes.', '', [],
    '10.1056/NEJMoa2313917');
  const guideline = original('S3', [
    { page: 12, heading: '陈述 12 · 证据 103', text: 'STEP-HFpEF DM 研究报告 [103]。' },
    { page: 19, heading: '参考文献 103', text: '[103] Semaglutide in patients with obesity-related heart failure and type 2 diabetes[J]. 2024. DOI: 10.1056/NEJMoa2306963.' },
    { page: 19, heading: '参考文献 108', text: '[108] Semaglutide in Patients with Heart Failure with Preserved Ejection Fraction and Obesity. 2024. DOI: 10.1056/NEJMoa2306963.' },
  ]);
  const links = guidelineRelations(guideline, [step, diabetes]);
  assert.equal(links.length, 1);
  const [link] = links;
  assert.equal(link.targetId, 'S2');
  assert.match(link.detail, /原文所印 DOI 与论文索引不一致/);
  assert.deepEqual(link.refs.map(ref => [ref.sourceId, ref.location?.page]), [['S3', 12], ['S3', 19], ['S2', undefined]]);
  assert.match(link.refs[1].quote, /NEJMoa2306963/);
  assert.match(link.refs[2].quote, /NEJMoa2313917/);
  assert.ok(numericProvenance(link.detail, link.refs));
});

test('a trial identifier with original punctuation supports registration, and explicit methods support shared participants', () => {
  const nct = 'NCT03036150';
  const parent = paper('S1', '32970396', 'Dapagliflozin in Patients with Chronic Kidney Disease.', `ClinicalTrials.gov number, ${nct}.).`, [nct]);
  const child = paper('S2', '33338413', 'Effects on outcomes by diabetes status', `We conducted a prespecified subgroup analysis of the DAPA-CKD primary and secondary endpoints. This study is registered with ClinicalTrials.gov, ${nct}.`, [nct]);
  const registered = paper('S3', '123456', 'Further results', `Methods were reported previously. Registry ${nct}.`, [nct]);
  const metadataOnly = paper('S4', '567890', 'Further results', 'The trial identifier is absent from the evidence.', [nct]);
  const shared = studyRelations(child, [parent], '合并或亚组分析');
  assert.deepEqual(shared.map(row => [row.kind, row.targetId]), [['共享试验人群', 'S1']]);
  assert.equal(shared[0].refs.length, 3);
  assert.equal(shared[0].refs.at(-1)?.quote, `${nct}.`);
  assert.ok(numericProvenance(shared[0].detail, shared[0].refs));
  assert.deepEqual(studyRelations(registered, [parent], '原试验随访').map(row => row.kind), ['同一试验登记']);
  assert.deepEqual(studyRelations(metadataOnly, [parent], '合并或亚组分析'), []);
  assert.deepEqual(studyRelations(child, [parent], '相关研究'), []);
});

test('inclusion requires a positive list of included studies and a complete study cell', () => {
  const step = paper('S1', '37622681', 'Semaglutide in Patients with Heart Failure with Preserved Ejection Fraction and Obesity.', '');
  const diabetes = paper('S2', '38587233', 'Semaglutide in Patients with Obesity-Related Heart Failure and Type 2 Diabetes.', '');
  const review = original('S3', [
    { table: 'Table 1', text: 'Basic characteristics of excluded studies.' },
    { table: 'Table 1', tableRow: 1, text: 'Study | STEP-HFpEF [21]' },
    { table: 'Table 2', text: 'Basic characteristics of included studies.' },
    { table: 'Table 2', tableRow: 1, text: 'Study | STEP-HFpEF DM [22]' },
  ]);
  assert.deepEqual(studyRelations(review, [step, diabetes], '综述').map(row =>
    [row.kind, row.targetId, row.refs[0].location?.table]), [['纳入综述', 'S2', 'Table 2']]);
});

test('timeline labels keep online publication and formal issue dates distinct', () => {
  const dated = paper('S1', '39555826', 'Tirzepatide for Heart Failure with Preserved Ejection Fraction and Obesity.', '');
  const dates = { publicationDate: '2025 Jan 30', onlinePublicationDate: '2024 Nov 16', issuePublicationDate: '2025 Jan 30' };
  const [record] = readingPapers([{ ...dated, research: { ...dated.research!, ...dates } }], true);
  assert.equal(record.date, '2024-11-16');
  assert.equal(milestoneDateLabel(record), '线上首发 2024-11-16 · 正式刊期 2025-01-30');
  const [legacy] = readingPapers([{ ...dated, research: { ...dated.research!, publicationDate: dates.publicationDate } }], true);
  assert.equal(milestoneDateLabel(legacy), '索引日期 2025-01-30');
});

test('the reported final survival analysis links to the original randomization', () => {
  const nct = 'NCT02998528';
  const parent = paper('S1', '35403841', 'Neoadjuvant Nivolumab plus Chemotherapy in Resectable Lung Cancer.', 'Trial ' + nct + '.', [nct]);
  const child = paper('S2', '40454642', 'Overall Survival with Neoadjuvant Nivolumab plus Chemotherapy in Lung Cancer.',
    'Here, we report the results of the planned analysis of overall survival. Trial ' + nct + '.', [nct]);
  const nodes = readingPapers([parent, child], false);
  assert.deepEqual(nodes.map(row => row.kind), ['随机试验', '原试验随访']);
  assert.deepEqual(studyRelations(child, [parent], nodes[1].kind).map(row => [row.targetId, row.kind]), [['S1', '共享试验人群']]);
});

test('secondary analyses and baseline protocols do not occupy a primary trial slot', () => {
  const nct = 'NCT03594110';
  const parent = paper('S1', '36331190', 'Empagliflozin in Patients with Chronic Kidney Disease.', 'Trial ' + nct + '.', [nct]);
  const analyses = paper('S2', '38061372', 'Impact of primary kidney disease: secondary analyses of the EMPA-KIDNEY trial.',
    'Trial ' + nct + '.', [nct]);
  const protocol = paper('S3', '38858818', 'Design and baseline characteristics of a randomized study.', 'Trial ' + nct + '.', [nct]);
  assert.deepEqual(readingPapers([parent, analyses, protocol], false).map(row => [row.source.id, row.kind]), [
    ['S1', '随机试验'], ['S2', '合并或亚组分析'],
  ]);
});
