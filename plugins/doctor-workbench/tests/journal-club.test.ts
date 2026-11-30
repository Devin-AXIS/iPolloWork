import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WorkbenchStore } from '../src/store.ts';
import { researchSearch } from '../src/research.ts';
import { saveLiteratureComposition, shouldComposeLiterature } from '../src/literature-composition.ts';
import { digest } from '../src/materials.ts';
import { evidenceRef, locationLabel } from '../src/source-evidence.ts';
import { hfpefTopic } from '../src/hfpef-synthesis.ts';
import { modelJson, type WritingRuntime } from '../src/research-writing.ts';

test('a transient structured writing failure before any output is retried once', async () => {
  let attempts = 0;
  const runtime: WritingRuntime = { async *stream() {
    if (++attempts === 1) {
      yield { type: 'finish', reason: { kind: 'error', failure: { status: 503, providerRetryAfterMs: 0 } } };
      return;
    }
    yield { type: 'text-delta', text: '{"ok":true}' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } };
  assert.deepEqual(await modelJson(runtime, 'fixture', {}, 's', new AbortController().signal, 100, { provider: 'test', model: 'test' }), { ok: true });
  assert.equal(attempts, 2);
});

test('an exact abstract quote spanning a heading keeps a range in the original snapshot', () => {
  const text = 'Abstract\nMethods\nPatients in the trial were assigned to two groups.';
  const source = { id: 'S2', name: 'Public abstract', text, sha256: digest(text), acquired: 'abstract' as const };
  const ref = evidenceRef(source, 'Methods Patients in the trial were assigned to two groups.');
  assert.equal(ref?.quote, 'Methods\nPatients in the trial were assigned to two groups.');
  assert.equal(ref?.location?.snapshotSha256, source.sha256);
  assert.equal(ref?.location?.blockId, 'b2');
  assert.equal(ref?.location?.endBlockId, 'b3');
  assert.equal(locationLabel(ref!), '段落2–3');
});

test('publication dates are normalized separately and invalid items do not cancel the remaining batch', async () => {
  const path = await mkdtemp(join(tmpdir(), 'search-date-'));
  try {
    const store = new WorkbenchStore(id => ({ id, path, title: id }));
    const created = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: '公开主题', notes: '公开主题', audience: '医生', sources: [], duration: 5 });
    const job = await store.update('w', created.id, row => { row.phase = 'running'; row.sessionId = 's'; });
    const queries: unknown[] = [];
    const search = researchSearch(store, async query => { queries.push(query); return { sources: [], total: 0 }; });
    const phrase = '(GLP-1 OR semaglutide OR tirzepatide) AND (heart failure with preserved ejection fraction OR HFpEF) AND (systematic review OR meta-analysis)';
    const results = await search(job, 's', [
      { field: 'literature', value: phrase + ' AND ("2021/11/24"[Date - Publication] : "2026/11/24"[Date - Publication])' },
      { field: 'literature', value: 'patient@invalid.example' },
      { field: 'literature', value: 'STEP-HFpEF' },
    ], new AbortController().signal);
    assert.deepEqual(queries, [{ field: 'literature', value: phrase, from: '2021-11-24', to: '2026-11-24' }, { field: 'literature', value: 'STEP-HFpEF' }]);
    assert.deepEqual(results.results.map(row => row.status), ['empty', 'invalid', 'empty']);
    assert.doesNotMatch(JSON.stringify(results), /patient@/);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test('journal-club prose saves supported sentences with verbatim source fragments and quarantines a wrong sign', async () => {
  const path = await mkdtemp(join(tmpdir(), 'journal-club-'));
  try {
    const store = new WorkbenchStore(id => ({ id, path, title: id }));
    const title = 'Early Restrictive or Liberal Fluid Management for Sepsis-Induced Hypotension';
    const quote = 'The estimated difference was −0.9 percentage points; 95% CI, −4.4 to 2.6.';
    const limitation = 'This trial should be interpreted in the context of its limitations.';
    const text = [
      title, '实际取得摘要，未读取全文：', quote, limitation,
      'Resuscitation therapies administered during the protocol period differed between the groups.',
    ].join('\n');
    const question = '请检索脓毒症液体复苏研究，形成 ICU 读书会调研报告。';
    const created = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: question,
      notes: question, audience: '医生', duration: 5, sources: [{ id: 'S22', name: title, text, sha256: digest(text), acquired: 'abstract' }] });
    const job = await store.update('w', created.id, row => {
      row.phase = 'running'; row.sessionId = 's'; row.native = true; row.materialScope = 'public'; row.nativeTurn = 1;
      row.pendingTurnId = row.turns?.[0].id;
      row.model = { provider: 'host-test', model: 'host-selected' };
    });
    assert.equal(shouldComposeLiterature(job), true);
    assert.equal(hfpefTopic(job), false);
    const runtime: WritingRuntime = { async *stream(input) {
      assert.equal(input.model, 'host-selected');
      const payload = JSON.parse(input.messages[0].content[0].text);
      const resultCard = payload.sources.find((x: { quote: string }) => x.quote === quote);
      const limitsCard = payload.sources.find((x: { quote: string }) => x.quote === limitation);
      assert.ok(resultCard && limitsCard);
      yield { type: 'text-delta', text: JSON.stringify({ title: '液体复苏读书会', sections: [
        { title: payload.titles[0], paragraphs: [[
          { text: '试验报告的估计差为−0.9个百分点。', evidence: [resultCard.id] },
          { text: '阅读时应结合原文所述局限。', evidence: [limitsCard.id] },
          { text: '试验报告的估计差为0.9个百分点。', evidence: [resultCard.id] },
          { text: '缺少有效证据编号的句子。', evidence: ['E999'] },
        ]] },
      ], gaps: [] }) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } };
    const saved = await saveLiteratureComposition(store, runtime, job, 's', new AbortController().signal);
    const draft = saved.briefRevisions?.[0].draft;
    assert.equal(draft?.readingLayout, 'journal-club');
    assert.equal(draft?.sections[0].claimEvidence?.length, 2);
    assert.equal(draft?.sections[0].claimEvidence?.[1].refs[0].quote, limitation);
    assert.equal(draft?.sections[0].claimEvidence?.[1].refs[0].sourceId, 'S22');
    assert.match(draft?.missing.join(' ') ?? '', /数值或引文待核/);
    assert.doesNotMatch(draft?.sections[0].content ?? '', /为0\.9/);
    const body = (await store.artifact('w', job.id, 1, 'md')).toString();
    assert.match(body, /依据档案/);
    assert.doesNotMatch(body, /原文核对片段|数值或引文待核/);
    assert.match((await store.artifact('w', job.id, 1, 'json')).toString(), /数值或引文待核/);
    const repeated = await store.publishBrief('w', job.id, {}, 1, 'assistant', 's');
    assert.deepEqual(repeated.briefRevisions, saved.briefRevisions);
    await store.update('w', job.id, row => { row.pendingTurnId = 'new-request'; });
    await assert.rejects(store.publishBrief('w', job.id, {}, 1, 'assistant', 's'), /成果类型/);
  } finally { await rm(path, { recursive: true, force: true }); }
});
