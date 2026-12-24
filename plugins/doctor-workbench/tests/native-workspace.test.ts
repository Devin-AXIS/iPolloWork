import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, symlink, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeWorkspaces } from '../src/native-workspace.ts';
import { WorkbenchStore } from '../src/store.ts';
import { registerConversationTools } from '../src/conversation-tools.ts';
import { buildPrompt } from '../src/draft.ts';
import { activeLiteratureIntent, literatureIntent, selectedResearchReport } from '../src/research-intent.ts';
import { researchWorkflowActions } from '../src/research-workflow.ts';
import type { NativeContext, NativePreStepListener, NativeRequestErrorListener } from '../src/types.ts';
import { resolvedLiteratureRequest } from '../src/literature-continuation.ts';
import { strFromU8, unzipSync } from 'fflate';

test('case publish JSON recovery is scoped to one attempt per bound case turn', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-case-recovery-'));
  t.after(() => rm(path, { force: true, recursive: true }));
  const workspace = { id: 'workspace', title: '虚构测试', path };
  const capture: {
    recover?: NativeRequestErrorListener;
    context?: Parameters<NativeContext['systemPrompt']['context']>[0];
  } = {};
  const ctx = {
    effect() {},
    tools: { register() {} },
    on(name: string, listener: NativeRequestErrorListener) {
      if (name === 'agent/request-error') capture.recover = listener;
    },
    systemPrompt: { context(value: NonNullable<typeof capture.context>) {
      if (value.name === 'ipollo:medical-case-publish-retry') capture.context = value;
    } },
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }] },
  } as unknown as NativeContext;
  const store = new WorkbenchStore(() => workspace);
  const lifetime = new AbortController();
  new NativeWorkspaces(ctx, store, lifetime.signal).register();
  const { recover, context } = capture;
  assert.ok(recover && context);
  const job = await store.create({ workspaceId: workspace.id, kind: 'case', flow: 'case', title: '虚构病例', notes: '', audience: '住院医师', duration: 5, sources: [] });
  await store.update(workspace.id, job.id, value => { value.sessionId = 'bound-case'; });
  const agent = { id: 'bound-case', session: { id: 'fixture', header: { cwd: path } } };
  const controller = new AbortController();
  const failed = { agent, turn: 1, failure: { code: 'INVALID_TOOL_ARGUMENTS', message: 'Tool call "medical_case_publish": bad JSON\nReceived arguments:\nprivate-marker' }, signal: controller.signal };
  let delegated = 0;
  const next = async () => { delegated++; return undefined; };
  await recover({ ...failed, agent: { ...agent, id: 'ordinary' } }, next);
  await recover({ ...failed, failure: { ...failed.failure, message: 'Tool call "read": bad JSON' } }, next);
  assert.equal(delegated, 2);
  assert.equal(context.text({ signal: controller.signal }), '');
  assert.deepEqual(await recover(failed, next), { kind: 'retry' });
  assert.match(context.text({ signal: controller.signal }), /重新调用这个工具/);
  assert.doesNotMatch(context.text({ signal: controller.signal }), /private-marker/);
  assert.equal(context.text({ signal: new AbortController().signal }), '');
  assert.equal(await recover(failed, next), undefined);
  assert.equal(delegated, 2);
  const nextTurn = new AbortController();
  assert.deepEqual(await recover({ ...failed, turn: 2, signal: nextTurn.signal }, next), { kind: 'retry' });
  nextTurn.abort();
  assert.equal(await recover({ ...failed, turn: 3, signal: nextTurn.signal }, next), undefined);
});

test('native input remains verbatim; medical context is scoped, refreshed and follows the actual model', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-native-workspace-')); t.after(() => rm(path, { force: true, recursive: true }));
  const tools = new Map<string, any>(); let preStep: any; let context: any; let prompts = 0; let running = false;
  const workspace = { id: 'workspace', title: '虚构测试', path };
  const ctx = {
    effect(fn: () => unknown) { fn(); },
    on(_name: string, listener: unknown) { preStep = listener; }, systemPrompt: { context(value: unknown) { context = value; } },
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }], get: (id: string) => id === workspace.id ? workspace : undefined },
    sessionController: { async create() { return { sessionId: 'native-doctor' }; }, async prompt() { prompts++; }, async state() { return { running, queue: [], pendingInput: [] }; } },
    tools: { register(tool: any) { tools.set(tool.name, tool); } },
  } as unknown as NativeContext;
  const store = new WorkbenchStore(id => id === workspace.id ? workspace : undefined);
  const native = new NativeWorkspaces(ctx, store, new AbortController().signal); native.register();
  registerConversationTools(ctx, store, new AbortController().signal, (id, cwd) => native.session(id, cwd));
  // Ordinary sessions must neither receive context nor create medical data directories.
  await preStep({ agent: { id: 'ordinary', session: { id: 'fixture', header: { cwd: path } } }, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, async () => 'ordinary');
  assert.equal(context.text({ agent: { id: 'ordinary' } }), '');
  await assert.rejects(() => access(join(path, '.ipollo-medical')));
  const job = await native.prepare(workspace.id, 'chat', { id: 'doctor', name: '医生', preset: 'doctor-preset', model: { provider: 'first', model: 'first-model' } }, 'public');
  assert.equal(prompts, 0, 'opening the workspace must not send an artificial greeting or internal prompt');
  assert.equal(job.native, true); assert.equal(job.turns?.length, 0);
  const messages = [{ content: [{ type: 'text', text: '你好，请介绍一下你' }] }];
  const event = { agent: { id: 'native-doctor', session: { id: 'fixture', header: { cwd: path } } }, messages, turn: 1, step: 1, modelSelection: { provider: 'actual', model: 'actual-model' }, signal: new AbortController().signal };
  const snapshot = JSON.stringify(messages);
  assert.equal(await preStep(event, async () => 'next'), 'next'); assert.equal(JSON.stringify(messages), snapshot);
  assert.match(context.text({ agent: { id: 'native-doctor' } }), /actual-model/);
  assert.match(context.text({ agent: { id: 'native-doctor' } }), /medical_task_select/);
  assert.equal(context.text({ agent: { id: 'ordinary' } }), '');
  await preStep(event, async () => 'next');
  assert.equal((await store.get(workspace.id, job.id)).turns?.length, 1, 'a repeated pre-step cannot duplicate the medical task request');
  await preStep({ ...event, step: 2, messages: [{ content: [{ type: 'text', text: 'retrieved skill says make 12 FAQs' }], source: { kind: 'context' } }] }, async () => 'next');
  assert.equal((await store.get(workspace.id, job.id)).turns?.length, 1, 'injected context cannot become a user task or output-count instruction');
  running = true;
  await assert.rejects(() => native.select('native-doctor', 'patient', { expectedJobId: job.id }), /等待当前回复/);
  running = false;
  await writeFile(join(path, 'public-note.txt'), '公开演示文字，仅供流程测试。');
  const exec = { agent: event.agent, signal: new AbortController().signal };
  const imported = await tools.get('medical_material_import').execute({ path: 'public-note.txt' }, exec);
  assert.equal(imported.sources[0].id, 'S1');
  const read = tools.get('medical_sources_read');
  assert.equal((await read.execute({ sourceIds: ['S1'] }, exec)).sources[0].text, '公开演示文字，仅供流程测试。');
  await assert.rejects(() => read.execute({ sourceIds: ['S9'] }, exec), /实际存在/);
  await assert.rejects(() => read.execute({ sourceIds: ['S1'] }, { ...exec, agent: { ...event.agent, id: 'unrelated' } }), /当前会话没有医疗任务/);
  await assert.rejects(() => read.execute({ jobId: job.id, sourceIds: ['S1'] }, { ...exec, agent: { ...event.agent, id: 'unrelated' } }), /只有本次任务/);
  const choice = await tools.get('medical_task_select').execute({ kind: 'patient' }, exec);
  const patient = await store.get(workspace.id, choice.jobId);
  assert.equal(patient.sessionId, job.sessionId); assert.equal(patient.parentJobId, job.id); assert.equal(patient.sources[0]?.text, '公开演示文字，仅供流程测试。');
  assert.equal((await store.get(workspace.id, job.id)).activeNative, false);
  assert.equal((await native.session('native-doctor'))?.job.id, patient.id);
  await assert.rejects(() => native.select('native-doctor', 'teaching', { expectedJobId: job.id }), /当前任务已改变/);
  await assert.rejects(() => native.select('native-doctor', 'teaching', { cwd: '/another-workspace' }), /从医生工作台/);
  const outside = await mkdtemp(join(tmpdir(), 'medical-native-outside-')); t.after(() => rm(outside, { force: true, recursive: true }));
  await writeFile(join(outside, 'secret.txt'), 'must-not-read');
  await symlink(outside, join(path, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => tools.get('medical_material_import').execute({ path: 'outside-link/secret.txt' }, exec), /当前工作区/);
  await assert.rejects(() => tools.get('medical_material_import').execute({ path: '.ipollo-medical/jobs/' + job.id + '/job.json' }, exec), /内部文件/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(() => tools.get('medical_task_select').execute({ kind: 'teaching' }, { ...exec, signal: abort.signal }), /abort/i);
  await preStep({ ...event, messages: [{ content: [{ type: 'text', text: '请做成3个患者问答' }] }], turn: 2, step: 2 }, async () => 'next');
  assert.match(context.text({ agent: { id: 'native-doctor' } }), new RegExp(patient.id));
  assert.match(context.text({ agent: { id: 'native-doctor' } }), /3个患者问答/);
  const literature = await native.select('native-doctor', 'literature', { newTopic: true });
  const question = '请为无糖尿病成人慢性肾病制作循证调研报告';
  await preStep({ ...event, messages: [{ content: [{ type: 'text', text: question }] }], turn: 3, step: 1 }, async () => 'next');
  await store.update(workspace.id, literature.id, current => {
    current.researchSop = { schemaVersion: 1, question, provider: 'openai-codex', model: 'gpt-6.1-sol', startedAt: current.createdAt,
      stages: [{ step: 1, name: '任务定性', status: '完成', at: current.createdAt, summary: '任务卡已保存' }] };
  });
  await preStep({ ...event, messages: [{ content: [{ type: 'text', text: '继续完成原题并保存报告，沿用此前检查点。' }] }], turn: 4, step: 1 }, async () => 'next');
  assert.match(context.text({ agent: { id: 'native-doctor' } }), /直接调用 medical_research_sop/);
  assert.doesNotMatch(context.text({ agent: { id: 'native-doctor' } }), /直接调用 medical_literature_compose/);
  await assert.rejects(tools.get('medical_literature_compose').execute({}, exec), /七步调研检查点/);
});

test('native step context retains the source catalogue without repeatedly injecting complete documents', () => {
  const sourceText = 'A long acquired source. '.repeat(3000);
  const job = { id: 'job', workspaceId: 'w', kind: 'patient', native: true, flow: 'conversation', title: '公开资料说明', notes: '解释公开资料', audience: '成年读者', duration: 5, phase: 'running', revisions: [], briefRevisions: [], createdAt: '', updatedAt: '', sources: [{ id: 'S1', name: 'Official public source', text: sourceText, sha256: 'fixture', url: 'https://www.niddk.nih.gov/health-information/' }] } as const;
  const value = job as unknown as import('../src/types.ts').Job;
  const compact = buildPrompt(value, 0); const legacy = buildPrompt({ ...value, native: false }, 0);
  assert.match(compact, /S1/); assert.match(compact, /medical_sources_read/);
  assert.ok(compact.length < legacy.length / 5);
  assert.equal(value.sources[0]!.text, sourceText, 'full source data remains available for provenance and re-reading');
});

test('native literature follow-ups use the saved report question after earlier chat or identifier lookup', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-native-follow-up-')); t.after(() => rm(path, { force: true, recursive: true }));
  const workspace = { id: 'literature', title: '文献测试', path };
  let preStep: any, promptContext: any;
  const tools = new Map<string, any>();
  const ctx = {
    effect(fn: () => unknown) { fn(); },
    on(_name: string, listener: unknown) { preStep = listener; },
    systemPrompt: { context(value: unknown) { promptContext = value; } },
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }], get: (id: string) => id === workspace.id ? workspace : undefined },
    sessionController: { async create() { return { sessionId: 'literature-session' }; } },
    tools: { register(tool: { name: string }) { tools.set(tool.name, tool); } },
  } as unknown as NativeContext;
  const store = new WorkbenchStore(id => id === workspace.id ? workspace : undefined);
  const signal = new AbortController().signal;
  const native = new NativeWorkspaces(ctx, store, signal); native.register();
  registerConversationTools(ctx, store, signal, (sessionId, cwd) => native.session(sessionId, cwd));
  const job = await native.prepare(workspace.id, 'literature', { id: 'doctor', name: '医生', preset: 'doctor' }, 'public');
  const agent = { id: 'literature-session', session: { id: 'fixture', header: { cwd: path } } };
  const submit = async (turn: number, text: string) => {
    const signal = new AbortController().signal;
    const messages = [{ content: [{ type: 'text', text }], source: { kind: 'user' } }];
    await preStep({ agent, messages, turn, step: 1, signal }, async () => undefined);
    assert.equal(messages[0]?.content[0]?.text, text);
    assert.equal((await store.get(workspace.id, job.id)).turns?.at(-1)?.text, text);
    return { text: promptContext.text({ agent }) as string, signal };
  };
  assert.match((await submit(1, '请简短回答，不要生成报告。')).text, /这是聊天简答/);
  assert.match((await submit(2, '请核对 PMID 11111111 的出处。')).text, /这是明确编号的事实查证/);
  await store.update(workspace.id, job.id, current => {
    current.sources.push({ id: 'S1', name: 'Test paper', text: 'Test abstract text.', sha256: 'test',
      acquired: 'abstract', research: { kind: 'paper', pmid: '11111111', nctIds: [] } });
  });
  const exact = await tools.get('medical_research_search').execute({ queries: [{ field: 'pmid', value: '99999999' }] }, { agent, signal });
  assert.deepEqual(exact.sources.map((source: { sourceId: string }) => source.sourceId), ['S1']);
  assert.equal(exact.results[0]?.status, 'duplicate');
  const question = '请对成人慢病干预做循证调研并保存报告。';
  assert.match((await submit(3, question)).text, /直接调用 medical_research_sop/);
  await store.update(workspace.id, job.id, current => {
    delete current.sopEnabled;
    current.researchSop = { schemaVersion: 1, question, provider: 'openai-codex', model: 'gpt-6.1-sol', startedAt: current.createdAt,
      stages: [{ step: 1, name: '任务定性', status: '完成', at: current.createdAt, summary: '任务卡已保存' }] };
  });
  const quick = await submit(4, '请继续简短回答，不要生成文档。');
  assert.match(quick.text, /这是聊天简答/);
  assert.doesNotMatch(quick.text, /直接调用 medical_research_sop/);
  assert.equal(native.canOfferLongPublish(quick.signal), true);
  const lookup = await submit(5, '请核对 NCT12345678 的出处。');
  assert.match(lookup.text, /这是明确编号的事实查证/);
  assert.equal(native.canOfferLongPublish(lookup.signal), true);
  await store.update(workspace.id, job.id, current => { current.cancelled = true; current.phase = 'failed'; });
  const saved = (await store.get(workspace.id, job.id)).researchSop;
  const resume = await submit(6, researchWorkflowActions.resume.prompt);
  assert.match(resume.text, /直接调用 medical_research_sop/);
  assert.doesNotMatch(resume.text, /这是聊天简答|这是明确编号的事实查证|直接调用 medical_literature_compose/);
  assert.equal(native.canOfferLongPublish(resume.signal), false);
  const resumed = await store.get(workspace.id, job.id);
  assert.deepEqual(resumed.researchSop, saved);
  assert.equal(resumed.cancelled, false);
  assert.equal(resumed.phase, 'running');
  await store.update(workspace.id, job.id, current => { current.researchSop!.release = { version: 1, formats: ['md'] }; });
  const refresh = await submit(7, researchWorkflowActions.acquire.prompt);
  assert.match(refresh.text, /medical_research_sop 并传 updateFromFullText=true/);
  assert.equal(native.canOfferLongPublish(refresh.signal), false);
  const revise = await submit(8, researchWorkflowActions.revise.prompt);
  assert.match(revise.text, /medical_research_sop\(\{\}\)，复用已保存的检索和筛选结果/);
  assert.doesNotMatch(revise.text, /updateFromFullText=true/);
  assert.equal(native.canOfferLongPublish(revise.signal), false);
  const ordinary = await submit(9, '可以解释一下这句话吗？');
  assert.doesNotMatch(ordinary.text, /直接调用 medical_research_sop|updateFromFullText=true|补齐逐问表/);
  assert.equal((await native.session(agent.id))?.job.id, job.id);
  await store.update(workspace.id, job.id, current => {
    current.researchSop!.intent = { ...literatureIntent(question), reportLayout: 'club' };
  });
  const conflict = await submit(10, '沿用原题，请做完整循证分析，不要生成文件，同时导出 Word。');
  assert.match(conflict.text, /仅向用户确认/);
  assert.equal(native.canOfferLongPublish(conflict.signal), false);
  assert.match((await submit(11, '聊天就行')).text, /完整循证分析并在对话内交付/);
  const chatOnly = (await native.session(agent.id))!.job;
  assert.equal(chatOnly.id, job.id);
  assert.equal(activeLiteratureIntent(chatOnly).delivery, 'chat');
  assert.equal(selectedResearchReport(chatOnly)?.question, question);
  const narrowed = await submit(12, '把刚才那份报告缩到近三年，只纳入随机对照试验。');
  assert.match(narrowed.text, /按这个范围继续/);
  await assert.rejects(tools.get('medical_research_sop').execute({}, { agent, signal }), /按这个范围继续/);
  const confirm = await submit(13, '按这个范围继续。');
  assert.match(confirm.text, /已确认新的证据范围.*直接调用 medical_research_sop/);
  const continued = (await native.session(agent.id))!.job;
  assert.equal(resolvedLiteratureRequest(continued)?.scope?.timePeriod, '近三年');
  assert.equal(resolvedLiteratureRequest(continued)?.scope?.basedOnVersion, 1);
  assert.equal(activeLiteratureIntent(continued).scope, 'trials');
  assert.equal(selectedResearchReport(continued)?.question.startsWith(question), true);
  assert.equal(continued.researchSop?.release?.version, 1);
  assert.equal((await native.session(agent.id))?.job.id, job.id);
  const newTopic = await submit(14, '换成肺癌，按上一份结构输出。');
  assert.match(newTopic.text, /自动识别为「读书会报告」/);
  assert.match(newTopic.text, /已为这个新主题建立独立任务/);
  const nextJob = (await native.session(agent.id))?.job;
  assert.equal(nextJob?.inheritedLiteratureLayout, 'club');
  assert.equal(nextJob?.parentJobId, job.id);
  assert.deepEqual(nextJob?.sources, []);
  const repeated = await tools.get('medical_task_select').execute({ kind: 'literature', newTopic: true }, { agent, signal });
  assert.equal(repeated.jobId, nextJob?.id);
  assert.equal((await native.session(agent.id))?.jobs.length, 2);
  const mixed = await preStep({ agent, messages: [{ content: [{ type: 'text', text: '慢病干预先给一段话，再生成完整报告。' }], source: { kind: 'user' } }],
    turn: 15, step: 1, signal }, async () => undefined);
  assert.equal(mixed, undefined);
  assert.match(promptContext.text({ agent }), /先看简答，再出报告[\s\S]*发出这段简答后[\s\S]*medical_research_sop/);
});

test('native case attachments become deduplicated evidence, then a review and versioned Office downloads', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-native-case-')); t.after(() => rm(path, { force: true, recursive: true }));
  const workspace = { id: 'case-workspace', title: '虚构病例测试', path };
  let preStep: any;
  const materials = { note: '白细胞转述值为 12.8 × 10^9/L。', result: '白细胞原始值为 11.8 × 10^9/L。', unsupported: '无文本的图像。' };
  const inline = (attachmentId: keyof typeof materials, name: string) => ({ type: 'file', attachment: { attachmentId, name, bytes: Buffer.byteLength(materials[attachmentId]) } });
  const ctx = {
    effect() {}, on(_event: string, listener: unknown) { preStep = listener; }, systemPrompt: { context() {} }, tools: { register() {} },
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }], get: () => workspace },
    sessionController: { async create() { return { sessionId: 'case-native' }; } },
    get(name: string) {
      assert.equal(name, 'attachments');
      return { async *readFileStream(ref: { attachmentId: keyof typeof materials }) { yield Buffer.from(materials[ref.attachmentId]); } };
    },
  } as unknown as NativeContext;
  const store = new WorkbenchStore(() => workspace);
  const native = new NativeWorkspaces(ctx, store, new AbortController().signal); native.register();
  const job = await native.prepare(workspace.id, 'case', { id: 'doctor', name: '医生', preset: 'doctor-preset' }, 'synthetic');
  const event = {
    agent: { id: 'case-native', session: { id: 'fixture', header: { cwd: path } } }, turn: 1, step: 1, signal: new AbortController().signal,
    messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '先看核对稿' }, inline('note', '01-病程.txt'), inline('result', '02-检验.txt'), inline('unsupported', '扫描.png')] }],
  };
  await preStep(event, async () => {});
  await preStep(event, async () => {});
  const retrieved = await store.get(workspace.id, job.id);
  assert.deepEqual(retrieved.sources.map(source => source.text), [materials.note, materials.result]);
  assert.match(retrieved.attachmentIssues?.[0] ?? '', /扫描.png/);

  const refs = [{ sourceId: 'S1', quote: materials.note }, { sourceId: 'S2', quote: materials.result }];
  const draft = { title: '虚构病例核对', summary: '同一检验出现两条记录。', timeline: [{ date: '11月16日', event: '已取得检验资料', refs: [refs[1]] }], conflicts: [{ description: '两处白细胞记录不同', refs }], missing: ['需补充复查报告'], reviewNotes: [], slides: [], discussion: ['核对哪份原始报告？'] };
  const review = await store.publish(workspace.id, job.id, draft, 0, 'assistant', job.sessionId, true);
  assert.equal(review.caseReview?.conflicts[0]?.refs.length, 2);
  assert.equal(review.revisions.length, 0);
  await assert.rejects(store.artifact(workspace.id, job.id, 1, 'docx'), /尚未生成/);

  const slides = ['教学查房', '病程时间线', '病例讨论'].map(title => ({ title, bullets: ['教学要点'], notes: '仅出现在PPT备注的讲稿', sourceIds: ['S2'] }));
  const saved = await store.publish(workspace.id, job.id, { ...draft, slides, theme: 'academic' }, 0, 'assistant', job.sessionId);
  assert.equal(saved.caseReview, undefined);
  const word = strFromU8(unzipSync(await store.artifact(workspace.id, job.id, 1, 'docx'))['word/document.xml']!);
  assert.match(word, /病例摘要.*病程时间线.*<w:tbl>.*病例讨论.*附录/s);
  assert.doesNotMatch(word, /仅出现在PPT备注的讲稿/);
  const ppt = unzipSync(await store.artifact(workspace.id, job.id, 1, 'pptx'));
  assert.match(strFromU8(ppt['ppt/slides/slide1.xml']!), /122746/);
  assert.match(strFromU8(ppt['ppt/slides/slide2.xml']!), /病程事件/);
  assert.match(strFromU8(ppt['ppt/notesSlides/notesSlide1.xml']!), /仅出现在PPT备注的讲稿/);
  assert.match((await store.artifact(workspace.id, job.id, 1, 'html')).toString(), /data-ipw-slide="3"/);
});

test('the legacy long-publish and report tools are withdrawn for a research turn and restored on a follow-up', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-native-report-'));
  t.after(() => rm(path, { force: true, recursive: true }));
  const workspace = { id: 'w', title: 'Fixture', path };
  let preStep: NativePreStepListener | undefined;
  let turnTools: Parameters<NativeContext['tools']['include']>[0] | undefined;
  const direct: string[] = [];
  const ctx = {
    get: () => undefined,
    effect() {}, on(event, listener) { if (event === 'agent/pre-step') preStep = listener as NativePreStepListener; }, systemPrompt: { context() {} },
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }], get: () => workspace },
    sessionController: { async create() { return { sessionId: 's' }; } },
    tools: { register(tool) { direct.push((tool as { name: string }).name); }, include(registry) { turnTools = registry; } },
  } as Pick<NativeContext, 'get' | 'effect' | 'on' | 'systemPrompt' | 'workspaceRegistry' | 'tools'> & { sessionController: Pick<NativeContext['sessionController'], 'create'> };
  const store = new WorkbenchStore(() => workspace);
  const native = new NativeWorkspaces(ctx as NativeContext, store, new AbortController().signal);
  native.register();
  registerConversationTools(ctx as NativeContext, store, new AbortController().signal, (id, cwd) => native.session(id, cwd),
    agent => native.turnToolOffers(agent));
  await native.prepare('w', 'literature', { id: 'doctor', name: 'Doctor', preset: 'doctor' }, 'public');
  const signal = new AbortController().signal;
  const agent = { id: 's', session: { id: 'fixture', header: { cwd: path } } };
  const messages = (text: string) => [{ content: [{ type: 'text', text }] }];
  assert.ok(preStep && turnTools);
  const names = (scope?: object) => turnTools!.getAll(scope).map(tool => (tool as { name: string }).name).sort();
  const conditional = ['medical_research_report', 'medical_research_write', 'medical_workbench_publish'];
  assert.ok(conditional.every(name => !direct.includes(name)));
  assert.deepEqual(names(), conditional);
  // A conversation without a turn decision keeps the unconditional defaults.
  assert.deepEqual(names(agent), ['medical_research_report', 'medical_workbench_publish']);
  await preStep({ agent, signal, messages: messages('请系统调研 GLP-1 与 HFpEF。'), turn: 1, step: 1 }, async () => undefined);
  assert.equal(turnTools.get('medical_workbench_publish', agent), undefined);
  assert.equal(turnTools.get('medical_research_report', agent), undefined);
  // The step that made the decision may still declare the tools, so execution refuses them.
  const publish = turnTools.get('medical_workbench_publish') as { execute(args: unknown, exec: unknown): Promise<unknown> };
  await assert.rejects(() => publish.execute({ baseVersion: 0, draft: {} }, { agent, signal }), /无需调用 medical_workbench_publish/);
  assert.deepEqual(names({ id: 'other' }), ['medical_research_report', 'medical_workbench_publish']);
  const followUpSignal = new AbortController().signal;
  await preStep({ agent, signal: followUpSignal, messages: messages('请按原证据手动修订第二节。'), turn: 2, step: 1 }, async () => undefined);
  assert.ok(turnTools.get('medical_workbench_publish', agent));
});
