import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paperSource, type IndexedPaper } from '../src/research.ts';
import { quantityQuote, quantityTokens } from '../src/quantity-match.ts';
import { validateBrief } from '../src/briefs.ts';
import { renderBriefArtifacts } from '../src/brief-exports.ts';
import type { BriefDraft, Job, Source } from '../src/types.ts';

function paper(title: string, authors: string[], authorCount: number, pmid: string, abstract: string): Source {
  const row: IndexedPaper = {
    title, authors, authorCount, pmid, abstract, year: '2022', journal: 'Test Journal', doi: '10.1234/fixture',
    pubmedUrl: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`, europePmcUrl: '', doiUrl: '', pmcUrl: '',
    design: 'Randomized Controlled Trial', pubTypes: ['Randomized Controlled Trial'], sources: ['PubMed'],
  };
  return { id: pmid === '111' ? 'S1' : 'S2', ...paperSource(row, '2026-11-24T00:00:00Z') };
}
const a = paper('Trial A', ['Saji H', 'Smith A'], 4, '111', 'The rate was 94·3% (95% CI 92·1-96·0).');
const b = paper('Trial B', ['Altorki NK'], 1, '222', 'The rate was 64.1%.');
const job: Job = { id: 'job', workspaceId: 'workspace', kind: 'literature', title: '文献对比', notes: '比较论文并列出作者', audience: '医务人员', duration: 5, sources: [a, b], phase: 'running', createdAt: '', updatedAt: '', revisions: [] };
function draft(): BriefDraft {
  return { kind: 'literature', title: '两项试验证据', summary: '供医生复核。', sections: [{
    title: '结果', content: '试验甲报告94.3%。试验乙报告64.1%。',
    refs: [{ sourceId: 'S1', quote: 'The rate was 94·3%' }, { sourceId: 'S2', quote: 'The rate was 64.1%' }],
    claimEvidence: [
      { claim: '试验甲报告94.3%。', refs: [{ sourceId: 'S1', quote: 'The rate was 94·3%' }] },
      { claim: '试验乙报告64.1%。', refs: [{ sourceId: 'S2', quote: 'The rate was 64.1%' }] },
    ],
  }], papers: [], checks: [], faqs: [], missing: ['全文待核对'], reviewNotes: ['医生审核'], evidenceReview: {
    coverage: [{ requirement: '列出作者', status: 'covered', sectionTitles: ['结果'], note: '作者已列出' }],
    quantities: [
      { claim: '试验甲结果', valueText: '94.3%', conditions: '研究人群', exceptions: '摘要', refs: [{ sourceId: 'S1', quote: 'The rate was 94·3%' }] },
      { claim: '试验乙结果', valueText: '64.1%', conditions: '研究人群', exceptions: '摘要', refs: [{ sourceId: 'S2', quote: 'The rate was 64.1%' }] },
    ], warnings: [],
  } };
}

test('retains authors and indicates an index truncated to its first authors', () => {
  assert.deepEqual(a.research?.authors, ['Saji H', 'Smith A']);
  assert.equal(a.research?.authorCount, 4);
  assert.match(a.text, /作者：Saji H, Smith A（显示前2条；来源返回4条作者条目，可能包含团体作者或不完整）/);
  assert.match(a.text, /原始来源链接：https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/111\//);
  const empty = paper('Trial without author', [], 0, '333', 'An abstract.');
  assert.match(empty.text, /作者：索引未提供/);
});

test('normalizes decimal typography only and retains the actual cited characters', () => {
  assert.equal(quantityQuote('The rate was 94·3% (95% CI 92·1-96·0).', '94.3%'), '94·3%');
  assert.equal(quantityQuote('The rate was 94·3%.', '94.4%'), undefined);
  assert.equal(quantityQuote('Reduction was −5 mg.', '5 mg'), undefined);
  assert.equal(quantityQuote('Reduction was 5 mg.', '5'), undefined, 'do not omit the source unit');
  assert.equal(quantityQuote('The rate was 91·1% for lobectomy (95% CI 88·4-93·2).', '91.1% (88.4-93.2)'), undefined, 'other task types retain the original exact check');
  assert.equal(quantityQuote('The rate was 91·1% for lobectomy (95% CI 88·4-93·2).', '91.1% (88.4-93.2)', true), '91·1% for lobectomy (95% CI 88·4-93·2)');
  assert.equal(quantityQuote('The rate was 91·1% for lobectomy (95% CI 88·4-93·2).', '91.1% (88.4-93.3)', true), undefined);
  assert.equal(quantityQuote('10·5% for segmentectomy and 5·4% for lobectomy.', '10.5% vs 5.4%', true), '10·5% for segmentectomy and 5·4%');
  assert.equal(quantityQuote('hazard ratio 1.01; 90% confidence interval [CI], 0.83 to 1.24.', '1.01; 90% CI, 0.83 to 1.24', true), '1.01; 90% confidence interval [CI], 0.83 to 1.24');
  assert.equal(quantityQuote('Changes were −5% and 7%.', '5% 7%', true), undefined);
  assert.equal(quantityQuote('Results were 5 mg and 7 mg.', '5 7', true), undefined);
  assert.deepEqual(quantityTokens('94·3% 5毫克 − 6kg −1/2'), ['94.3%', '5mg', '−6kg', '−1/2']);
  assert.deepEqual(quantityTokens('1,106 人；2 cm；5 年；HR 0.663', true), ['1106person', '20mm', '5year', 'HR:0.663', 'number:0.663']);
  assert.deepEqual(quantityTokens('1106 patients; 2 cm; 5-year follow-up; hazard ratio 0·663', true), ['1106person', '20mm', '5year', 'HR:0.663', 'number:0.663']);
  assert.deepEqual(quantityTokens('2025 年发布，随访 5 年', true), ['5year']);
  assert.deepEqual(quantityTokens('1106 patients were assigned to lobectomy (n=554) or segmentectomy (n=552).', true), ['1106person', '554person', '552person']);
  assert.deepEqual(quantityTokens('22 patients were switched to lobectomies and one patient received wide wedge resection.', true), ['22person', '1person']);
  assert.ok(!quantityTokens('three-year follow-up', true).includes('3person'));
  assert.deepEqual(quantityTokens('肿瘤直径≤2 cm', true), ['<=20mm']);
  assert.deepEqual(quantityTokens('肿瘤直径>2 cm', true), ['>20mm']);
  assert.deepEqual(quantityTokens('C/T 比>0.5', true), ['number:>0.5']);
  assert.deepEqual(quantityTokens('consolidation-to-tumour ratio >0·5', true), ['number:>0.5']);
  assert.ok(!quantityTokens('HR 95% CI 上限 1.54', true).includes('HR:95'));
  assert.ok(quantityTokens('HR 95% CI 上限 1.54', true).includes('number:1.54'));
  assert.ok(!new Set(quantityTokens('94·3%')).has(quantityTokens('4.3%')[0]));
});

test('binds individual claims to the right saved quote and exposes author metadata', () => {
  const value = validateBrief(draft(), job);
  assert.equal(value.evidenceReview?.quantities[0].valueText, '94·3%');
  assert.ok(!value.evidenceReview?.warnings.some(message => /94\.3%.*未映射/.test(message)));
  const claimOnly = draft(); claimOnly.evidenceReview!.quantities = [];
  assert.ok(!validateBrief(claimOnly, job).evidenceReview?.warnings.some(message => /94\.3%.*未映射/.test(message)));
  assert.equal(value.evidenceReview?.coverage[0].status, 'gap');
  assert.ok(value.evidenceReview?.warnings.some(message => /不证明语义/.test(message)));
  assert.ok(value.sections[0].claimEvidence?.every(item => item.refs[0].location));
  const files = renderBriefArtifacts(value, job, 1);
  const md = new TextDecoder().decode(files.md);
  assert.match(md, /试验甲报告94\.3%[\s\S]*\[S1\]\(<https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/111\/>\)/);
  assert.doesNotMatch(md, /逐项引文对应|94·3%/);
  const archive = JSON.parse(new TextDecoder().decode(files.json));
  assert.deepEqual(archive.sources[0].research.authors, ['Saji H', 'Smith A']);
  assert.equal(archive.sources[0].research.authorCount, 4);
  assert.equal(archive.sources[1].research.authors[0], 'Altorki NK');
  assert.equal(archive.medicalFactsValidated, false);
  assert.deepEqual(archive.claimEvidence.map((item: { refs: { sourceId: string }[] }) => item.refs[0].sourceId), ['S1', 'S2']);
  const wrong = draft(); wrong.sections[0].claimEvidence![0].refs = [{ sourceId: 'S2', quote: 'The rate was 64.1%' }];
  assert.throws(() => validateBrief(wrong, job), /未见于该项对应引文/);
  const wrongCount = draft();
  wrongCount.sections[0].content += '试验甲纳入1106人。';
  wrongCount.sections[0].claimEvidence!.push({ claim: '试验甲纳入1106人。', refs: [{ sourceId: 'S1', quote: 'The rate was 94·3%' }] });
  assert.throws(() => validateBrief(wrongCount, job), /1106人.*未见于该项对应引文/);
  const invented = draft(); invented.sections[0].claimEvidence![0].refs = [{ sourceId: 'S1', quote: 'The rate was 94·4%' }];
  assert.throws(() => validateBrief(invented, job), /没有该原文片段/);
  const unbound = draft(); unbound.sections[0].claimEvidence!.pop();
  assert.ok(validateBrief(unbound, job).evidenceReview?.warnings.some(message => /未逐项绑定引文/.test(message)));
  assert.match(validateBrief(unbound, job).sections[0].content, /本节含未逐项对应原文的表述/);
  const unboundAgain = validateBrief(validateBrief(unbound, job), job);
  assert.equal((unboundAgain.sections[0].content.match(/本节含未逐项对应原文的表述/g) ?? []).length, 1);
  const marked = draft(); marked.sections[0].content = '试验甲报告94.3% [S1]。试验乙报告64.1% [S2]。';
  const markedResult = validateBrief(marked, job);
  assert.equal(markedResult.sections[0].claimEvidence![0].claim, '试验甲报告94.3% [S1]。');
  const mixedMarkers = structuredClone(marked); mixedMarkers.sections[0].content = mixedMarkers.sections[0].content.replace('[S1]', '[S2]');
  assert.throws(() => validateBrief(mixedMarkers, job), /正文引用标记与逐项来源不一致/);
  const multipleIssues = draft(); multipleIssues.sections[0].claimEvidence![0].refs = [{ sourceId: 'S2', quote: 'The rate was 64.1%' }];
  multipleIssues.sections[0].content += '试验甲纳入1106人。';
  multipleIssues.sections[0].claimEvidence!.push({ claim: '试验甲纳入1106人。', refs: [{ sourceId: 'S1', quote: 'The rate was 94·3%' }] });
  assert.throws(() => validateBrief(multipleIssues, job), error => error instanceof Error && /94\.3%/.test(error.message) && /1106人/.test(error.message));
  const gap = draft(); gap.sections[0].content += '未取得全文，长期结果无法核实。';
  gap.sections[0].claimEvidence!.push({ claim: '未取得全文，长期结果无法核实。', refs: [] });
  assert.ok(validateBrief(gap, job).evidenceReview?.warnings.some(message => /未取得依据的说明/.test(message)));
  assert.match(validateBrief(gap, job).sections[0].content, /本句部分内容缺少直接引文/);
  const missingSection = draft(); missingSection.evidenceReview!.coverage[0].sectionTitles = ['不存在的章节'];
  assert.equal(validateBrief(missingSection, job).evidenceReview!.coverage[0].status, 'gap');
  assert.ok(validateBrief(missingSection, job).evidenceReview!.warnings.some(message => /章节映射未核实/.test(message)));
  const noQuote = draft(); noQuote.sections[0].claimEvidence![0].refs = [];
  assert.throws(() => validateBrief(noQuote, job), /不能为空/);
  const unsupported = draft(); unsupported.sections[0].content += '试验乙允许楔形切除。';
  unsupported.sections[0].claimEvidence!.push({ claim: '试验乙允许楔形切除。', refs: [{ sourceId: 'S2', quote: 'The rate was 64.1%' }] });
  const flagged = validateBrief(unsupported, job);
  assert.match(flagged.sections[0].content, /本句部分内容缺少直接引文/);
  assert.ok(flagged.evidenceReview?.warnings.some(message => /所引片段未提及楔形切除/.test(message)));
  const separated = renderBriefArtifacts(flagged, job, 1);
  assert.doesNotMatch(new TextDecoder().decode(separated.md), /试验乙允许楔形切除|所引片段未提及/);
  assert.match(new TextDecoder().decode(separated.json), /所引片段未提及楔形切除/);
  assert.equal((validateBrief(flagged, job).sections[0].content.match(/本句部分内容缺少直接引文/g) ?? []).length, 1);
});

test('expands an existing citation only to the same original sentence when context is needed', () => {
  const s = paper('Trial A', ['Saji H'], 1, '111', 'At 1 year follow-up, the difference was 3·5%. The next finding was 10%.');
  const j = { ...job, sources: [s] };
  const d = draft(); d.sections = [{ title: '结果', content: '1年时差值为3.5%。', refs: [{ sourceId: 'S1', quote: 'difference was 3·5%' }], claimEvidence: [{ claim: '1年时差值为3.5%。', refs: [{ sourceId: 'S1', quote: 'difference was 3·5%' }] }] }];
  d.evidenceReview = { coverage: [], quantities: [], warnings: [] };
  const validated = validateBrief(d, j);
  assert.equal(validated.sections[0].claimEvidence![0].refs[0].quote, 'At 1 year follow-up, the difference was 3·5%.');
  const wrong = structuredClone(d); wrong.sections[0].content = '1年时差值为10%。'; wrong.sections[0].claimEvidence![0].claim = '1年时差值为10%。';
  assert.throws(() => validateBrief(wrong, j), /未见于该项对应引文/);
});
