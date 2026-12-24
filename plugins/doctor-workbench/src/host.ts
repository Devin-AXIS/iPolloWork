import { workspacePaths } from '../../_shared/workspace-path.ts'
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import manifest from '../package.json' with { type: 'json' };
// The original three lookup tools and their stable names remain available.
// @ts-expect-error Existing dependency-free JavaScript module is preserved verbatim.
import { apply as registerLookups } from '../legacy/index.js';
import { WorkbenchStore, taskKind } from './store.ts';
import { extractMaterial, digest, cleanText } from './materials.ts';
import { buildPrompt } from './draft.ts';
import { casePublishFailureMessage, casePublishJsonGuidance, latestCasePublishJsonFailure } from './case-publish-error.ts';
import { registerConversationTools } from './conversation-tools.ts';
import { revisionCount, isBriefKind, builtinDoctorId } from './types.ts';
import { latestChatReply, modelSelection } from './chat.ts';
import type { DoctorAgent, Job, NativeContext, ToolExecution } from './types.ts';
import { NativeWorkspaces, nativeKind } from './native-workspace.ts';
import { ncbiSettings } from './ncbi-settings.ts';
import { publicQuery } from './official-search.ts';
import { reportSkills } from './report-skills.ts';
import { ResearchProjectStore, projectIdPattern, readProjectStage } from './research-project-store.ts';
import { word } from './exports.ts';

export const name = 'doctor-workbench';
export const inject = ['llm', 'tools', 'skills', 'web', 'webServer', 'connection', 'connection:authentication', 'workspaceRegistry', 'sessionController', 'systemPrompt'];
const PREFIX = '/doctor-workbench';
const projectAction = new RegExp('^/projects/(' + projectIdPattern + ')/(plan|entries|evidence|drafts|export)$');
const string = (value: unknown, label: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw Error(`${label}不能为空且不能超过${max}字`);
  return value.trim();
};
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req) { size += chunk.length; if (size > 28 * 1024 * 1024) throw Error('资料总量过大，请分批处理'); chunks.push(Buffer.from(chunk)); }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString());
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('请求格式不正确');
  return value as Record<string, unknown>;
}
const reply = (res: ServerResponse, status: number, value: unknown): void => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };
export function ownerAdmission(ctx: NativeContext, req: IncomingMessage): number {
  const admission = ctx.connection.admit(req);
  return 'rejection' in admission ? admission.rejection : admission.peer.principal?.kind === 'owner' ? 200 : 403;
}

/** Native service-only boundary; credentials stay in the Host. */
export async function apply(ctx: NativeContext): Promise<void> {
  const store = new WorkbenchStore(id => workspacePaths(ctx.workspaceRegistry).find(w => w.id === id));
  const projects = new ResearchProjectStore(store);
  const lifetime = new AbortController();
  let disposed = false;
  ctx.effect(() => () => { disposed = true; lifetime.abort(); }, 'medical workbench requests');
  const native = new NativeWorkspaces(ctx, store, lifetime.signal);
  native.register();
  registerLookups(ctx, { resolveSettings: () => ncbiSettings(ctx), validateQuery: publicQuery, beforeResearchLookup: async (exec: ToolExecution) => {
    const agent = exec.agent;
    if (agent?.session.header.cwd && (await native.session(agent.id, agent.session.header.cwd))?.job.kind === 'literature') {
      throw Error('当前文献任务请使用 medical_research_search；该工具统一入库并限制重复检索。有现成依据时可直接保存报告。');
    }
  } });
  for (const skillName of ['medical-literature-review', 'medical-teaching-report', 'medical-patient-education', 'medical-workbench-workflow', 'medical-case-teaching', 'medical-clinical-evidence', 'medical-medication-review', ...reportSkills]) {
    const directory = new URL(`../skills/${skillName}/`, import.meta.url);
    const content = await readFile(new URL('SKILL.md', directory), 'utf8');
    const description = content.match(/^description:\s*(.+)$/m)?.[1] ?? skillName;
    ctx.skills.register({ name: skillName, description, content, source: 'runtime', resourceBase: { kind: 'directory', path: fileURLToPath(directory) } });
  }
  const agents = async (): Promise<DoctorAgent[]> => {
    const service = ctx.get('ipolloAgents') as { boardAgents?: () => Promise<DoctorAgent[]>; store?: { snapshot(): { agents: { id: string; model?: unknown }[] } } } | undefined;
    const defaults = ctx.get('agentDefaultModel') as { currentSelection?: () => unknown } | undefined;
    const defaultModel = modelSelection(defaults?.currentSelection?.());
    const builtin: DoctorAgent = { id: builtinDoctorId, name: '内置医生助手', preset: 'standard', model: defaultModel };
    const definitions = service?.store?.snapshot().agents ?? [];
    const choices = service?.boardAgents ? await service.boardAgents() : [];
    return [builtin, ...choices.map(({ id, name, preset }) => ({
      id, name, preset, model: modelSelection(definitions.find(row => row.id === id)?.model) ?? defaultModel,
    }))];
  };
  const findAgent = async (id: string): Promise<DoctorAgent> => {
    const agent = (await agents()).find(a => a.id === id);
    if (!agent) throw Error('所选医生助手不可用，请重新选择助手');
    return agent;
  };
  async function start(workspaceId: string, id: string, agentId: string, revision?: string): Promise<Job> {
    const agent = await findAgent(agentId);
    await refresh(workspaceId, id);
    let reserved = await store.update(workspaceId, id, job => {
      if (['starting', 'running', 'input-required'].includes(job.phase)) throw Error('任务仍在执行，请先打开原生对话处理或取消');
      if (job.sessionId && job.agentId !== agentId) throw Error('已有任务不能切换医生助手，请创建新任务');
      job.phase = 'starting'; job.message = undefined; job.agentId = agentId; job.cancelled = false; job.model ??= agent.model;
      if (job.kind === 'case') job.submittedAt = new Date().toISOString();
      if (job.flow === 'conversation') {
        if (revision) (job.turns ??= []).push({ id: randomUUID(), text: revision, createdAt: new Date().toISOString() });
        job.pendingTurnId = job.turns?.at(-1)?.id;
      }
    });
    try {
      if (!reserved.sessionId) {
        const session = await ctx.sessionController.create({ workspaceId, agentPreset: agent.preset });
        reserved = await store.update(workspaceId, id, job => { job.sessionId = session.sessionId; });
      }
      if (disposed) throw Error('插件已停用');
      if (reserved.kind === 'chat') {
        const state = await ctx.sessionController.state({ sessionId: reserved.sessionId! }, lifetime.signal) as { cursor?: number };
        reserved = await store.update(workspaceId, id, job => { const turn = job.turns?.find(t => t.id === job.pendingTurnId); if (turn) turn.afterSeq = Number.isSafeInteger(state.cursor) ? state.cursor : -1; });
      }
      const instruction = revision ?? (reserved.flow === 'conversation' && (reserved.turns?.length ?? 0) > 1 ? reserved.turns?.at(-1)?.text : undefined);
      await ctx.sessionController.prompt({ sessionId: reserved.sessionId!, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: buildPrompt(reserved, revisionCount(reserved), instruction) }] }, lifetime.signal);
      return store.update(workspaceId, id, job => { if (job.phase === 'starting') job.phase = 'running'; if (job.kind !== 'case') job.submittedAt = new Date().toISOString(); });
    } catch {
      return store.update(workspaceId, id, job => { job.phase = 'failed'; job.message = '未能启动或提交任务，请检查医生助手、模型和原生对话后重试'; });
    }
  }
  async function refresh(workspaceId: string, id: string): Promise<Job> {
    const job = await store.get(workspaceId, id);
    if (!job.sessionId || job.cancelled || job.phase === 'starting' || !['running', 'input-required', 'draft'].includes(job.phase)) return job;
    try {
      const value = await ctx.sessionController.state({ sessionId: job.sessionId }, lifetime.signal) as { running?: boolean; queue?: unknown[]; pendingInput?: unknown[] };
      const turn = job.turns?.find(t => t.id === job.pendingTurnId);
      const nativeReply = !job.native && job.kind === 'chat' && turn ? latestChatReply(await ctx.sessionController.events({ address: { kind: 'session', sessionId: job.sessionId }, maxMessages: 12 }, lifetime.signal), turn.afterSeq ?? -1) : undefined;
      const caseJsonFailure = job.kind === 'case' && job.submittedAt && !value.running && !value.queue?.length && !value.pendingInput?.length &&
        latestCasePublishJsonFailure(await ctx.sessionController.events({ address: { kind: 'session', sessionId: job.sessionId }, maxMessages: 12 }, lifetime.signal), job.submittedAt);
      return await store.update(workspaceId, id, current => {
        if (current.cancelled || current.phase === 'starting' || current.pendingTurnId !== job.pendingTurnId || (job.kind === 'case' && current.submittedAt !== job.submittedAt) || !['running', 'input-required', 'draft'].includes(current.phase)) return;
        const currentTurn = current.turns?.find(t => t.id === current.pendingTurnId);
        if (nativeReply && currentTurn && (nativeReply.replySeq ?? -1) > (currentTurn.replySeq ?? -1)) { Object.assign(currentTurn, nativeReply); if (nativeReply.model) current.model = nativeReply.model; }
        if (value.pendingInput?.length) { current.phase = 'input-required'; current.message = '原生助手需要确认，请打开原生对话处理'; }
        else if (value.running || value.queue?.length) { current.phase = 'running'; current.message = undefined; }
        else if (caseJsonFailure) { current.phase = 'failed'; current.message = casePublishFailureMessage; }
        else if (current.native) { current.phase = revisionCount(current) ? 'draft' : 'ready'; current.message = undefined; }
        else {
          const published = current.kind === 'chat' ? Boolean(currentTurn?.reply && (currentTurn.replySeq ?? -1) > (currentTurn.afterSeq ?? -1)) : current.flow === 'conversation' ? [...current.revisions, ...(current.briefRevisions ?? [])].some(r => r.turnId === current.pendingTurnId) : revisionCount(current) > 0;
          if (published) { current.phase = 'draft'; current.message = undefined; }
          else if (Date.now() - Date.parse(current.submittedAt ?? current.createdAt) > 7000) { current.phase = 'failed'; current.message = current.kind === 'chat' ? '原生对话尚未返回回复，请打开原生对话查看原因并重试' : '原生对话已停止，但尚未提交结构化成果，请打开对话查看并继续'; }
        }
      });
    } catch { return { ...job, message: '暂时无法读取原生状态，可打开对话核对或稍后刷新' }; }
  }
  registerConversationTools(ctx, store, lifetime.signal, (id, cwd) => native.session(id, cwd),
    agent => native.turnToolOffers(agent));
  ctx.tools.register({
    name: 'medical_case_publish',
    description: '保存结构化教学初稿。只接受任务绑定的会话，校验引文和版本。原生病例教学传reviewOnly:true可只保存核对稿，其他情况生成Word、PPT和Markdown。' + casePublishJsonGuidance,
    parameters: {
      type: 'object', properties: {
        jobId: { type: 'string' }, baseVersion: { type: 'integer', minimum: 0 }, reviewOnly: { type: 'boolean' },
        draft: { type: 'object', properties: {
          title: { type: 'string' }, summary: { type: 'string' },
          timeline: { type: 'array', items: { type: 'object', properties: { date: { type: 'string' }, event: { type: 'string' }, refs: { type: 'array', items: { type: 'object', properties: { sourceId: { type: 'string' }, quote: { type: 'string' } }, required: ['sourceId', 'quote'], additionalProperties: false } } }, required: ['date', 'event', 'refs'], additionalProperties: false } },
          conflicts: { type: 'array', items: { type: 'object', properties: { description: { type: 'string' }, refs: { type: 'array', items: { type: 'object', properties: { sourceId: { type: 'string' }, quote: { type: 'string' } }, required: ['sourceId', 'quote'], additionalProperties: false } } }, required: ['description', 'refs'], additionalProperties: false } },
          missing: { type: 'array', items: { type: 'string' } },
          slides: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' }, sourceIds: { type: 'array', items: { type: 'string' } } }, required: ['title', 'bullets', 'notes', 'sourceIds'], additionalProperties: false } },
          reviewNotes: { type: 'array', items: { type: 'string' } },
          discussion: { type: 'array', items: { type: 'string' } },
          theme: { type: 'string', enum: ['ward-round', 'academic'] },
        }, required: ['title', 'summary', 'timeline', 'conflicts', 'missing', 'slides', 'reviewNotes'], additionalProperties: false },
      }, required: ['jobId', 'baseVersion', 'draft'], additionalProperties: false,
    },
    output: { schema: { type: 'object', properties: { saved: { type: 'boolean' }, version: { type: 'integer' }, status: { type: 'string' }, medicalFactsValidated: { type: 'boolean' }, files: { type: 'array', items: { type: 'string' } } }, required: ['saved', 'version', 'status', 'medicalFactsValidated', 'files'], additionalProperties: false }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args: { jobId: string; baseVersion: number; draft: unknown; reviewOnly?: boolean }, exec: ToolExecution) {
      exec.signal.throwIfAborted();
      const workspace = workspacePaths(ctx.workspaceRegistry).find(w => w.path === exec.agent?.session.header.cwd && w.sessionIds.some(id => id === exec.agent?.session.id));
      if (!workspace || !exec.agent) throw Error('请在任务所属的原生工作区中提交成果');
      if (!Number.isSafeInteger(args.baseVersion) || args.baseVersion < 0) throw Error('版本不正确');
      const job = await store.publish(workspace.id, args.jobId, args.draft, args.baseVersion, 'assistant', exec.agent.id, args.reviewOnly === true);
      if (args.reviewOnly) return { saved: true, version: job.revisions.length, status: '核对稿已保存，尚未导出文件', medicalFactsValidated: false, files: [] };
      const revision = job.revisions.at(-1)!;
      const formats = revision.design ? ['md', 'docx', 'pptx', 'html'] : ['md', 'docx', 'pptx'];
      return { saved: true, version: revision.version, status: '待医务人员审核', medicalFactsValidated: false, files: formats.map(format => `.ipollo-medical/jobs/${job.id}/v${revision.version}.${format}`) };
    },
  });
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler: async (req, res) => {
    const admitted = ownerAdmission(ctx, req);
    if (admitted !== 200) { reply(res, admitted, { error: '当前连接无权访问医生工作台' }); return; }
    // Same-origin mutation in addition to native owner authentication.
    try {
      if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) { reply(res, 403, { error: '请求来源不匹配' }); return; }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname.slice(PREFIX.length);
      if (path === '/bootstrap' && req.method === 'GET') {
        reply(res, 200, { workspaces: workspacePaths(ctx.workspaceRegistry).map(({ id, title, path }) => ({ id, title: title === 'default-workspace' ? '默认工作区' : title.trim() || basename(path) || '工作区' })), agents: await agents(), materialPolicy: '公开或虚构资料', version: manifest.version }); return;
      }
      if (path === '/native-session' && req.method === 'GET') {
        const binding = await native.session(string(url.searchParams.get('sessionId'), '会话', 200));
        if (!binding) { reply(res, 200, { job: null, jobs: [] }); return; }
        const job = await refresh(binding.job.workspaceId, binding.job.id);
        reply(res, 200, { job, jobs: binding.jobs.map(j => j.id === job.id ? job : j) }); return;
      }
      if (path === '/native-module' && req.method === 'POST') {
        const input = await body(req);
        reply(res, 200, await native.select(string(input.sessionId, '会话', 200), nativeKind(input.kind), { expectedJobId: string(input.jobId, '当前任务', 200) })); return;
      }
      const workspaceId = string(url.searchParams.get('workspaceId'), '工作区', 200);
      if (!ctx.workspaceRegistry.get(workspaceId)) throw Error('工作区不存在或已移除');
      if (path === '/projects') {
        if (req.method === 'GET') reply(res, 200, { projects: await projects.list(workspaceId) });
        else if (req.method === 'POST') reply(res, 201, await projects.create(workspaceId, await body(req)));
        else reply(res, 405, { error: '不支持此操作' });
        return;
      }
      if (path === '/projects/evidence' && req.method === 'GET') {
        reply(res, 200, { evidence: await projects.evidenceOptions(workspaceId) }); return;
      }
      const project = projectAction.exec(path);
      if (project) {
        const id = project[1]!;
        const action = project[2]!;
        if (action === 'export' && req.method === 'GET') {
          const saved = await projects.get(workspaceId, id);
          const stage = readProjectStage(url.searchParams.get('stage'));
          const version = Number(url.searchParams.get('version'));
          const format = url.searchParams.get('format');
          if (format !== 'docx' && format !== 'md') throw Error('不支持的阶段稿格式');
          const draft = saved.drafts.find(item => item.stage === stage && item.version === version);
          if (!draft) throw Error('该阶段稿版本尚未保存');
          const markdown = draft.text + '\n\n' + draft.appendix;
          res.writeHead(200, {
            'Content-Type': format === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/markdown; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Disposition': `attachment; filename="research-${stage}-v${version}.${format}"`,
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(format === 'docx' ? word(markdown, false, undefined, true, true, new Date(2000, 0, 1)) : markdown); return;
        }
        if (action !== 'export' && req.method === 'POST') {
          const input = await body(req);
          const result = action === 'plan' ? await projects.updatePlan(workspaceId, id, input)
            : action === 'entries' ? await projects.addEntry(workspaceId, id, input)
            : action === 'evidence' ? await projects.linkEvidence(workspaceId, id, input)
            : await projects.addDraft(workspaceId, id, input);
          reply(res, 200, result); return;
        }
        reply(res, 405, { error: '不支持此操作' }); return;
      }
      if (path === '/native' && req.method === 'POST') {
        const input = await body(req);
        if (input.confirmed !== true || !['public', 'synthetic'].includes(String(input.scope))) throw Error('请确认仅使用公开或虚构资料；敏感资料需先完成院内部署与授权');
        const job = await native.prepare(workspaceId, nativeKind(input.kind), await findAgent(string(input.agentId, '医生助手', 200)), input.scope as 'public' | 'synthetic');
        reply(res, 201, job); return;
      }
      if (path === '/jobs' && req.method === 'GET') { reply(res, 200, { jobs: await store.list(workspaceId) }); return; }
      if (path === '/jobs' && req.method === 'POST') {
        const input = await body(req);
        const kind = taskKind(input.kind);
        const conversation = input.flow === 'conversation';
        if (['chat', 'clinical', 'medication'].includes(kind) && !conversation) throw Error('该模块使用医学对话流程');
        if (input.scope !== 'synthetic' && input.scope !== 'public') throw Error('首版仅接收获准的公开或虚构资料，真实敏感资料需完成院内部署配置');
        if (input.confirmed !== true) throw Error('请先确认资料范围与所选模型');
        const files = Array.isArray(input.files) ? input.files : [];
        if (files.length > 10) throw Error('每个任务最多导入10份资料');
        const sources = [];
        for (const entry of files) {
          if (!entry || typeof entry !== 'object') throw Error('文件格式不正确');
          const f = entry as Record<string, unknown>;
          sources.push(await extractMaterial({ name: string(f.name, '文件名', 200), base64: string(f.base64, '文件内容', 12 * 1024 * 1024) }, `S${sources.length + 1}`));
        }
        if (typeof input.text === 'string' && input.text.trim()) {
          const text = cleanText(input.text);
          if (text.length > 160000) throw Error('粘贴资料过长，请拆分任务');
          sources.push({ id: `S${sources.length + 1}`, name: '粘贴资料', text, sha256: digest(text) });
        }
        if ((!conversation && !sources.length) || sources.reduce((n, s) => n + s.text.length, 0) > 240000) throw Error('请提供可读资料，并将总文字控制在24万字以内');
        const notes = conversation ? string(input.notes, '医学问题', 6000) : typeof input.notes === 'string' ? input.notes.slice(0, 6000) : '';
        const duration = typeof input.duration === 'number' && [5, 10, 15, 20].includes(input.duration) ? input.duration : 5;
        const job = await store.create({ workspaceId, kind, flow: conversation ? 'conversation' : kind === 'case' ? 'case' : undefined, title: conversation ? (typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 180) : notes.slice(0, 56)) : string(input.title, '任务标题', 180), audience: conversation ? (kind === 'patient' ? '普通成年读者' : '医务工作者') : string(input.audience, '受众', 120), duration, notes, sources });
        reply(res, 201, job); return;
      }
      const match = path.match(/^\/jobs\/([\da-f-]{36})(?:\/(start|revise|save|gap-save|export|cancel))?$/i);
      if (!match) { reply(res, 404, { error: '页面不存在' }); return; }
      const id = match[1]!; const action = match[2];
      if (!action && req.method === 'GET') { reply(res, 200, await refresh(workspaceId, id)); return; }
      if (action === 'export' && req.method === 'GET') {
        const job = await store.get(workspaceId, id);
        const version = Number(url.searchParams.get('version') ?? revisionCount(job));
        const format = url.searchParams.get('format') ?? 'docx';
        const bytes = await store.artifact(workspaceId, id, version, format);
        res.writeHead(200, { 'Content-Type': format === 'html' ? 'text/html; charset=utf-8' : format === 'json' ? 'application/json; charset=utf-8' : format === 'md' ? 'text/markdown; charset=utf-8' : format === 'csv' ? 'text/csv; charset=utf-8' : format.endsWith('docx') ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="medical-${job.kind}-v${version}.${format}"`, 'X-Content-Type-Options': 'nosniff' }); res.end(bytes); return;
      }
      if (req.method !== 'POST') { reply(res, 405, { error: '不支持此操作' }); return; }
      const input = await body(req);
      if (action === 'start' || action === 'revise') {
        reply(res, 200, await start(workspaceId, id, string(input.agentId, '医生助手', 200), action === 'revise' ? string(input.instruction, '修改要求', 5000) : undefined)); return;
      }
      if (action === 'save') {
        if (!Number.isSafeInteger(input.baseVersion)) throw Error('请提供当前版本');
        const job = await refresh(workspaceId, id);
        if (['starting', 'running', 'input-required'].includes(job.phase)) throw Error('请等待当前任务结束后保存修改');
        reply(res, 200, job.flow === 'conversation' && isBriefKind(job.kind) ? await store.publishBrief(workspaceId, id, input.draft, input.baseVersion as number, 'doctor') : await store.publish(workspaceId, id, input.draft, input.baseVersion as number, 'doctor')); return;
      }
      if (action === 'gap-save') {
        if (!Number.isSafeInteger(input.baseVersion)) throw Error('请提供预览所用的报告版本');
        const sessionId = string(input.sessionId, '会话', 200);
        const binding = await native.session(sessionId);
        if (binding?.job.id !== id || binding.job.workspaceId !== workspaceId) throw Error('请回到本任务的原生会话后另存');
        await refresh(workspaceId, id);
        reply(res, 200, await store.confirmResearchGap(workspaceId, id, sessionId, input.baseVersion as number,
          string(input.previewId, '补证预览', 100))); return;
      }
      if (action === 'cancel') {
        const job = await store.update(workspaceId, id, current => { current.cancelled = true; current.phase = revisionCount(current) || current.turns?.some(turn => turn.reply) ? 'draft' : 'failed'; current.message = '已请求停止，保留已有资料和内容'; });
        if (job.sessionId) await ctx.sessionController.cancel({ sessionId: job.sessionId });
        reply(res, 200, await store.get(workspaceId, id)); return;
      }
      reply(res, 404, { error: '操作不存在' });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const safe = /^(?:ENOENT|EACCES|EEXIST|Unexpected|SyntaxError|TypeError|Invalid|Password)/.test(message) || message.includes('\n') || message.length > 220 ? '操作未完成，请检查资料格式、任务状态和工作区后重试' : message || '操作未完成，请重试';
      reply(res, 400, { error: safe });
    }
  } }), 'authenticated doctor workbench');
}
