import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest } from '../src/materials.ts';
import { evidenceRef } from '../src/source-evidence.ts';
import { WorkbenchStore } from '../src/store.ts';
import { readTrialMaterials, trialMaterialAcquisition } from '../src/trial-materials.ts';

const nctId = 'NCT01234567';
const methods = 'Endpoint data will be retrieved at the final follow-up visit. Missing endpoint data will be imputed within each randomized group.';

function longProtocol() {
  const pages = 112;
  const content = 'BT /F1 11 Tf 45 770 Td (3.4. Handling of Dropouts or Missing Data) Tj 0 -16 Td (' + methods + ') Tj ET';
  const stream = (text: string) => '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages + ' /Kids [' + Array.from({ length: pages }, (_, i) => (i + 6) + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(''),
    stream(content),
    ...Array.from({ length: pages }, (_, i) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1200 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
      (i === pages - 1 ? '5' : '4') + ' 0 R >>'),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const start = pdf.length;
  pdf += 'xref\n0 ' + offsets.length + '\n0000000000 65535 f \n' +
    offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return new TextEncoder().encode(pdf);
}

function record() {
  const groups = [{ id: 'OG000', title: 'Treatment' }, { id: 'OG001', title: 'Placebo' }];
  return {
    hasResults: true,
    protocolSection: { identificationModule: { nctId, briefTitle: 'Controlled trial' }, statusModule: { resultsFirstPostDateStruct: { date: '2024-03-10' } } },
    documentSection: { largeDocumentModule: { largeDocs: [
      { hasProtocol: true, filename: 'Prot_001.pdf', label: 'Extension protocol' },
      { hasProtocol: true, filename: 'Prot_002.pdf', label: 'Study protocol' },
    ] } },
    resultsSection: {
      outcomeMeasuresModule: { outcomeMeasures: [{
        type: 'PRIMARY', reportingStatus: 'POSTED', title: 'Change in symptom score', groups,
        timeFrame: 'Baseline to Week 12', unitOfMeasure: 'points', paramType: 'MEAN', dispersionType: 'Standard Deviation',
        denoms: [{ units: 'Participants', counts: [{ groupId: 'OG000', value: '100' }, { groupId: 'OG001', value: '101' }] }],
        classes: [{ categories: [{ measurements: [{ groupId: 'OG000', value: '-2.4', spread: '0.5' }, { groupId: 'OG001', value: '0.1', spread: '0.2' }] }] }],
        analyses: [{ groupIds: ['OG000', 'OG001'], paramType: 'Mean Difference', paramValue: '-2.5', ciPctValue: '95',
          ciLowerLimit: '-3.3', ciUpperLimit: '-1.7', pValue: '0.01' }],
      }] },
      participantFlowModule: { groups, periods: [{ title: 'Through Week 12', milestones: [{ type: 'COMPLETED', achievements: [{ groupId: 'OG000', numSubjects: '97' }] }] }] },
      adverseEventsModule: { timeFrame: 'Week 12', eventGroups: [{ id: 'EG000', title: 'Treatment', seriousNumAffected: '2', seriousNumAtRisk: '100' }] },
    },
  };
}

test('retains registry table groups and original pages beyond the generic PDF limit', async () => {
  const pdf = longProtocol();
  const paths: string[] = [];
  const fetcher: typeof fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    paths.push(url.pathname);
    return url.hostname === 'clinicaltrials.gov' ? Response.json(record()) : new Response(pdf);
  };
  const [results, protocol, sap] = await readTrialMaterials(nctId, AbortSignal.timeout(8_000), fetcher);
  assert.deepEqual(paths, ['/api/v2/studies/' + nctId, '/large-docs/67/' + nctId + '/Prot_002.pdf']);
  assert.equal(results?.entry.status, '已取得');
  const blocks = results!.source!.evidence!.blocks;
  assert.ok(blocks.some(b => b.tableRow === 1 && /Baseline to Week 12.*points.*Treatment: 100 \| Placebo: 101/.test(b.text)));
  assert.ok(blocks.some(b => b.tableRow === 1 && /Treatment vs Placebo.*-2\.5.*95% CI -3\.3 to -1\.7/.test(b.text)));
  assert.ok(blocks.some(b => b.heading === 'Participant Flow' && b.text.includes('COMPLETED · Treatment: 97')));
  assert.ok(blocks.some(b => b.heading === 'Adverse Events' && b.text.includes('2/100')));
  assert.equal(results?.source?.trialMaterial?.date, '2024-03-10');
  assert.equal(sap?.entry.status, '未发布');
  assert.equal(protocol?.source?.pages, 112);
  assert.equal(protocol?.source?.evidence?.originalSha256, createHash('sha256').update(pdf).digest('hex'));
  const source = { ...protocol!.source!, id: 'S2' };
  assert.equal(evidenceRef(source, methods)?.location?.page, 112);
});

test('binds trial retrieval to a previously associated study and does not add the same snapshot twice', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'trial-materials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => ({ id, path: directory, title: id }));
  const task = await store.create({ kind: 'literature', workspaceId: 'w', title: 'Trial review', audience: 'Clinicians',
    notes: 'Public trial evidence', duration: 1, sources: [{ id: 'S1', name: 'Trial paper', text: nctId, sha256: digest(nctId), research: { kind: 'paper', nctIds: [nctId] } }] });
  const ready = await store.update('w', task.id, job => {
    Object.assign(job, { sessionId: 'session', phase: 'running', native: true, activeNative: true, nativeTurn: 1, materialScope: 'public' });
  });
  let calls = 0;
  const acquire = trialMaterialAcquisition(store, async () => {
    calls++;
    return Response.json({ ...record(), documentSection: undefined });
  });
  await assert.rejects(acquire(ready, ['NCT87654321'], AbortSignal.timeout(1000)), /本任务原文已登记/);
  await assert.rejects(acquire({ ...ready, nativeTurn: 2 }, [nctId], AbortSignal.timeout(1000)), /当前公开文献任务/);
  assert.equal(calls, 0);
  const first = await acquire(ready, [nctId], AbortSignal.timeout(1000));
  assert.deepEqual(first.sources.slice(0, 1), task.sources);
  assert.equal(first.trialMaterialAttempts?.[0]?.entries[0]?.sourceId, 'S2');
  await acquire(ready, [nctId], AbortSignal.timeout(1000));
  assert.equal(calls, 1);
  const second = await acquire(ready, [nctId], AbortSignal.timeout(1000), true);
  assert.equal(calls, 2);
  assert.deepEqual(second.sources.map(source => source.id), ['S1', 'S2']);
  const directedPaths: string[] = [];
  const directed = await trialMaterialAcquisition(store, async input => {
    directedPaths.push(new URL(input instanceof Request ? input.url : input).pathname);
    return Response.json(record());
  })(ready, [nctId], AbortSignal.timeout(1000), true, 'results');
  assert.deepEqual(directedPaths, ['/api/v2/studies/' + nctId]);
  assert.deepEqual(directed.trialMaterialAttempts?.[0]?.entries.slice(1), second.trialMaterialAttempts?.[0]?.entries.slice(1));
  assert.equal(directed.trialMaterialAttempts?.[0]?.entries[0]?.sourceId, 'S3');
  assert.deepEqual(directed.sources.slice(0, 2).map(source => source.id), ['S1', 'S2']);
  await assert.rejects(readTrialMaterials('NCT87654321', AbortSignal.timeout(1000), async () => Response.json(record())), /试验身份/);
});
