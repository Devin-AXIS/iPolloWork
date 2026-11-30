import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { saveLiteratureComposition } from '../src/literature-composition.ts';
import { inferLiteratureIntent, requestedAbstractComparison } from '../src/research-intent.ts';
import { shouldRunSop } from '../src/research-sop.ts';
import { paperSource, researchSearch } from '../src/research.ts';
import { WorkbenchStore } from '../src/store.ts';
import type { WritingRuntime } from '../src/research-writing.ts';

const question = '仅检索 PMID 11111111 和 22222222 两篇研究。仅依据实际取得的题录和摘要，比较人群、主要终点和结果。请保存可编辑文献简报与证据表。';
const buildPaper = (pmid: string, abstract: string) => paperSource({ title: 'Public randomized trial ' + pmid, abstract, pmid,
  pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/', europePmcUrl: '', doiUrl: '', pmcUrl: '', doi: '',
  year: '2023', journal: 'Public Journal', design: 'Randomized Controlled Trial', pubTypes: [], sources: ['PubMed'], authors: ['A Author'] },
'2026-11-27T05:00:00Z');

test('a specified abstract comparison uses only the requested papers and keeps rejected wording and original quotes in the evidence archive', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-comparison-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new WorkbenchStore(() => ({ id: 'w', title: 'Fixture', path }));
  const created = await store.create({ workspaceId: 'w', kind: 'literature', flow: 'conversation', title: '文献研读', notes: '', audience: '医务人员', duration: 5, sources: [] });
  const job = await store.update('w', created.id, row => {
    row.native = true; row.activeNative = true; row.sopEnabled = true; row.materialScope = 'public'; row.sessionId = 's';
    row.nativeTurn = 1; row.pendingTurnId = 't1'; row.phase = 'running';
    row.model = { provider: 'host-test', model: 'host-selected' };
    row.turns = [{ id: 't1', text: question, createdAt: '2026-11-27T05:00:00Z' }];
  });
  assert.equal(inferLiteratureIntent(question).mode, 'report');
  assert.equal(shouldRunSop(job), false);
  assert.equal(requestedAbstractComparison({ ...job, turns: [{ ...job.turns![0]!, text: question.replace('请保存可编辑文献简报与证据表。', '只在聊天里回答。') }] }), undefined);
  const sourceText = [
    'A multicenter randomized trial enrolled 100 patients with early disease. The primary endpoint was overall survival. At 1 year, overall survival was 80% in the intervention group and 75% in the control group.',
    'A multicenter randomized trial enrolled 200 patients with early disease. The primary endpoint was disease-free survival. Overall survival was similar in the two groups. The intervention was noninferior for disease-free survival.',
  ];
  const asked: string[] = [];
  const lookup = researchSearch(store, async query => {
    assert.equal(query.field, 'pmid');
    asked.push(query.value);
    const abstract = query.value === '11111111' ? sourceText[0]! : sourceText[1]!;
    return { sources: [buildPaper(query.value, abstract), buildPaper('33333333', abstract)] };
  });
  let calls = 0;
  const model: WritingRuntime = { async *stream(options) {
    assert.equal(options.model, 'host-selected');
    const input = JSON.parse(options.messages[0]!.content[0]!.text);
    let result: unknown;
    if (++calls === 1) {
      type Packet = { sourceId: string; evidence: {id: string; quote: string}[] };
      const [a, b] = input.papers as [Packet, Packet];
      const at = (packet: Packet, phrase: string) => packet.evidence.find(card => card.quote.includes(phrase))!.id;
      result = { topic: '随机试验研读', papers: [
        { sourceId: a.sourceId, cells: { lead: { text: '该试验以总生存为主要终点。', evidence: [at(a, 'primary endpoint')] },
          sample: { text: '入组 100 人。', evidence: [at(a, '100 patients')] },
          primary: { text: '1 年总生存为 80% 对 75%。', evidence: [at(a, '80%')] } } },
        { sourceId: b.sourceId, cells: { lead: { text: '该试验在无病生存达到非劣效。', evidence: [at(b, 'noninferior')] },
          sample: { text: '入组 100 人。', evidence: [at(a, '100 patients')] },
          primary: { text: '总生存达到非劣效。', evidence: [at(b, 'Overall survival was similar'), at(b, 'noninferior')] },
          secondary: { text: '两组总生存相近。', evidence: [at(b, 'Overall survival was similar')] } } },
      ] };
    } else if (Array.isArray(input.targets)) {
      assert.ok(input.targets.some((target: { sourceId: string; field: string }) => target.sourceId === 'S2' && target.field === 'sample'));
      result = { cells: [] };
    } else {
      result = { checked: input.claims.map((row: { id: number }) => row.id), issues: input.claims.filter((row: {text: string}) =>
        row.text === '总生存达到非劣效。').map((row: {id: number}) => ({ id: row.id, reason: '非劣效针对无病生存' })) };
    }
    yield { type: 'text-delta', text: JSON.stringify(result) };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } };
  const saved = await saveLiteratureComposition(store, model, job, 's', AbortSignal.timeout(8000), lookup);
  assert.deepEqual(asked, ['11111111', '22222222']);
  assert.deepEqual(saved.sources.map(source => source.research?.pmid), asked);
  assert.equal(saved.briefRevisions!.length, 1);
  const md = strFromU8(await store.artifact('w', job.id, 1, 'md'));
  assert.match(md, /研究设计与人群[\s\S]*研究内结果与适用范围[\s\S]*1 年总生存为 80% 对 75%[\s\S]*原始文献/);
  assert.doesNotMatch(md, /总生存达到非劣效|Overall survival was similar|原文编号或表述格式/);
  const docx = unzipSync(await store.artifact('w', job.id, 1, 'docx'));
  assert.equal(strFromU8(docx['word/document.xml']!).match(/<w:tbl>/gu)?.length, 2);
  assert.match(strFromU8(docx['word/_rels/document.xml.rels']!), /pubmed\.ncbi\.nlm\.nih\.gov\/11111111\/[\s\S]*pubmed\.ncbi\.nlm\.nih\.gov\/22222222\//);
  const archive = JSON.parse(strFromU8(await store.artifact('w', job.id, 1, 'json')));
  assert.match(archive.abstractComparison.reviewIssues.join('\n'), /原文编号或表述格式[\s\S]*非劣效针对无病生存/);
  assert.ok(archive.claimEvidence.every((entry: { refs: { location?: unknown }[] }) => entry.refs[0]?.location));
  assert.match(JSON.stringify(archive.claimEvidence), /Overall survival was similar in the two groups/);
});
