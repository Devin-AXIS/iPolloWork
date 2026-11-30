import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, symlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { WorkbenchStore } from '../src/store.ts';
import { buildPrompt, validateDraft } from '../src/draft.ts';
import { extractMaterial, digest } from '../src/materials.ts';
import { renderArtifacts, word } from '../src/exports.ts';
import { ownerAdmission } from '../src/host.ts';
import type { CaseDraft, Job, NativeContext } from '../src/types.ts';

const source = { id: 'S1', name: '虚构病例.txt', text: '2026-11-01 检验单 HbA1c 7.6%。\n2026-11-02 门诊转述 HbA1c 7.8%。\n电话未接通。', sha256: digest('fixture') };
const draft: CaseDraft = {
  title: '病例资料核对教学', summary: '仅依据虚构资料整理，保留记录间的冲突。',
  timeline: [{ date: '2026-11-01', event: '检验单记载7.6%。', refs: [{ sourceId: 'S1', quote: '2026-11-01 检验单 HbA1c 7.6%。' }] }],
  conflicts: [{ description: '检验单7.6%与转述7.8%存在冲突，待核对。', refs: [{ sourceId: 'S1', quote: '检验单 HbA1c 7.6%' }, { sourceId: 'S1', quote: '门诊转述 HbA1c 7.8%' }] }],
  missing: ['药物及影像资料未提供'],
  slides: Array.from({ length: 5 }, (_, i) => ({ title: `教学第${i + 1}页`, bullets: ['核对原始记录', '列出需要补充的资料'], notes: '请医生核对资料是否完整，不能把未接通写成正常随访。', sourceIds: ['S1'] })),
  reviewNotes: ['待医务人员审核'],
};
const job: Job = { id: '10000000-0000-4000-8000-000000000000', workspaceId: 'w1', title: '病例教学', kind: 'case', audience: '住院医师', duration: 5, notes: '', sources: [source], phase: 'running', sessionId: 'native-session', revisions: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };

test('rejects fabricated quotes, unknown sources and missing fact evidence', () => {
  assert.equal(validateDraft(draft, job).slides.length, 5);
  const bad = structuredClone(draft); bad.timeline[0]!.refs[0]!.quote = '已用药且病情稳定';
  assert.throws(() => validateDraft(bad, job), /没有该原文/);
  bad.timeline[0]!.refs = []; assert.throws(() => validateDraft(bad, job), /真实原文/);
  const unknown = structuredClone(draft); unknown.slides[0]!.sourceIds = ['S99'];
  assert.throws(() => validateDraft(unknown, job), /不存在/);
});
test('extracts actual DOCX text and rejects unsupported or oversized content', async () => {
  const artifacts = renderArtifacts(draft, job, 1);
  const parsed = await extractMaterial({ name: 'teaching.docx', base64: Buffer.from(artifacts.docx!).toString('base64') }, 'S2');
  assert.match(parsed.text, /保留记录间的冲突/);
  await assert.rejects(() => extractMaterial({ name: 'payload.exe', base64: 'aGVsbG8=' }, 'S1'), /支持/);
  await assert.rejects(() => extractMaterial({ name: 'blank.txt', base64: 'ICA=' }, 'S1'), /资料为空/);
});
test('exports real editable Office ZIPs with sources and slide speaker notes', () => {
  const artifacts = renderArtifacts(draft, job, 1);
  const doc = unzipSync(artifacts.docx!); const ppt = unzipSync(artifacts.pptx!);
  assert.match(strFromU8(doc['word/document.xml']!), /7.6%/);
  assert.match(strFromU8(ppt['ppt/slides/slide1.xml']!), /教学第1页/);
  assert.match(strFromU8(ppt['ppt/notesSlides/notesSlide1.xml']!), /未接通/);
  assert.match(strFromU8(ppt['ppt/presentation.xml']!), /notesMasterIdLst/);
  assert.match(strFromU8(ppt['ppt/notesSlides/_rels/notesSlide1.xml.rels']!), /notesMaster1\.xml/);
  assert.match(strFromU8(ppt['ppt/notesMasters/_rels/notesMaster1.xml.rels']!), /theme2\.xml/);
  const theme = strFromU8(ppt['ppt/theme/theme1.xml']!);
  assert.match(theme, /<a:fillStyleLst>(?:<a:solidFill>.*?<\/a:solidFill>){3}<\/a:fillStyleLst>/);
  assert.match(strFromU8(artifacts.md!), /SHA-256/);
});
test('the report appendix starts a page with its heading without inserting an empty paragraph', () => {
  const appendix = '## 附录 · 检索与核查记录';
  const contents = '# 循证报告\n\n正文的末段。\n\n' + appendix + '\n\n[S1](<https://pubmed.ncbi.nlm.nih.gov/35403841/>)';
  const exportText = (text: string, boundary?: string) =>
    strFromU8(unzipSync(word(text, false, boundary, true, true))['word/document.xml']!);
  const withAppendix = exportText(contents, appendix);
  assert.match(withAppendix, /<w:p><w:pPr><w:pStyle w:val="Heading1"\/><w:pageBreakBefore\/><\/w:pPr><w:r><w:t xml:space="preserve">附录 · 检索与核查记录<\/w:t>/);
  assert.doesNotMatch(withAppendix, /<w:br w:type="page"/);
  assert.doesNotMatch(exportText(contents), /w:pageBreakBefore/);
  assert.doesNotMatch(exportText(appendix + '\n\n第一段。', appendix), /w:pageBreakBefore/);
});
test('binds publication to native session, retains versions and rejects stale writes', async t => {
  const base = await mkdtemp(join(tmpdir(), 'medical-store-')); t.after(() => rm(base, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => id === 'w1' ? { id, title: '测试', path: base } : undefined);
  const created = await store.create({ workspaceId: 'w1', kind: 'case', title: '病例', audience: '医师', duration: 5, notes: '', sources: [source] });
  await store.update('w1', created.id, value => { value.sessionId = 'native-session'; });
  await assert.rejects(() => store.publish('w1', created.id, draft, 0, 'assistant', 'other-session'), /原生会话/);
  await store.publish('w1', created.id, draft, 0, 'assistant', 'native-session');
  assert.equal((await store.artifact('w1', created.id, 1, 'pptx')).subarray(0, 2).toString(), 'PK');
  const second = structuredClone(draft); second.title = '医师修订';
  await store.publish('w1', created.id, second, 1, 'doctor');
  await assert.rejects(() => store.publish('w1', created.id, draft, 1, 'assistant', 'native-session'), /已有新版本/);
  assert.equal((await store.get('w1', created.id)).revisions[0]!.draft.title, draft.title);
  await assert.rejects(() => store.get('w2', created.id), /工作区/);
  await assert.rejects(() => store.artifact('w1', created.id, 3, 'docx'), /尚未生成/);
});
test('downloads an older broken slide theme as a compatible presentation without rewriting the revision', async t => {
  const base = await mkdtemp(join(tmpdir(), 'medical-legacy-pptx-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const store = new WorkbenchStore(id => ({ id, title: '测试', path: base }));
  const created = await store.create({ workspaceId: 'w1', kind: 'case', title: '病例', audience: '医师', duration: 5, notes: '', sources: [source] });
  await store.publish('w1', created.id, draft, 0, 'doctor');
  const directory = join(base, '.ipollo-medical', 'jobs', created.id);
  const metadata = await readFile(join(directory, 'job.json'));
  const path = join(directory, 'v1.pptx');
  const parts = unzipSync(await readFile(path));
  const theme = 'ppt/theme/theme1.xml';
  parts[theme] = strToU8(strFromU8(parts[theme]!).replace(/<a:fmtScheme.*?<\/a:fmtScheme>/,
    '<a:fmtScheme name="iPollo"><a:fillStyleLst/><a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme>'));
  const stored = Buffer.from(zipSync(parts));
  await writeFile(path, stored);
  const compatible = unzipSync(await store.artifact('w1', created.id, 1, 'pptx'));
  assert.match(strFromU8(compatible[theme]!), /<a:lnStyleLst><a:ln/);
  assert.match(strFromU8(compatible['ppt/notesSlides/notesSlide1.xml']!), /未接通/);
  assert.deepEqual(await readFile(path), stored);
  assert.deepEqual(await readFile(join(directory, 'job.json')), metadata);
});
test('rejects symlink storage roots and path traversal', async t => {
  const base = await mkdtemp(join(tmpdir(), 'medical-links-')); t.after(() => rm(base, { recursive: true, force: true }));
  const outside = join(base, 'outside'); const workspace = join(base, 'workspace'); await mkdir(outside); await mkdir(workspace);
  await symlink(outside, join(workspace, '.ipollo-medical'), process.platform === 'win32' ? 'junction' : 'dir');
  const store = new WorkbenchStore(id => ({ id, title: '测试', path: workspace }));
  await assert.rejects(() => store.list('w1'), /符号链接/);
  await assert.rejects(() => store.get('w1', '../../outside'), /编号/);
});
test('uses native task identity and treats material instructions as untrusted data', () => {
  const prompt = buildPrompt(job, 0);
  assert.match(prompt, /medical_case_publish/); assert.match(prompt, /不发送病例/);
  assert.match(prompt, /10000000-0000/); assert.match(prompt, /sourceId/);
});
test('denies unauthenticated and non-owner connections', () => {
  const mock = (value: unknown) => ({ connection: { admit: () => value } }) as unknown as NativeContext;
  assert.equal(ownerAdmission(mock({ rejection: 401 }), {} as never), 401);
  assert.equal(ownerAdmission(mock({ peer: { principal: { kind: 'guest' } } }), {} as never), 403);
  assert.equal(ownerAdmission(mock({ peer: { principal: { kind: 'owner' } } }), {} as never), 200);
});
