import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourceEvidenceLink } from '../src/source-access.ts';
import { verifiedReadingNumbers } from '../src/research-reading.ts';
import { buildSublobarComparison, readSublobarOriginal, sublobarTrialDocuments } from '../src/sublobar-trial-materials.ts';

test('thoracic retrieval uses the expected original and rejects a changed PDF or an access page', async () => {
  const [jcog, , safety] = sublobarTrialDocuments;
  const signal = AbortSignal.timeout(1000);
  await assert.rejects(readSublobarOriginal(jcog!, signal, async () => new Response('%PDF-unverified')), /版本已变化/u);
  await assert.rejects(readSublobarOriginal(safety!, signal, async () => new Response('Checking your browser')), /未取得对应/u);
});

test('perioperative original adds only facts verified against the actual article and locates the table', async () => {
  const safety = sublobarTrialDocuments[2]!;
  const mortality = safety.facts.find(row => row.key === 'usMortality')!;
  const html = '<meta name="citation_pmid" content="30442588"><section id="T4"><p>' + mortality.proof + '</p></section>';
  const source = { ...await readSublobarOriginal(safety, AbortSignal.timeout(1000), async () => new Response(html)), id: 'S1' };
  const comparison = buildSublobarComparison([source])!;
  assert.equal(comparison.kind, 'sublobar-resection');
  assert.deepEqual(comparison.columns.map(col => col.name), ['JCOG0802 / WJOG4607L', 'CALGB 140503']);
  assert.equal(comparison.rows.length, 1);
  assert.equal(comparison.rows[0]!.cells[0], null);
  const result = comparison.rows[0]!.cells[1]!;
  const ref = result.refs[0]!;
  assert.match(result.value, /90天：亚肺叶 4\/340/u);
  assert.equal(ref.location?.table, 'Table IV');
  assert.equal(ref.location?.snapshotSha256, source.sha256);
  assert.equal(sourceEvidenceLink(source, ref.location?.page, ref.location?.anchor), safety.href + '#T4');
  assert.ok(verifiedReadingNumbers({ comparison, lead: [], highlights: [], milestones: [], questions: [] }));
});
