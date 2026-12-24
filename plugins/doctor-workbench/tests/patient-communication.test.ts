import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateBrief, conversationPrompt } from '../src/briefs.ts';
import { renderBriefArtifacts } from '../src/brief-exports.ts';
import { patientArticle, patientCommunication, patientFaqRequested } from '../src/output-limits.ts';
import { NativeWorkspaces } from '../src/native-workspace.ts';
import { WorkbenchStore } from '../src/store.ts';
import type { BriefDraft, Job, NativeContext } from '../src/types.ts';

const request = '一位76岁房颤患者合并高血压，医生建议抗凝，但患者担心出血，只愿意吃阿司匹林。请写一段共同决策沟通话术，用易懂语言解释卒中风险、抗凝获益与出血风险，帮助患者提出问题并参与选择。';
const source = { id: 'S1', name: '流程测试资料（不是临床依据）', text: 'Public workflow fixture for communication and evidence binding.', sha256: 'fixture', acquired: 'fulltext' as const };
const job = (notes = request): Job => ({ id: 'j', workspaceId: 'w', kind: 'patient', flow: 'conversation', notes, title: '沟通稿', audience: '成年读者', duration: 5, phase: 'running', sources: [source], revisions: [], briefRevisions: [], createdAt: '', updatedAt: '' });
const draft = (): BriefDraft => ({ kind: 'patient', title: '共同决策沟通初稿', summary: '仅验证成果体裁与来源绑定，不是临床话术。', sections: [{ title: '沟通主话术', content: '您好，我们可以先谈谈您的担忧。', refs: [{ sourceId: 'S1', quote: 'Public workflow fixture' }] }], papers: [], checks: [], faqs: [], missing: ['本测试未提供临床依据'], reviewNotes: ['测试内容不能用于临床'] });

test('saves the actual one-paragraph communication request without adding FAQs, including patient question lists', () => {
  const value = draft();
  assert.equal(patientCommunication(job()), true);
  const saved = validateBrief(value, job());
  assert.equal(saved.faqs.length, 0);
  value.sections.push({ title: '患者可以问', content: '这项选择还有哪些信息需要确认？\n我可以请家人一同了解吗？\n下一步由谁协助我？', refs: [] });
  assert.equal(validateBrief(value, job(request + '另列3个患者可以问的问题。')).faqs.length, 0);
  const md = new TextDecoder().decode(renderBriefArtifacts(saved, job(), 1).md);
  assert.doesNotMatch(md, /## 常见问题/);
});

test('keeps explicitly requested FAQs and latest format conversions distinct from a spoken script', () => {
  const withQa = job(request + '另外附3个问答。');
  assert.throws(() => validateBrief(draft(), withQa), /明确要求患者问答/);
  const value = draft(); value.faqs = [{ question: '需要确认什么？', answer: '具体情况交由医护评估。', refs: [] }];
  assert.throws(() => validateBrief(value, withQa), /3个问答/);
  const converted = { ...job('给3个患者问答'), turns: [{ id: 'latest', text: request + '不要FAQ。', createdAt: '' }] };
  assert.equal(patientFaqRequested(converted), false);
  assert.equal(validateBrief(draft(), converted).faqs.length, 0);
  const article = { ...job(), turns: [{ id: 'latest', text: '把上面的共同决策话术改成一篇公众号文章，不用问答。', createdAt: '' }] };
  assert.equal(patientCommunication(article), false);
  assert.equal(patientArticle(article), true);
  const script = { ...article, turns: [{ id: 'latest', text: '把上面的公众号文章改成一段沟通话术。', createdAt: '' }] };
  assert.equal(patientCommunication(script), true);
  assert.equal(patientArticle(script), false);
  const basedOnQa = job('根据《成人糖尿病食养指南问答》和官方问答，给患者写一篇公众号文章，不要漏掉水果份量。');
  assert.equal(patientFaqRequested(basedOnQa), false, 'a source document called FAQ does not request a FAQ deliverable');
  assert.equal(validateBrief(draft(), basedOnQa).faqs.length, 0);
  assert.equal(patientFaqRequested(job('请写3个关于就诊准备的通俗问答。')), true);
  const mixed = job(request + '另列3个患者想问的问题，附一组FAQ。');
  assert.equal(validateBrief(value, mixed).faqs.length, 1, 'question-list size cannot become the FAQ appendix size');
});

test('registered patient skill resources resolve from the same packaged directory', async () => {
  const base = new URL('../skills/medical-patient-education/', import.meta.url);
  const visited = new Set<string>();
  async function inspect(url: URL) {
    if (visited.has(url.href)) return; visited.add(url.href);
    const body = await readFile(url, 'utf8');
    for (const match of body.matchAll(/\]\(([^)]+\.md)\)/g)) {
      if (/^https?:/.test(match[1]!)) continue;
      const child = new URL(match[1]!, url);
      assert.ok(child.href.startsWith(base.href), 'references must remain portable inside the skill package');
      await inspect(child);
    }
  }
  await inspect(new URL('SKILL.md', base));
  assert.ok(visited.size >= 6);
});

test('new patient topic keeps the native conversation and old artifact but starts a distinct evidence set', async t => {
  const path = await mkdtemp(join(tmpdir(), 'medical-sdm-')); t.after(() => rm(path, { recursive: true, force: true }));
  const workspace = { id: 'w', title: '独立流程夹具', path };
  const tools = new Map<string, any>(); let preStep: any; let context: any;
  const ctx = {
    workspaceRegistry: { environments: { mainDirectory: (id: string) => id }, list: () => [{ ...workspace, sessionIds: ['fixture'], defaultEnvironmentId: workspace.path }], get: () => workspace },
    sessionController: { create: async () => ({ sessionId: 'native-sdm' }), state: async () => ({ running: false }) },
    systemPrompt: { context(value: any) { context = value; } },
    on(_name: string, value: any) { preStep = value; }, effect() {},
    tools: { register(tool: any) { tools.set(tool.name, tool); } },
  } as unknown as NativeContext;
  const store = new WorkbenchStore(() => workspace);
  const native = new NativeWorkspaces(ctx, store, new AbortController().signal); native.register();
  const old = await native.prepare('w', 'patient', { id: 'doctor', name: '医生', preset: 'doctor' }, 'synthetic');
  const event = (text: string, turn: number) => ({ agent: { id: 'native-sdm', session: { id: 'fixture', header: { cwd: path } } }, messages: [{ content: [{ type: 'text', text }] }], turn, step: 1, signal: new AbortController().signal });
  await preStep(event('写一篇饮食公众号文章', 1), async () => {});
  await store.addSources('w', old.id, [source], 'native-sdm');
  await store.publishBrief('w', old.id, { ...draft(), title: '饮食资料流程测试' }, 0, 'assistant', 'native-sdm');
  const before = await store.artifact('w', old.id, 1, 'docx');
  await preStep(event(request, 2), async () => {});
  assert.ok(context.text({ agent: { id: 'native-sdm' } }).includes('references/shared-decision-making.md'));
  const exec = { agent: { id: 'native-sdm', session: { id: 'fixture', header: { cwd: path } } }, signal: new AbortController().signal };
  const current = await tools.get('medical_task_select').execute({ kind: 'patient', newTopic: true }, exec);
  const next = await store.get('w', current.jobId);
  assert.notEqual(next.id, old.id);
  assert.equal(next.sessionId, old.sessionId);
  assert.equal(next.parentJobId, old.id);
  assert.deepEqual(next.sources, []);
  assert.equal(next.briefRevisions?.length, 0);
  assert.equal(next.notes, request);
  assert.equal((await store.get('w', old.id)).activeNative, false);
  assert.deepEqual(await store.artifact('w', old.id, 1, 'docx'), before);
  const unchanged = await tools.get('medical_task_select').execute({ kind: 'patient' }, exec);
  assert.equal(unchanged.jobId, next.id, 'a revision does not create another empty task');
  await assert.rejects(() => tools.get('medical_task_select').execute({ kind: 'patient', newTopic: 'yes' }, exec), /布尔/);
  await assert.rejects(() => tools.get('medical_task_select').execute({ kind: 'patient', newTopic: true }, { ...exec, agent: { id: 'other', session: { id: 'fixture', header: { cwd: path } } } }), /医生工作台/);
  assert.ok(conversationPrompt(next).includes('当前子场景：共同决策与患者沟通'));
});
