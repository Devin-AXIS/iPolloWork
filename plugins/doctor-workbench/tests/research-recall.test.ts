import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readJats } from '../src/literature-jats.ts';
import { digest } from '../src/materials.ts';
import { expandedTrialQuery, matchesTrialReference, primaryTrialCount } from '../src/research-recall.ts';
import { runResearchSop } from '../src/research-sop.ts';
import { paperSource, researchSearch } from '../src/research.ts';
import type { ResearchQuery } from '../src/research.ts';
import type { WritingRuntime } from '../src/research-writing.ts';
import { blockText } from '../src/source-evidence.ts';
import { WorkbenchStore } from '../src/store.ts';

function paper(title: string, pmid: string, options: { doi?: string; year?: string; design?: string } = {}) {
  return paperSource({
    title, pmid, doi: options.doi ?? '', abstract: 'Adults with acute kidney injury were assessed using randomly assigned interventions.',
    pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/', europePmcUrl: '', doiUrl: '', pmcUrl: '',
    year: options.year ?? '2024', journal: 'Test journal', design: options.design ?? 'Randomized Controlled Trial',
    pubTypes: [], sources: ['Synthetic test'],
  }, '2026-11-25T00:00:00.000Z');
}

test('alternate terminology loosens phrase matching while keeping both PICO concepts and the date fields', () => {
  const planned: ResearchQuery = { field: 'literature', value: '("lung cancer") AND ("neoadjuvant chemoimmunotherapy" OR "immune therapy") AND ("randomized trial" OR placebo)',
    from: '2021-11-25', to: '2026-11-25' };
  const query = expandedTrialQuery(planned);
  assert.equal(query?.from, planned.from);
  assert.equal(query?.to, planned.to);
  assert.match(query?.value ?? '', /lung AND cancer.*chemotherapy AND immunotherapy.*randomized/);
  assert.ok((query?.value.length ?? 0) <= 180);
  assert.equal(expandedTrialQuery({ field: 'literature', value: 'lung cancer' }), undefined);
  assert.equal(primaryTrialCount([
    { id: 'S1', ...paper('A trial of renal replacement therapy for acute kidney injury', '90000001') },
    { id: 'S2', ...paper('A secondary analysis of renal replacement therapy for acute kidney injury', '90000002') },
    { id: 'S3', ...paper('Timing of renal replacement therapy for acute kidney injury', '90000003', { design: 'Review' }) },
  ]), 1);
  assert.ok(!matchesTrialReference(paper('Renal replacement therapy for a different condition', '90000001'), {
    title: 'A trial of renal replacement therapy for acute kidney injury', pmid: '90000001',
  }));
});

test('a generic SOP follows one alternate query and at most two relevant bibliography identifiers before freezing screening', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'research-recall-'));
  try {
    const store = new WorkbenchStore(id => ({ id, title: id, path: folder }));
    const question = '请对近五年成人急性肾损伤的肾脏替代治疗做系统调研，比较关键试验。';
    const base = await store.create({ workspaceId: 'ws', kind: 'literature', flow: 'conversation', title: question, notes: question,
      audience: '医生', duration: 5, sources: [] });
    const task = await store.update('ws', base.id, row => {
      Object.assign(row, { native: true, materialScope: 'public', sessionId: 'session', phase: 'running', nativeTurn: 1, model: { provider: 'test', model: 'host-selected' } });
    });
    const reviewTitle = 'Systematic review of renal replacement therapy for acute kidney injury';
    const primaryTitle = 'Early renal replacement therapy for acute kidney injury';
    const citedTitle = 'Delayed renal replacement therapy for acute kidney injury: a randomized trial';
    const conflictTitle = 'A trial of renal replacement therapy for adults with acute kidney injury';
    const doi = '10.12345/demo.2024.02';
    const reference = (title: string, ids: string) => `<ref><element-citation publication-type="journal"><article-title>${title}</article-title>${ids}</element-citation></ref>`;
    const xml = `<article><front><article-meta><title-group><article-title>${reviewTitle}</article-title></title-group>
      <permissions><license xlink:href="https://creativecommons.org/licenses/by/4.0/"/></permissions></article-meta></front>
      <body><sec><title>Results</title><p>The review identified individual published trials.</p></sec></body>
      <back><ref-list>${reference('A trial of renal replacement therapy for chronic kidney disease', '<pub-id pub-id-type="pmid">90000009</pub-id>')}
      ${reference(conflictTitle, '<pub-id pub-id-type="pmid">90000005</pub-id>')}
      ${reference(citedTitle, `<pub-id pub-id-type="pmid">90000006</pub-id><pub-id pub-id-type="doi">${doi}</pub-id>`)}
      ${reference(citedTitle, `<pub-id pub-id-type="doi">${doi}</pub-id>`)}</ref-list></back></article>`;
    const open = readJats(xml);
    assert.ok(open.license);
    assert.ok(open.references?.some(row => row.title === citedTitle && row.pmid === '90000006' && row.doi === doi));
    assert.ok(open.blocks.every(row => !row.text.includes(citedTitle)));
    const queries: ResearchQuery[] = [];
    const search = researchSearch(store, async query => {
      queries.push(query);
      if (query.field === 'pmid') return { sources:
        query.value === '90000005' ? [paper('Randomized trial with a different identity', query.value)] :
          query.value === '90000006' ? [paper(citedTitle, query.value, { doi })] : [] };
      if (query.field === 'literature' && query.value.includes('replacement AND therapy')) return { sources: [
        paper(primaryTitle, '90000003'),
        paper('A secondary analysis of renal replacement therapy for acute kidney injury', '90000004'),
        paper('An older trial of renal replacement therapy for acute kidney injury', '90000008', { year: '2010' }),
      ] };
      if (query.field === 'literature' && query.value.includes('systematic review')) {
        return { sources: [paper(reviewTitle, '90000001', { design: 'Systematic Review' })] };
      }
      return { sources: [] };
    });
    const runtime: WritingRuntime = {
      async *stream(input) {
        let value: unknown;
        if (input.system.includes('拟定任务卡')) value = {
          audience: '医师', purpose: '比较试验', depth: '专题', deliverable: '文献调研', population: '成人急性肾损伤',
          intervention: '肾脏替代治疗', comparison: '常规处理', outcomes: ['主要结局'], period: '近五年', languages: '中英文',
          include: ['成人急性肾损伤'], exclude: ['非目标人群'], assumptions: [],
        };
        else if (input.system.includes('转换成可实际提交的词')) value = {
          disease: ['acute kidney injury'], intervention: ['renal replacement therapy'], china: '急性肾损伤 指南',
          international: 'acute kidney injury guideline', keyTrialPmids: [],
        };
        else if (input.system.includes('按PICO、年代')) {
          const { records } = JSON.parse(input.messages[0].content[0].text).data as { records: { id: string; title: string; document?: Record<string, unknown> }[] };
          assert.ok(records.every(row => !row.document || !('references' in row.document)));
          value = records.map(row => ({ sourceId: row.id, decision: '纳入', reason: '目标公开证据', basis: row.title, extraction: {} }));
        } else {
          yield { type: 'finish', reason: { kind: 'error' } };
          return;
        }
        yield { type: 'text-delta', text: JSON.stringify(value) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };
    const fullText = { acquire: async (job: typeof task, ids: string[]) => {
      const candidate = job.sources.find(row => row.name === reviewTitle && !row.literatureDocument);
      if (candidate && ids.includes(candidate.id) && !job.sources.some(row => row.literatureDocument?.paperSourceId === candidate.id)) {
        const text = blockText(open.blocks);
        await store.addSources(job.workspaceId, job.id, [{
          name: reviewTitle, text, sha256: digest(text), acquired: 'fulltext', research: candidate.research,
          literatureDocument: { part: 'article', paperSourceId: candidate.id, provider: 'PMC', license: open.license!, references: open.references },
          evidence: { publisher: 'Test publisher', region: '国际', currentness: 'unconfirmed', originalSha256: digest(xml), selection: 'complete', blocks: open.blocks },
        }], 'session', true);
      }
      return store.get(job.workspaceId, job.id);
    } };
    const signal = new AbortController().signal;
    await assert.rejects(runResearchSop(store, search, runtime, task, 'session', signal, undefined, fullText), /host-selected 调用未完成/);
    const checkpoint = await store.get('ws', task.id);
    const sop = checkpoint.researchSop!;
    assert.deepEqual(sop.stages.map(row => row.step), [1, 2, 3]);
    const added = sop.searches!.filter(row => row.recall);
    assert.deepEqual(added.map(row => [row.recall, row.status]), [['术语扩展', 'found'], ['参考文献', 'empty'], ['参考文献', 'found']]);
    assert.ok('from' in added[0].query && added[0].query.from && added[0].query.to);
    assert.equal(added[2].followUpTitle, citedTitle);
    assert.ok(checkpoint.sources.some(row => row.id === added[2].followUpFrom && row.literatureDocument?.part === 'article'));
    assert.ok(checkpoint.sources.some(row => row.name === citedTitle && row.id === added[2].sourceIds[0]));
    assert.deepEqual(checkpoint.sources.filter(row => !row.literatureDocument).map(row => row.research?.pmid), ['90000001', '90000003', '90000006']);
    assert.equal(primaryTrialCount(checkpoint.sources), 2);
    assert.ok(sop.screening?.some(row => row.sourceId === added[2].sourceIds[0] && row.decision === '纳入'));
    assert.deepEqual(sop.sourceSnapshot, checkpoint.sources.map(source => ({ id: source.id, sha256: source.sha256 })));
    const before = queries.length;
    await assert.rejects(runResearchSop(store, search, runtime, checkpoint, 'session', signal, undefined, fullText), /host-selected 调用未完成/);
    assert.equal(queries.length, before);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
