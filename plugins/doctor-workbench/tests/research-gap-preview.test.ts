import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest } from '../src/materials.ts';
import { applyResearchGapField, gapEvidenceCards, previewReadyToCommit, runResearchGapPreview } from '../src/research-gap-preview.ts';
import { canSaveResearchGap, readResearchGapRequest, researchGapPrompt, researchGapSnapshot, researchGapTargets } from '../src/research-gap.ts';
import { researchSearch } from '../src/research.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import { WorkbenchStore } from '../src/store.ts';
import { sopStages } from '../src/research-workflow.ts';
import type { Job, Source } from '../src/types.ts';

const question = '请调研某成人干预的随机试验证据';
const sourceText = 'The between-group difference was 2.0 points in the prespecified sample.';
const paper = { id: 'S1', name: 'Original randomized trial', sha256: digest(sourceText), text: sourceText,
  url: 'https://pubmed.ncbi.nlm.nih.gov/11111111/', acquired: 'abstract', research: { kind: 'paper', pmid: '11111111', nctIds: ['NCT01234567'] } } satisfies Source;
const signal = new AbortController().signal;

async function fixture(path: string) {
  const store = new WorkbenchStore(id => id === 'w' ? { id, path, title: 'test' } : undefined);
  const created = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: question, notes: question, audience: '医生', duration: 5, sources: [paper] });
  const job = await store.update('w', created.id, job => {
    Object.assign(job, { native: true, materialScope: 'public', sessionId: 'session', phase: 'running', nativeTurn: 1, pendingTurnId: 'preview-turn',
      model: { provider: 'host-test', model: 'host-selected' } });
    job.researchSop = {
      schemaVersion: 1, question, provider: 'openai-codex', model: 'gpt-6.1-sol', startedAt: job.createdAt, sourceSnapshot: researchGapSnapshot(job),
      stages: sopStages.map((name, index) => ({ step: index + 1, name, at: job.updatedAt, status: '完成', summary: '测试' })),
      release: { version: 1, formats: ['md', 'json'] }, coverage: [{
        question: '预设终点', status: '已有依据待整理', boundary: '限试验人群。', refs: [],
        fields: [{ label: '组间差（分）', status: '有材料待核对', needed: '核对原试验结果', refs: [evidenceRef(paper, sourceText)!] }],
      }], fullTextTargets: [{ paperSourceId: 'S1', fields: ['主要结果'] }],
    };
    job.briefRevisions = [{ version: 1, createdAt: job.updatedAt, author: 'assistant',
      draft: { kind: 'literature', title: '测试报告', summary: '摘要', sections: [], papers: [], checks: [], faqs: [], missing: [], reviewNotes: [] } }];
  });
  return { store, job };
}

function withFieldScope(store: WorkbenchStore, job: Job) {
  return store.update('w', job.id, current => {
    const sop = current.researchSop!;
    const [coverage] = sop.coverage!;
    coverage!.refs = coverage!.fields![0]!.refs;
    coverage!.fields = [{ label: '减重应答阈值', status: '待补原始材料', needed: '第 52 周减重应答比例', refs: [] }];
    sop.card = { audience: '医生', purpose: '研究', depth: '通用', deliverable: '文献综述', population: '成年人', intervention: '研究药物',
      comparison: '安慰剂', outcomes: ['预设终点'], period: '2021-11-26 至 2026-11-26', languages: '中英文', include: [], exclude: [], assumptions: [] };
  });
}

test('a single verified field is previewed before any release changes', async t => {
  const path = await mkdtemp(join(tmpdir(), 'gap-preview-')); t.after(() => rm(path, { recursive: true, force: true }));
  const { store, job } = await fixture(path);
  const target = researchGapTargets(job).find(row => row.kind === 'field')!;
  assert.deepEqual(readResearchGapRequest(researchGapPrompt(target.id, '11111111')), { targetId: target.id, pmid: '11111111' });
  assert.equal(readResearchGapRequest(researchGapPrompt(target.id, 'https://other.example/')), undefined);
  const never = async (): Promise<never> => { throw Error('a stored-field preview must not search or fetch'); };
  let calls = 0;
  const services = { fullText: never, trials: never, search: never, runtime: {
    async *stream() {
      yield calls++ ? { type: 'text-delta' as const, text: '{"verified":true}' }
        : { type: 'text-delta' as const, text: '{"finding":"试验的组间差为 2.0 分。","evidence":["E1"]}' };
      yield { type: 'finish' as const, reason: { kind: 'stop' } };
    },
  } };
  const preview = await runResearchGapPreview(store, job, { targetId: target.id }, services, signal);
  assert.equal(preview.status, '已核对字段');
  assert.equal(preview.field?.before.status, '有材料待核对');
  assert.equal(preview.field?.after.finding, '试验的组间差为 2.0 分。');
  const saved = await store.get('w', job.id);
  assert.deepEqual(saved.briefRevisions, job.briefRevisions);
  assert.deepEqual(saved.researchSop, job.researchSop);
  assert.deepEqual(saved.researchGapPreview, preview);
  assert.equal(canSaveResearchGap(saved, preview), true);
  assert.equal(previewReadyToCommit(saved, preview), true);
  assert.equal(applyResearchGapField(saved.researchSop?.coverage, preview)?.[0]?.fields?.[0]?.status, '已核对');
  assert.equal((await runResearchGapPreview(store, job, { targetId: target.id }, services, signal)).id, preview.id);
  assert.equal(calls, 2);
});

test('an authorization-limited target keeps the old version and cannot be confirmed', async t => {
  const path = await mkdtemp(join(tmpdir(), 'gap-locked-')); t.after(() => rm(path, { recursive: true, force: true }));
  const { store, job } = await fixture(path);
  const target = researchGapTargets(job).find(row => row.kind === 'paper')!;
  const never = async (): Promise<never> => { throw Error('a paper gap must not trigger other services'); };
  let calls = 0;
  const preview = await runResearchGapPreview(store, job, { targetId: target.id }, { search: never, trials: never,
    async fullText(original, ids, _signal, retry, selection) {
      assert.deepEqual(ids, ['S1']);
      assert.equal(retry, true);
      assert.deepEqual(selection, { part: 'article' });
      calls++;
      await store.addSources('w', job.id, [], 'session', true, undefined, false, { turn: original.nativeTurn, attempt: {
        paperSourceId: 'S1', status: '未确认自动读取许可', detail: '出版商未确认许可', checkedAt: job.createdAt, sourceIds: [],
      } });
      return store.get('w', job.id);
    },
  }, signal);
  assert.equal(calls, 1);
  const saved = await store.get('w', job.id);
  assert.equal(preview.status, '许可待确认');
  assert.equal(canSaveResearchGap(saved, preview), false);
  assert.deepEqual(saved.researchSop, job.researchSop);
  assert.deepEqual(saved.briefRevisions, job.briefRevisions);
});

test('a typed PMID goes through one same-trial, in-window lookup and only directed full-text checking', async t => {
  const path = await mkdtemp(join(tmpdir(), 'gap-pmid-')); t.after(() => rm(path, { recursive: true, force: true }));
  const { store, job } = await fixture(path);
  const frozen = await withFieldScope(store, job);
  const target = researchGapTargets(frozen).find(row => row.kind === 'field')!;
  assert.deepEqual(target.sourceIds, ['S1']);
  assert.deepEqual(target.kind === 'field' && target.evidenceSourceIds, []);
  const newPaper = { name: 'Open prespecified analysis', text: 'This is a verified public abstract.', sha256: 'new-paper',
    acquired: 'abstract', research: { kind: 'paper', pmid: '22222222', nctIds: ['NCT01234567'], publicationDate: '2023 Sep 15' } } satisfies Omit<Source, 'id'>;
  const resultQuote = 'Among participants with recorded body weight at week 52, body weight reduction was >20% in 33 (13.4%) participants.';
  const unrelated = 'The sample included participants in the assessment protocol, as documented before the planned observation.';
  const blocks = Array.from({ length: 45 }, (_, index) => ({ id: 'b' + index, paragraph: index + 1, heading: 'Methods', text: unrelated + ' Item ' + index + '.' }));
  blocks.push({ id: 'b45', paragraph: 46, heading: 'Results', text: resultQuote });
  const text = blocks.map(row => row.text).join('\n\n');
  const doc = { ...newPaper, name: 'Open article with results', text, sha256: digest(text), acquired: 'fulltext',
    literatureDocument: { paperSourceId: 'S2', part: 'article', provider: 'PMC', license: 'CC BY 4.0' },
    evidence: { publisher: 'PMC', region: '国际', currentness: 'unconfirmed', originalSha256: 'open-fulltext', selection: 'complete', blocks },
  } satisfies Omit<Source, 'id'>;
  assert.equal(gapEvidenceCards([{ ...doc, id: 'S3' }], '减重应答阈值')[0]?.ref.quote, resultQuote);
  let queries = 0, retrievals = 0, models = 0;
  const preview = await runResearchGapPreview(store, frozen, { targetId: target.id, pmid: '22222222' }, {
    async search(current, session, requested, _signal, _checkpoint, options) {
      assert.deepEqual(requested, [{ field: 'pmid', value: '22222222' }]);
      assert.equal(options?.totalLimit, 1);
      const accepts = options?.acceptCandidate;
      assert.ok(accepts?.(newPaper));
      assert.equal(accepts?.({ ...newPaper, research: { ...newPaper.research, nctIds: ['NCT99999999'] } }), false);
      assert.equal(accepts?.({ ...newPaper, research: { ...newPaper.research, publicationDate: '2020 Jan 20' } }), false);
      assert.equal(accepts?.({ ...newPaper, research: { ...newPaper.research, publicationDate: undefined } }), false);
      queries++;
      const sources = await store.addSources(current.workspaceId, current.id, [newPaper], session, true);
      return { results: [{ query: requested[0]!, status: 'found', sourceIds: sources.map(source => source.id) }], sources: [], message: 'found' };
    },
    async fullText(current, ids, _signal, retry, selection) {
      assert.deepEqual(ids, ['S2']);
      assert.equal(retry, true);
      assert.deepEqual(selection, { part: 'article' });
      retrievals++;
      await store.addSources(current.workspaceId, current.id, [doc], 'session', true);
      return store.get(current.workspaceId, current.id);
    },
    async trials() { throw Error('no registry requests'); },
    runtime: { async *stream(input) {
      if (!models++) {
        const { evidence } = JSON.parse(input.messages[0]!.content[0]!.text) as { evidence: { id: string; quote: string }[] };
        const id = evidence.find(row => row.quote === resultQuote)?.id;
        assert.ok(id);
        yield { type: 'text-delta', text: JSON.stringify({ finding: '第 52 周体重有记录者中，减重 >20% 的占 13.4%。', evidence: [id] }) };
      } else yield { type: 'text-delta', text: '{"verified":true}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } },
  }, signal);
  assert.deepEqual([queries, retrievals, models], [1, 1, 2]);
  assert.equal(preview.status, '已核对字段');
  assert.deepEqual(preview.newSourceIds, ['S2', 'S3']);
  assert.equal(preview.field?.after.refs[0]?.sourceId, 'S3');
  const current = await store.get('w', job.id);
  assert.equal(previewReadyToCommit(current, preview), true);
  assert.deepEqual(current.briefRevisions, frozen.briefRevisions);
});

test('an exact PMID without a readable original leaves no partial source in the saved snapshot', async t => {
  const path = await mkdtemp(join(tmpdir(), 'gap-pmid-limited-')); t.after(() => rm(path, { recursive: true, force: true }));
  const { store, job } = await fixture(path);
  const frozen = await withFieldScope(store, job);
  const target = researchGapTargets(frozen).find(row => row.kind === 'field')!;
  const pmid = '22222222';
  let queries = 0;
  const search = researchSearch(store, async () => {
    queries++;
    const text = 'Public index entry for a related study.';
    return { sources: [{ name: 'Related study', text, sha256: digest(text), acquired: 'abstract',
      research: { kind: 'paper', pmid, nctIds: ['NCT01234567'], publicationDate: '2023-09-15' } }] };
  });
  const services = { search, async trials(): Promise<never> { throw Error('no registry request is needed'); },
    async fullText(original: Job, ids: string[]) {
      assert.deepEqual(ids, ['S2']);
      await store.addSources('w', job.id, [], 'session', true, undefined, false, { turn: original.nativeTurn, attempt: {
        paperSourceId: 'S2', status: '未确认自动读取许可', detail: '出版商未确认许可', checkedAt: job.createdAt, sourceIds: [],
      } });
      return store.get('w', job.id);
    },
  };
  const preview = await runResearchGapPreview(store, frozen, { targetId: target.id, pmid }, services, signal);
  assert.equal(preview.status, '许可待确认');
  assert.deepEqual(preview.newSourceIds, []);
  assert.deepEqual(preview.sourceSnapshot, frozen.researchSop?.sourceSnapshot);
  const saved = await store.get('w', job.id);
  assert.deepEqual(saved.sources, frozen.sources);
  assert.deepEqual(saved.briefRevisions, frozen.briefRevisions);
  assert.equal(saved.fullTextAttempts?.some(row => row.paperSourceId === 'S2'), false);
  assert.deepEqual(saved.researchAttempts?.map(({ status, sourceIds }) => ({ status, sourceIds })), [{ status: 'no-new', sourceIds: [] }]);
  assert.equal((await runResearchGapPreview(store, frozen, { targetId: target.id, pmid }, services, signal)).id, preview.id);
  assert.equal(queries, 1);
  const another = researchGapTargets(saved).find(row => row.kind === 'paper')!;
  const nextPreview = await runResearchGapPreview(store, saved, { targetId: another.id }, {
    ...services, fullText: async () => saved,
  }, signal);
  assert.equal(nextPreview.targetId, another.id);
});
