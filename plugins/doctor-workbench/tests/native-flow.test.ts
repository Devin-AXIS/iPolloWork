import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../src/host.ts';
import type { NativeContext, BriefDraft } from '../src/types.ts';

test('keeps execution active after a saved result, allows correction and honors explicit cancellation', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-native-')); t.after(() => rm(path, { recursive: true, force: true }));
  const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>(); const cleanups: (() => void)[] = [];
  let handler: (req: any, res: any) => Promise<void>; let running = true;
  const workspace = { id: 'w', title: '原生服务夹具', path };
  const ctx = {
    effect(fn: () => any) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose); },
    get() { return { boardAgents: async () => [{ id: 'doctor', name: '医生夹具', preset: 'native-doctor' }] }; },
    skills: { register() {} }, tools: { register(tool: any) { tools.set(tool.name, tool); }, include(registry: any) { for (const tool of registry.getAll()) tools.set(tool.name, tool); } },
    webServer: { register(route: any) { handler = route.handler; return () => {}; } },
    connection: { admit() { return { peer: { principal: { kind: 'owner' } } }; } },
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list() { return [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }]; }, get(id: string) { return id === 'w' ? workspace : undefined; } },
    sessionController: { async create() { return { sessionId: 'native-session' }; }, async prompt() {}, async state() { return { running, queue: [], pendingInput: [] }; }, async cancel() { running = false; } },
  } as unknown as NativeContext;
  await apply(ctx); t.after(() => cleanups.reverse().forEach(fn => fn()));
  async function call(route: string, payload?: unknown) {
    const req = Object.assign(Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]), { method: payload === undefined ? 'GET' : 'POST', url: '/doctor-workbench' + route + '?workspaceId=w', headers: { host: 'localhost', origin: 'http://localhost' } });
    let status = 0; let body = '';
    await handler!(req, { writeHead(code: number) { status = code; }, end(value: string) { body = value; } });
    return { status, value: JSON.parse(body) };
  }
  const created = await call('/jobs', { flow: 'conversation', kind: 'patient', notes: '说明公开资料', scope: 'synthetic', confirmed: true, text: '公开验证夹具原文。' });
  assert.equal(created.status, 201);
  const id = created.value.id;
  assert.equal((await call(`/jobs/${id}/start`, { agentId: 'doctor' })).value.phase, 'running');
  const draft: BriefDraft = { kind: 'patient', title: '公开资料说明', summary: '仅用于验证原生服务的状态衔接。', sections: [{ title: '说明', content: '公开验证夹具原文。', refs: [{ sourceId: 'S1', quote: '公开验证夹具原文。' }] }], papers: [], checks: [], faqs: [{ question: '资料是什么？', answer: '这是公开验证夹具。', refs: [] }], missing: [], reviewNotes: ['待专业复核'] };
  const exec = { agent: { id: 'native-session', session: { id: 'fixture', header: { cwd: path } } }, signal: new AbortController().signal };
  const publish = tools.get('medical_workbench_publish')!;
  await publish.execute({ jobId: id, baseVersion: 0, draft }, exec);
  assert.equal((await call(`/jobs/${id}`)).value.phase, 'running');
  assert.equal((await call(`/jobs/${id}/save`, { baseVersion: 1, draft })).status, 400);
  await publish.execute({ jobId: id, baseVersion: 1, draft: { ...draft, title: '原生助手同轮修正' } }, exec);
  running = false;
  const finished = await call(`/jobs/${id}`);
  assert.equal(finished.value.phase, 'draft'); assert.equal(finished.value.briefRevisions.length, 2);
  const stopped = await call(`/jobs/${id}/cancel`, {}); assert.equal(stopped.value.cancelled, true);
  await assert.rejects(() => publish.execute({ jobId: id, baseVersion: 2, draft }, exec), /已停止/);
  running = true;
  assert.equal((await call(`/jobs/${id}/revise`, { agentId: 'doctor', instruction: '继续修改' })).value.cancelled, false);
});

test('supports a greeting and contextual follow-up without publishing an artifact; exposes only model metadata', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-chat-native-')); t.after(() => rm(path, { recursive: true, force: true }));
  const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>(); const cleanups: (() => void)[] = [];
  let handler: (req: any, res: any) => Promise<void>; let running = false; let cursor = 10; let records: unknown[] = []; const prompts: string[] = [];
  const workspace = { id: 'w', title: '对话夹具', path };
  const offline = { id: 'offline', title: '已移动的工作区', path: join(path, 'missing') };
  const choice = { provider: 'ipollo-official-deepseek', model: 'deepseek-v4-pro' };
  const hostDefault = { provider: 'other', model: 'host-default' };
  const createdSessions: { workspaceId: string; agentPreset: string }[] = [];
  let suiteAvailable = true;
  const runtime = { boardAgents: async () => [{ id: 'doctor', name: '医生助手', preset: 'doctor-preset' }], store: { snapshot: () => ({ agents: [{ id: 'doctor', model: choice, prompt: 'private-do-not-expose' }], accounts: [{ credential: 'private-do-not-expose' }] }) } };
  const ctx = {
    effect(fn: () => any) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose); },
    get(name: string) {
      if (name === 'ipolloAgents') return suiteAvailable ? runtime : undefined;
      if (name === 'agentDefaultModel') return { currentSelection: () => hostDefault };
    },
    on() {}, systemPrompt: { context() {} },
    skills: { register() {} }, tools: { register(tool: any) { tools.set(tool.name, tool); }, include(registry: any) { for (const tool of registry.getAll()) tools.set(tool.name, tool); } },
    webServer: { register(route: any) { handler = route.handler; return () => {}; } },
    connection: { admit() { return { peer: { principal: { kind: 'owner' } } }; } },
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list() { return [workspace, offline].map(w => ({ ...w, sessionIds: w.id === 'w' ? ['fixture'] : [], defaultEnvironmentId: w.path })); }, get(id: string) { return [workspace, offline].find(row => row.id === id); } },
    sessionController: {
      async create(input: { workspaceId: string; agentPreset: string }) {
        createdSessions.push(input);
        return { sessionId: input.agentPreset === 'standard' ? 'builtin-chat' : 'native-chat' };
      },
      async prompt(input: any) { prompts.push(input.content[0].text); running = true; },
      async state() { return { running, cursor, queue: [], pendingInput: [] }; }, async events() { return { cursor, records }; }, async cancel() { running = false; },
    },
  } as unknown as NativeContext;
  await apply(ctx); t.after(() => cleanups.reverse().forEach(fn => fn()));
  async function call(route: string, payload?: unknown, workspaceId = 'w') {
    const req = Object.assign(Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]), { method: payload === undefined ? 'GET' : 'POST', url: '/doctor-workbench' + route + (route === '/bootstrap' ? '' : '?workspaceId=' + workspaceId), headers: { host: 'localhost', origin: 'http://localhost' } });
    let status = 0; let body = '';
    await handler!(req, { writeHead(code: number) { status = code; }, end(value: string) { body = value; } });
    return { status, value: JSON.parse(body) };
  }
  const boot = await call('/bootstrap');
  assert.deepEqual(boot.value.agents.find((entry: { id: string }) => entry.id === 'doctor').model, choice);
  assert.doesNotMatch(JSON.stringify(boot.value), /private-do-not-expose/);
  assert.deepEqual(await call('/projects', undefined, 'offline'), {
    status: 400,
    value: { error: '找不到当前工作区的文件夹，请恢复原目录，或在左侧添加可用工作区后重新选择' },
  });
  await mkdir(offline.path);
  assert.deepEqual(await call('/projects', undefined, 'offline'), { status: 200, value: { projects: [] } });
  const created = await call('/jobs', { flow: 'conversation', kind: 'chat', notes: '你好，介绍一下你', scope: 'public', confirmed: true });
  assert.equal(created.status, 201); const id = created.value.id;
  assert.equal((await call(`/jobs/${id}/start`, { agentId: 'doctor' })).value.phase, 'running');
  assert.match(prompts[0]!, /普通问答/); assert.match(prompts[0]!, /DeepSeek V4 Pro/); assert.doesNotMatch(prompts[0]!, /完成后必须调用/);
  const row = (seq: number, text: string) => ({ type: 'event', event: { seq, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model', ...choice } } } } });
  records = [row(9, '上轮回复')];
  assert.equal((await call(`/jobs/${id}`)).value.turns[0].reply, undefined);
  records.push(row(15, '你好，我可以协助文献、教学和患者沟通。')); cursor = 16; running = false;
  const first = (await call(`/jobs/${id}`)).value;
  assert.equal(first.phase, 'draft'); assert.match(first.turns[0].reply, /你好/); assert.equal(first.briefRevisions.length + first.revisions.length, 0);
  assert.equal((await call(`/jobs/${id}/revise`, { agentId: 'doctor', instruction: '你现在用什么模型？' })).status, 200);
  const waiting = (await call(`/jobs/${id}`)).value; assert.equal(waiting.turns[1].reply, undefined); assert.equal(waiting.turns[1].afterSeq, 16);
  records.push(row(22, '当前使用 DeepSeek V4 Pro。')); cursor = 23; running = false;
  const second = (await call(`/jobs/${id}`)).value;
  assert.equal(second.phase, 'draft'); assert.equal(second.turns.length, 2); assert.match(second.turns[1].reply, /DeepSeek V4 Pro/);
  assert.equal((await call(`/jobs/${id}`, undefined, 'other')).status, 400);
  await assert.rejects(() => tools.get('medical_case_publish')!.execute({ jobId: id, baseVersion: 0, draft: {} }, { agent: { id: 'native-chat', session: { id: 'fixture', header: { cwd: path } } }, signal: new AbortController().signal }), /自由对话/);

  suiteAvailable = false;
  const builtin = { id: 'doctor-workbench-default', name: '内置医生助手', preset: 'standard', model: hostDefault };
  assert.deepEqual((await call('/bootstrap')).value.agents, [builtin]);
  const input = { kind: 'patient', agentId: builtin.id, scope: 'synthetic', confirmed: true };
  assert.equal((await call('/native', { ...input, confirmed: false })).status, 400);
  assert.equal((await call('/native', { ...input, scope: 'identifiable' })).status, 400);
  assert.equal(createdSessions.length, 1);
  const native = await call('/native', input);
  assert.equal(native.status, 201);
  assert.deepEqual(createdSessions.at(-1), { workspaceId: 'w', agentPreset: 'standard' });
  assert.equal(native.value.agentId, builtin.id);
  assert.equal(native.value.sessionId, 'builtin-chat');
  assert.equal(native.value.materialScope, 'synthetic');
  assert.deepEqual(native.value.model, hostDefault);
});
