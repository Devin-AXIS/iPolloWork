import assert from 'node:assert/strict';
import test from 'node:test';
import { assessResearchQuality, qualityEvidenceRefs, summarizeResearchQuality, verifiedQualityNumbers } from '../src/research-quality.ts';
import { blockText, evidenceRef } from '../src/source-evidence.ts';
import type { Source } from '../src/types.ts';

function fixture(id: string, text: string, acquired: Source['acquired'] = 'abstract') {
  const source: Source = { id, name: `Study ${id}`, text, sha256: 'hash-' + id, acquired };
  return { source, screening: { basis: evidenceRef(source, text.split('\n')[0])!, extraction: [] } };
}

const trial = (id: string) => fixture(id, [
  `Study ${id}`,
  '实际取得摘要，未读取全文：',
  'METHODS: We randomly assigned adults with the target condition to the intervention or placebo.',
  'The primary end point was a patient-reported functional outcome at follow-up.',
  'RESULTS: The estimate was imprecise and the confidence interval was wide.',
].join('\n'));

test('quality assessment binds separate method and boundary IDs and retries only the affected paper', async () => {
  const a = trial('S1');
  const b = trial('S2');
  const calls: string[][] = [];
  let otherSource = '';
  const rows = await assessResearchQuality([a, b], async (_prompt, records) => {
    calls.push(records.map(row => row.id));
    return records.map(row => {
      const methodId = row.passages.find(passage => passage.kind === '方法' && passage.quote.includes('randomly assigned'))!.id;
      const limitationId = row.passages.find(passage => passage.kind === '边界' && passage.quote.includes('patient-reported'))!.id;
      if (row.id === 'S1') otherSource = limitationId;
      return { sourceId: row.id, design: '安慰剂对照随机试验', role: '用于解释干预对目标成人功能结局的影响。',
        limitation: row.id === 'S1' ? '以患者报告功能为主要结局，完整盲法实施待复核。' : '随访期的患者报告结局不能直接回答远期事件。',
        methodIds: [methodId], limitationIds: [row.id === 'S2' && calls.length === 1 ? otherSource : limitationId] };
    });
  });
  assert.deepEqual(calls, [['S1', 'S2'], ['S2']]);
  assert.deepEqual(rows.map(row => [row.sourceId, row.status, row.certainty]), [
    ['S1', '已完成初评', '摘要支持初评'], ['S2', '已完成初评', '摘要支持初评'],
  ]);
  assert.match(rows[1].limitation, /远期事件/);
  for (const row of rows) {
    assert.equal(row.methodRefs?.[0].location?.snapshotSha256, 'hash-' + row.sourceId);
    assert.equal(row.limitationRefs?.[0].sourceId, row.sourceId);
    assert.equal(qualityEvidenceRefs(row).length, 2);
  }
  assert.ok(verifiedQualityNumbers(rows));
  assert.equal(verifiedQualityNumbers([{ ...rows[0], role: '用于解释风险下降99%的具体数据。' }]), false);
});

test('full-text quality gives priority to actual methods and author-reported limitations', async () => {
  const blocks = [
    { id: 'b1', paragraph: 1, heading: 'Title', text: 'Evidence synthesis of controlled studies' },
    { id: 'b2', paragraph: 2, heading: 'Methods / Selection', text: 'Studies were included if they were randomized trials in adults.' },
    { id: 'b3', paragraph: 3, heading: 'Methods / Risk of Bias', text: 'Quality assessment was performed using the Risk of Bias 2 tool.' },
    { id: 'b4', paragraph: 4, heading: 'Methods / Synthesis', text: 'Heterogeneity was assessed using the I2 model and sensitivity analyses were performed.' },
    { id: 'b5', paragraph: 5, heading: 'Discussion', text: 'The relatively small number of eligible randomized controlled trials restricts the precision of our estimates.' },
  ];
  const source: Source = { id: 'S1', name: blocks[0].text, acquired: 'fulltext', text: blockText(blocks),
    evidence: { blocks, publisher: 'Test publisher', region: '国际', currentness: 'unconfirmed', originalSha256: 'test-original', selection: 'complete' }, sha256: 'body-hash',
    research: { kind: 'paper', design: 'Systematic Review', pmid: '41745350', nctIds: [] } };
  const [row] = await assessResearchQuality([{ source, screening: { basis: evidenceRef(source, blocks[0].text)!, extraction: [] } }], async (_prompt, entries) => {
    const passages = entries[0].passages;
    return [{ sourceId: 'S1', design: '限随机试验的系统综述', role: '用于综合成人试验，并读出作者使用的偏倚风险工具。',
      limitation: '作者指出符合条件的试验数较少，限制汇总估计的精度。',
      methodIds: passages.filter(p => p.kind === '方法' && /eligible|included|Risk of Bias/u.test(p.quote)).map(p => p.id).slice(0, 2),
      limitationIds: [passages.find(p => p.kind === '边界' && p.quote.includes('restricts the precision'))!.id] }];
  });
  assert.equal(row.certainty, '正文支持初评');
  assert.deepEqual(row.methodRefs?.map(ref => ref.location?.blockId), ['b2', 'b3']);
  assert.equal(row.limitationRefs?.[0].location?.blockId, 'b5');
});

test('registry, official text, unavailable methods and rejected model judgments remain distinct', async () => {
  const eligible = trial('S1');
  const unavailable = fixture('S2', 'Only the publication title was obtained.', 'metadata');
  const registry = fixture('S3', 'Official study registration\n研究类型：INTERVENTIONAL\n登记状态：RECRUITING', 'metadata');
  registry.source.research = { kind: 'trial', nctIds: ['NCT01234567'] };
  const guideline = fixture('S4', '最新版指南\n推荐用于明确适用人群。', 'fulltext');
  guideline.source.name = '最新版指南';
  const recommendation = evidenceRef(guideline.source, '推荐用于明确适用人群。')!;
  const inputs = [eligible, unavailable, registry, { ...guideline,
    screening: { ...guideline.screening, extraction: [{ field: '推荐条文与分级', ref: recommendation }] } }];
  const rows = await assessResearchQuality(inputs, async (_prompt, records) => {
    assert.deepEqual(records.map(row => row.id), ['S1']);
    const p = records[0].passages;
    return [{ sourceId: 'S1', design: '安慰剂对照随机试验', role: '用于判断累计下降99%的绝对获益。',
      limitation: '患者报告结局不能说明死亡终点的获益。', methodIds: [p[0].id], limitationIds: [p.find(row => row.kind === '边界')!.id] }];
  });
  assert.deepEqual(rows.map(row => row.status), ['资料不足', '资料不足', '登记背景', '文件核对']);
  assert.match(rows[0].limitation, /自动初评未通过/);
  assert.match(rows[1].limitation, /题录/);
  assert.doesNotMatch(rows[0].role, /99%/);
  assert.equal(rows[2].basis.location?.snapshotSha256, 'hash-S3');
  assert.deepEqual(summarizeResearchQuality(rows), { appraised: 0, unresolved: 2, registry: 1, official: 1 });
});

test('explicit placebo comparisons can use bounded abstract appraisal when model output is unverified', async () => {
  const paper = (id: string, additionalEligibility: string, treatment: string, name?: string) => {
    const registered = fixture(id, [
      name ?? `Outcomes in an HFpEF trial ${id}`,
      '实际取得摘要，未读取全文：',
      'METHODS: We randomly assigned patients who had HFpEF, a body-mass index of 30 or more' + additionalEligibility + ' to receive ' + treatment + '.',
      'The dual primary end points were change in KCCQ-CSS and change in body weight.',
      'RESULTS: The groups differed on the predefined measures with a wide confidence interval.',
    ].join('\n'));
    if (name) registered.source.name = name;
    return registered;
  };
  const papers = [
    paper('S1', '', 'semaglutide or placebo for 52 weeks'),
    paper('S2', ', and type 2 diabetes', 'semaglutide or placebo for 52 weeks'),
    paper('S3', '', 'semaglutide or another active treatment for 52 weeks'),
    paper('S4', '', 'semaglutide or placebo until the next visit'),
    paper('S5', '', 'semaglutide or placebo for 52 weeks', 'A pooled analysis of trial participants'),
  ];
  let attempts = 0;
  const rows = await assessResearchQuality(papers, async () => { attempts++; return []; });
  assert.equal(attempts, 2);
  assert.deepEqual(rows.map(row => row.certainty), ['摘要支持初评', '摘要支持初评', '信息不足', '信息不足', '信息不足']);
  assert.match(rows[0].role, /体质指数至少为 30.*52 周.*症状与活动受限、体重/);
  assert.doesNotMatch(rows[0].role, /糖尿病/);
  assert.match(rows[1].role, /合并 2 型糖尿病/);
  assert.match(rows[1].limitation, /长期住院或死亡.*缺失数据处理待查正文/);
  assert.ok(rows.slice(0, 2).every(row => /randomly assigned/.test(row.methodRefs?.[0]?.quote ?? '') &&
    /dual primary end points/.test(row.limitationRefs?.[0]?.quote ?? '')));
  assert.ok(verifiedQualityNumbers(rows));
});
