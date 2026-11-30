import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type { PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { FormButton, FormSelect, OptionMenu, TextArea, TextInput } from '../../_shared/ui/controls.tsx';
import { ArrowRight, BookOpen, ChevronLeft, Stethoscope, GraduationCap, Pill, MessagesSquare, ClipboardList, RefreshCw, ShieldCheck, Plus } from '../../_shared/ui/icons.ts';
import { builtinDoctorId, revisionCount, trialMaterialLabels } from './types.ts';
import { sourceReadingLevel, bibliographicEntry } from './source-access.ts';
import { inferLiteratureIntent, verifiedPublicLink } from './research-intent.ts';
import { literatureEntryOptions, literatureEntryPrompt, type LiteratureEntryMode } from './research-entry.ts';
import { matchesResearchSnapshot, savedResearchReceipt } from './research-workflow.ts';
import { ResearchWorkflowPanel } from './research-workflow-ui.tsx';
import type { BriefDraft, BriefRevision, CaseDraft, DoctorAgent, Job, Revision } from './types.ts';
import type { NativeKind } from './native-workspace.ts';
import css from './workbench.module.css';

const choices: { kind: NativeKind; title: string; short: string; output: string; icon: typeof BookOpen; example: string }[] = [
  { kind: 'chat', title: '医生对话', short: '自由对话', output: '直接提问 · 连续沟通', icon: MessagesSquare, example: '你好，简单介绍一下你能帮我做什么。' },
  { kind: 'case', title: '病例教学', short: '病例教学', output: '时间线 · 冲突核对 · 教学课件', icon: ClipboardList, example: '请根据我附上的虚构病例资料，为住院医师准备10分钟教学查房。先整理病程时间线、资料冲突和讨论问题，等我核对后再生成PPT和Word。' },
  { kind: 'literature', title: '检索解读文献', short: '文献研读', output: '文献证据表 · 研究解读', icon: BookOpen, example: '请检索两篇关于SGLT2抑制剂与慢性肾病的公开综述，整理摘要依据、主要发现及局限。' },
  { kind: 'clinical', title: '临床诊疗与循证', short: '临床循证', output: '循证简报 · 待核对清单', icon: Stethoscope, example: '一次eGFR降低能确认慢性肾病吗？请查官方指南并列出核对项。' },
  { kind: 'teaching', title: '医学教学与汇报总结', short: '教学汇报', output: '教学提纲 · 逐页讲稿 · PPT', icon: GraduationCap, example: '请优先复用当前对话已经取得的公开资料，为住院医师制作一份5分钟、恰好3页的教学汇报，附逐页讲稿和依据并保存可编辑课件；如果尚无资料，请先询问我要讲的主题。' },
  { kind: 'medication', title: '用药查询与处方审核', short: '用药核查', output: '说明书依据 · 风险核查清单', icon: Pill, example: '模拟用药资料核查：华法林与布洛芬合用需核对什么？请查公开说明书，只列核查项。' },
  { kind: 'patient', title: '医学科普与患者沟通', short: '患者沟通', output: '通俗说明 · 患者问答', icon: MessagesSquare, example: '请写一篇给 2 型糖尿病患者看的饮食指导微信公众号文章，讲清三餐搭配、主食选择、水果份量和外出就餐要点，语言自然易懂，附权威参考资料。' },
];
async function request<T>(path: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/doctor-workbench' + path, { method: data === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal, headers: data === undefined ? undefined : { 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  const result = await response.json(); if (!response.ok) throw Error(result.error ?? '医疗工作空间暂时不可用'); return result as T;
}

export function NativeHome({ boot, workspace, setWorkspace, jobs, open, openCase, openResearch, openNative, problem, reload }: {
  boot: { workspaces: { id: string; title: string }[]; agents: DoctorAgent[] };
  workspace: string; setWorkspace(id: string): void; jobs: Job[];
  open(id: string): void; openCase(): void; openResearch(): void; openNative(id: string, draft?: string): Promise<void>;
  problem?: string; reload(): void;
}) {
  const [kind, setKind] = useState<NativeKind>('chat'); const [confirmed, confirm] = useState(false); const [scope, setScope] = useState('public'); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [literatureMode, setLiteratureMode] = useState<LiteratureEntryMode | ''>('');
  const [literatureQuestion, setLiteratureQuestion] = useState('');
  const [population, setPopulation] = useState(''); const [outcome, setOutcome] = useState(''); const [range, setRange] = useState('');
  const selected = choices.find(c => c.kind === kind)!; const doctor = boot.agents.find(a => a.id === builtinDoctorId);
  const literature = kind === 'literature';
  const details = [['目标人群', population], ['比较与结局', outcome], ['时间与来源', range]];
  const question = [literatureQuestion.trim(), ...details.flatMap(([label, value]) => value?.trim() ? [`${label}：${value.trim()}`] : [])].join('\n');
  const selectedEntry = literatureMode ? literatureEntryOptions[literatureMode] : undefined;
  const draft = literatureMode ? literatureEntryPrompt(literatureMode, question) : question;
  const intent = literature && literatureQuestion.trim() ? inferLiteratureIntent(draft) : undefined;
  const inferredEntry = intent?.entryMode ? literatureEntryOptions[intent.entryMode] : undefined;
  const example = selectedEntry?.example ?? literatureEntryOptions.research.example;
  const purposeLabel = intent?.clarification === 'delivery' ? '将在对话中确认交付方式'
    : inferredEntry ? `${intent?.entryMode === literatureMode ? '已选' : '已识别为'}${inferredEntry.label}`
      : selectedEntry ? `已选${selectedEntry.label}` : intent ? '按问题继续问答' : '自动识别用途';
  const deliveryLabel = intent?.clarification ? '' : intent?.sequence === 'quick-then-report' ? ' · 先回答要点'
    : intent?.mode === 'report' && intent.delivery === 'chat' ? ' · 在对话中交付' : '';
  async function launch(draft?: string) {
    if (!confirmed) { setError('请确认本次仅使用公开或虚构资料，再进入医生对话'); return; }
    setBusy(true); setError('');
    try { const job = await request<Job>('/native?workspaceId=' + encodeURIComponent(workspace), { kind, agentId: builtinDoctorId, scope, confirmed }); await openNative(job.sessionId!, draft); }
    catch (e) { setError(e instanceof Error ? e.message : '医生对话未能打开，请重试'); }
    finally { setBusy(false); }
  }
  return <section className={css.workbench} aria-label="医生工作台">
    <header className={css.header}><div className={css.identity}><span className={css.identityIcon}><Stethoscope size={22}/></span><div><h1>医生工作台</h1><p>iPolloWork · 医学资料与专业成果</p></div></div><label className={css.context}>工作区<FormSelect aria-label="工作区" value={workspace} disabled={busy} onChange={e => { setWorkspace(e.target.value); confirm(false); }}>{boot.workspaces.map(w => <option key={w.id} value={w.id}>{w.title}</option>)}</FormSelect></label></header>
    <main className={css.main}>
      {problem && <div className={css.error} role="alert">{problem}<FormButton onClick={reload}>重新读取</FormButton></div>}
      <section className={css.hero}><div className={css.heroCopy}><span className={css.eyebrow}>医学专业工作空间</span><h2>让医学工作，从对话到成果</h2><p>查文献、做教学、写患教，在同一段对话中持续完成</p></div><div className={css.medicalMotif} aria-hidden="true"><Stethoscope size={58} strokeWidth={1.2}/><Plus size={21}/><span/><Plus size={15}/></div></section>
      <div className={css.modules} aria-label="医学功能模块">{choices.filter(c => c.kind !== 'chat').map(c => <button key={c.kind} className={css.module} aria-pressed={kind === c.kind} onClick={() => { setKind(c.kind); setError(''); }} disabled={busy}><c.icon size={20}/><span>{c.title}<small>{c.output}</small></span></button>)}<button className={css.module} onClick={openResearch} disabled={busy || !workspace}><ClipboardList size={20}/><span>医学科研项目<small>任务书 · 进展讨论 · 阶段成果</small></span></button></div>
      <section className={css.nativeStart} aria-label="开始医生对话"><div className={css.sectionHeading}><div><h2>{selected.title}</h2><p>{literature ? '直接提问，可在对话中继续追问' : '在工作台中提问、附加资料和继续追问'}</p></div>{kind !== 'chat' && <FormButton disabled={busy} onClick={() => setKind('chat')}>自由对话</FormButton>}</div>
        {literature && <div className={css.literatureEntry}>
          <label className={css.literatureQuestion}>研究问题<TextArea rows={3} maxLength={1600} value={literatureQuestion}
            placeholder={selectedEntry?.example ?? '输入医学问题，例如「精读这个 PMID，讲清研究设计和局限」'} disabled={busy} onChange={event => { setLiteratureQuestion(event.target.value); setError(''); }}/></label>
          <div className={css.literaturePurpose}>
            <p aria-live="polite" aria-atomic="true">{purposeLabel}{deliveryLabel}</p>
            <details className={css.literaturePurposeOverride}>
              <summary>更改用途</summary>
              <FormSelect aria-label="文献任务用途" value={literatureMode} disabled={busy} onChange={event => { setLiteratureMode(event.target.value as LiteratureEntryMode | ''); setError(''); }}>
                <option value="">自动识别</option>
                {Object.entries(literatureEntryOptions).map(([mode, option]) => <option key={mode} value={mode}>{option.label}</option>)}
              </FormSelect>
            </details>
          </div>
          <details className={css.literatureRange}>
            <summary>补充调研范围</summary>
            <div><label>目标人群<TextInput value={population} maxLength={180} disabled={busy} onChange={e => setPopulation(e.target.value)}/></label>
              <label>比较与主要结局<TextInput value={outcome} maxLength={240} disabled={busy} onChange={e => setOutcome(e.target.value)}/></label>
              <label>时间与限定来源<TextInput value={range} maxLength={200} disabled={busy} onChange={e => setRange(e.target.value)}/></label></div>
          </details>
        </div>}
        {doctor && <div className={css.nativeDoctor}><Stethoscope size={18}/><span>{doctor.name}<small>沿用主软件当前选择的模型</small></span></div>}
        <label className={css.scopeConfirm}><input type="checkbox" checked={confirmed} onChange={e => { confirm(e.target.checked); setError(''); }}/>我确认本次仅使用公开或虚构资料</label>
        <details className={css.nativeSettings}><summary>资料设置</summary><label>资料范围<FormSelect aria-label="资料范围" value={scope} disabled={busy} onChange={e => setScope(e.target.value)}><option value="public">公开资料与通用问题</option><option value="synthetic">虚构或合成资料</option></FormSelect></label></details>
        {error && <p className={css.error} role="alert">{error}</p>}
        <div className={css.nativeStartActions}><FormButton variant="primary" disabled={busy || !workspace || !doctor || literature && !literatureQuestion.trim()} onClick={() => void launch(literature ? draft : undefined)}>
          {busy ? '正在打开…' : literature ? '带问题进入对话' : '进入医生对话'}<ArrowRight size={15}/></FormButton>
          {literature ? <FormButton disabled={busy} onClick={() => { setLiteratureQuestion(example); setError(''); }}>使用示例</FormButton>
            : <FormButton disabled={busy || !workspace || !doctor} onClick={() => void launch(selected.example)}>从示例开始</FormButton>}</div>
      </section>
      <section className={css.workflowEntry}><span className={css.workflowIcon}><ClipboardList size={23}/></span><div><h3>病例教学表单</h3><p>适用于逐项填写受众、时长和整理重点</p></div><FormButton disabled={busy || !workspace} onClick={openCase}>打开表单<ArrowRight size={14}/></FormButton></section>
      <section className={css.recent}><div className={css.sectionHeading}><h2>最近对话与成果</h2><span>资料和历史版本继续保留</span></div>{jobs.length ? <div className={css.jobs}>{jobs.slice(0, 10).map(j => <button key={j.id} disabled={busy} onClick={() => open(j.id)}><MessagesSquare size={16}/><span>{j.title}<small>{choices.find(c => c.kind === j.kind)?.short ?? '病例教学'} · {revisionCount(j) ? '已保存成果' : j.native ? '医生对话' : '历史任务'}</small></span><small>{revisionCount(j) ? 'v' + revisionCount(j) : ''}</small><ArrowRight size={14}/></button>)}</div> : <p className={css.empty}>从一个医学问题开始，资料与成果将保留在当前工作区</p>}</section>
      <p className={css.policy}><ShieldCheck size={14}/>仅使用公开或虚构资料。真实敏感资料需先完成院内部署与授权配置。</p>
    </main>
  </section>;
}

interface Binding { job: Job | null; jobs: Job[] }
type NativeSessionHook = <T>(selector: (value: { running: boolean }) => T) => T;
const changes = new Map<string, number>(); const listeners = new Set<() => void>();
function changed(sessionId: string) { changes.set(sessionId, (changes.get(sessionId) ?? 0) + 1); listeners.forEach(fn => fn()); }
function useMedical(sessionId: string, running: boolean, watchResearch = false) {
  const tick = useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => changes.get(sessionId) ?? 0);
  const [binding, setBinding] = useState<Binding>({ job: null, jobs: [] }); const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interval = watchResearch && running ? 3500 : 0;
    async function read() {
      try {
        const result = await request<Binding>('/native-session?sessionId=' + encodeURIComponent(sessionId), undefined, abort.signal);
        if (!abort.signal.aborted) { setBinding(result); setError(''); }
        const research = watchResearch && result.job?.kind === 'literature' && result.job.sopEnabled;
        interval = running && result.job?.kind === 'case' ? 1600 : running && research ? 3500 : 0;
      } catch (e) {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '资料读取失败');
      } finally {
        if (interval && !abort.signal.aborted) timer = setTimeout(read, interval);
      }
    }
    void read();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [sessionId, running, tick, watchResearch]);
  return { ...binding, error, refresh: () => changed(sessionId) };
}
type DraftInitialization = 'applied' | 'preserved' | 'blocked';
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'doctor-workbench.conversation': { kind: 'single'; scope: 'session'; owner: { back(): void } };
    'doctor-workbench.conversation.results': { kind: 'single'; scope: 'session'; owner: { onDraftPrepared(): void } };
  }
}
declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap { doctorWorkbench: true }
}

function WorkbenchChatView({ renderSlot }: ConversationViewsProps) {
  return renderSlot('conversation.session', { view: 'chat' });
}

function EmbeddedConversation({ back, renderFactorySlot, renderSlot }: PropsRuntime<'doctor-workbench.conversation'> &
  PropsRenderFactories & PropsRenderSlots<'doctor-workbench.conversation.results'>) {
  const [results, showResults] = useState(false);
  return <section className={css.embedded} aria-label="医生工作台对话">
    <header className={css.embeddedHeader}>
      <FormButton onClick={back}><ChevronLeft size={16} aria-hidden="true"/>返回工作台</FormButton>
      <div className={css.embeddedTabs} role="group" aria-label="医生工作台视图">
        <FormButton variant={results ? undefined : 'primary'} aria-pressed={!results} onClick={() => showResults(false)}>对话</FormButton>
        <FormButton variant={results ? 'primary' : undefined} aria-pressed={results} onClick={() => showResults(true)}>依据与成果</FormButton>
      </div>
    </header>
    <div className={css.embeddedChat} hidden={results}>
      {renderFactorySlot('conversation.content', {
        variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected: async () => {},
      }, { slots: { views: WorkbenchChatView }, fallback: <p role="alert">对话组件暂时无法加载，请返回工作台后重试</p> })}
    </div>
    {results && <div className={css.embeddedResults}>{renderSlot('doctor-workbench.conversation.results', {
      onDraftPrepared: () => showResults(false),
    })}</div>}
  </section>;
}

export interface NativeUiContext {
  effect(fn: () => (() => void)): unknown;
  slots: { inject(name: string, fn: () => unknown): unknown; register(meta: Record<string, unknown>, component: unknown): () => void };
  layout: { selectPanel(panel: string): void };
  sessions: {
    using<T>(id: string, options: { source: string; signal: AbortSignal }, callback: (reference: SessionReference) => Promise<T>): Promise<T>;
    retain(id: string, options: { source: string; signal: AbortSignal; facets: { conversation: true } }): SessionReference;
  };
  conversation: { input: {
    requestDraftInitialization(binding: unknown, options: { prompt: string; whenDraftExists: 'keep' }): DraftInitialization;
    for(scope: unknown): { focus(): void };
  } };
  sidebarRight: { openTab(kind: string): unknown };
  sidebarRightTabs: { register(options: { id: string; kind: string; title(): string }): () => void };
}
type ResultProps = { revision: Revision | BriefRevision; job: Job; workspace: string; editable: boolean; edit(draft: BriefDraft): void };
export function registerNativeMedical(ctx: NativeUiContext, Reply: React.ComponentType<ResultProps>, Editor: React.ComponentType<{ value: BriefDraft; change(draft: BriefDraft): void }>, CaseContent: React.ComponentType<{ draft: CaseDraft; job: Job }>) {
  const lifetime = new AbortController(); ctx.effect(() => () => { lifetime.abort(); changes.clear(); listeners.clear(); });
  function MedicalHeader({ sessionId, useSession }: { sessionId: string; useSession: NativeSessionHook }) {
    const running = useSession(s => s.running); const { job } = useMedical(sessionId, running);
    if (!job) return null;
    return <FormButton className={css.nativeBadge} onClick={() => ctx.layout.selectPanel('doctor-workbench')}><Stethoscope size={14}/>{job.kind === 'case' ? '病例教学' : '医生模式'}</FormButton>;
  }
  function MedicalDock({ sessionId, useSession }: { sessionId: string; useSession: NativeSessionHook }) {
    const running = useSession(s => s.running); const { job, refresh } = useMedical(sessionId, running, true); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
    if (!job?.native) return null;
    const receipt = savedResearchReceipt(job);
    return <div className={css.nativeDockSeat}><div className={css.nativeDock}>
      <div className={css.nativeTaskSelect}><FormSelect aria-label="医学任务类型" value={job.kind} disabled={running || busy} onChange={e => { const kind = e.target.value; setBusy(true); setError(''); void request<Job>('/native-module', { sessionId, jobId: job.id, kind }).then(refresh).catch(e => setError(e.message)).finally(() => setBusy(false)); }}>{choices.map(c => <option key={c.kind} value={c.kind}>{c.short}</option>)}</FormSelect></div>
      <FormButton className={css.nativeExample} disabled={running || busy} aria-label="插入示例" onClick={() => { setError(''); void ctx.sessions.using(sessionId, { source: 'doctorWorkbench', signal: lifetime.signal }, async reference => { const result = ctx.conversation.input.requestDraftInitialization(reference.binding, { prompt: choices.find(c => c.kind === job.kind)?.example ?? choices[0]!.example, whenDraftExists: 'keep' }); if (result === 'preserved') setError('已保留当前草稿，请先发送或清空后再插入示例'); if (result === 'blocked') setError('当前正在提交，请稍后再插入示例'); }).catch(() => setError('示例未能插入，请稍后重试')); }}>示例</FormButton>
      <FormButton className={css.nativeResultsAction} onClick={() => { try { ctx.sidebarRight.openTab('medical-results'); setError(''); } catch { setError('成果面板暂时未能打开，请稍后重试'); } }}><BookOpen size={14}/>依据与成果{revisionCount(job) ? ' · ' + revisionCount(job) : ''}</FormButton>
      {error && <p role="alert">{error}</p>}
    </div>{receipt && <div className={css.nativeReceipt}>
      <span role="status">{receipt.text}</span>
      <a href={receipt.wordUrl} download>下载 Word</a>
    </div>}</div>;
  }
  function Results({ sessionId, useSession, onDraftPrepared }: { sessionId: string; useSession: NativeSessionHook; onDraftPrepared?(): void }) {
    const running = useSession(s => s.running); const { job: active, jobs, error, refresh } = useMedical(sessionId, running, true);
    const [selected, select] = useState(''); const [version, setVersion] = useState(0); const [editing, edit] = useState<BriefDraft | null>(null); const [busy, setBusy] = useState(false); const [saveError, setError] = useState('');
    const [reportMode, setReportMode] = useState<'research' | 'journal-club' | 'proposal' | ''>('');
    const [layoutNotice, setLayoutNotice] = useState('');
    const pendingDraft = useRef<AbortController | null>(null);
    useEffect(() => { select(''); setVersion(0); edit(null); setError(''); }, [sessionId, active?.id]);
    const job = jobs.find(j => j.id === selected) ?? active;
    const revisions = job ? [...job.revisions, ...(job.briefRevisions ?? [])].sort((a, b) => a.version - b.version) : [];
    const revision = revisions.find(r => r.version === version) ?? revisions.at(-1);
    const canAct = Boolean(job?.native && job.sessionId === sessionId && job.activeNative !== false && active?.id === job.id &&
      (!revision || revision.version === revisions.at(-1)?.version) && !editing && !busy);
    const sop = job?.researchSop;
    const reportKind = sop?.intent?.reportLayout === 'club' ? 'journal-club' : sop?.intent?.reportLayout ?? 'research';
    const canReformat = Boolean(canAct && job && sop?.release && sop.release.version === revision?.version && matchesResearchSnapshot(job));
    const canRewriteCurrent = revision && !('researchEditorial' in revision && revision.researchEditorial);
    useEffect(() => { setReportMode(''); setLayoutNotice(''); }, [job?.id, sop?.release?.version]);
    useEffect(() => () => pendingDraft.current?.abort(), [sessionId, job?.id, revision?.version, running, canAct]);
    async function preparePrompt(prompt: string): Promise<DraftInitialization> {
      if (!canAct || running || pendingDraft.current) return 'blocked';
      const controller = new AbortController();
      pendingDraft.current = controller;
      const signal = AbortSignal.any([lifetime.signal, controller.signal]);
      try {
        return await ctx.sessions.using(sessionId, { source: 'doctorWorkbench', signal }, async reference => {
          if (signal.aborted) return 'blocked';
          const result = ctx.conversation.input.requestDraftInitialization(reference.binding, { prompt, whenDraftExists: 'keep' });
          if (result === 'applied') {
            onDraftPrepared?.();
            ctx.conversation.input.for(reference.binding.ctx).focus();
          }
          return result;
        });
      } finally {
        if (pendingDraft.current === controller) pendingDraft.current = null;
      }
    }
    return <section className={`${css.workbench} ${css.nativeResults}`} aria-label="医疗依据与成果"><div className={css.sectionHeading}><h2>依据与成果</h2><FormButton aria-label="刷新医疗成果" onClick={refresh}><RefreshCw size={15}/></FormButton></div>
      {(error || saveError) && <p className={css.error} role="alert">{saveError || error}</p>}
      {!job ? <p className={css.empty}>当前会话没有医疗任务，请从医生工作台开始</p> : <>
        <p className={css.scopeNote}>仅公开／虚构资料 · 生成内容待医务人员复核</p>
        {job.kind === 'case' && <div className={css.caseProgress} role="status"><p>{job.sources.length ? `已取得 ${job.sources.length} 份可核对资料` : '等待可核对的病例资料'}</p><p>{job.message ?? (running ? (job.phase === 'input-required' ? '等待你在对话中确认' : '助手正在处理本轮请求') : job.caseReview ? '核对稿已保存，可以继续补充或要求生成课件' : revision ? 'Word 和 PPT 已保存' : '可在对话中添加附件并说明教学目标')}</p>{Boolean(job.attachmentIssues?.length) && <ul>{job.attachmentIssues!.map(issue => <li key={issue}>{issue}</li>)}</ul>}</div>}
        {job.caseReview && <section className={css.answer} aria-label="病例核对稿"><h2>病例核对稿</h2><p>{job.caseReview.summary}</p><CaseContent draft={job.caseReview} job={job}/></section>}
        {jobs.length > 1 && <div className={css.nativeResultLabel}><span>本次对话的成果</span><OptionMenu label="选择医疗任务成果" value={job.id} disabled={busy || Boolean(editing)} choices={jobs.map(j => { const title = j.briefRevisions?.at(-1)?.draft.title ?? j.revisions.at(-1)?.draft.title ?? j.title; return { id: j.id, label: `${choices.find(c => c.kind === j.kind)?.short ?? '病例教学'} · ${title.length > 32 ? title.slice(0, 32) + '…' : title}` }; })} change={id => { select(id); setVersion(0); }}/></div>}
        {job.kind === 'literature' && <ResearchWorkflowPanel key={job.id} job={job} running={running && active?.id === job.id}
          canAct={canAct} viewVersion={revision?.version} onPrepare={preparePrompt} onConfirm={async preview => {
            await request<Job>('/jobs/' + job.id + '/gap-save?workspaceId=' + encodeURIComponent(job.workspaceId),
              { sessionId, baseVersion: preview.baseVersion, previewId: preview.id });
            setVersion(0);
            refresh();
          }}/>}
        {canReformat && <details className={css.sourceDrawer}><summary>用现有证据另存为其他报告</summary>
          {canRewriteCurrent && <p className={css.scopeNote}>可选择原用途，基于现有依据重新整理正文</p>}
          <div className={css.reportLayoutActions}><FormSelect aria-label="另存报告用途" value={reportMode} disabled={running}
            onChange={event => { setReportMode(event.target.value as typeof reportMode); setLayoutNotice(''); }}>
            <option value="">选择报告用途</option>{(['research', 'journal-club', 'proposal'] as const).filter(mode => mode !== reportKind || canRewriteCurrent).map(mode =>
              <option value={mode} key={mode}>{literatureEntryOptions[mode].label}</option>)}
          </FormSelect><FormButton disabled={running || !reportMode || (reportMode === reportKind && !canRewriteCurrent)} onClick={() => {
            if (!reportMode || !sop) return;
            void preparePrompt(literatureEntryPrompt(reportMode, sop.question)).then(result => setLayoutNotice(result === 'applied' ? '已填入对话，确认发送后另存' :
              result === 'preserved' ? '已保留当前草稿和附件' : '当前对话正在提交，请稍后重试')).catch(() => setLayoutNotice('暂时无法填入对话，请重试'));
          }}>带用途进入对话</FormButton></div>
          {layoutNotice && <p role="status">{layoutNotice}</p>}
        </details>}
        {revisions.length > 1 && <label className={css.nativeResultLabel}>历史版本<FormSelect aria-label="成果版本" value={revision?.version ?? 0} disabled={busy || Boolean(editing)} onChange={e => setVersion(Number(e.target.value))}>{revisions.map(r => <option key={r.version} value={r.version}>v{r.version} · {r.author === 'doctor' ? '手动修订' : '助手生成'}</option>)}</FormSelect></label>}
        {editing ? <div className={css.editPanel}><Editor value={editing} change={edit}/><div className={css.resultActions}><FormButton variant="primary" disabled={busy || running} onClick={() => { setBusy(true); setError(''); void request<Job>('/jobs/' + job.id + '/save?workspaceId=' + encodeURIComponent(job.workspaceId), { baseVersion: revisionCount(job), draft: editing }).then(() => { edit(null); setVersion(0); refresh(); }).catch(e => setError(e.message)).finally(() => setBusy(false)); }}>保存新版本</FormButton><FormButton disabled={busy} onClick={() => edit(null)}>取消修改</FormButton></div></div> : revision ? <Reply revision={revision} job={job} workspace={job.workspaceId} editable={!running && !busy && revision.version === revisions.at(-1)?.version} edit={edit}/> : <p className={css.empty}>{running ? '助手正在处理，生成的成果将在这里保留' : '需要文献证据表、课件或患教文稿时，直接在当前对话告诉医生助手'}</p>}
        {Boolean(job.fullTextAttempts?.length) && <details className={css.sourceDrawer}><summary>全文与补充材料取得记录</summary><ul>{job.fullTextAttempts!.map(attempt =>
          <li key={attempt.paperSourceId}>[{attempt.paperSourceId}] {attempt.status} · {attempt.detail}{attempt.sourceIds.length ? ' · ' + attempt.sourceIds.join('、') : ''}
            {attempt.publisherUrl && <> · <a href={attempt.publisherUrl} target='_blank' rel='noreferrer'>出版商原文入口</a></>}
            {Boolean(attempt.supplements?.length) && <ul>{attempt.supplements!.map(item => <li key={item.name}>{item.name} · {item.status} · {item.detail}</li>)}</ul>}
            {attempt.openVersions && <div>DOI 开放版本查询 · {attempt.openVersions.services.map(service => service.name + ' ' + service.status).join('、')}
              {attempt.openVersions.locations.length > 0 && <ul>{attempt.openVersions.locations.map(location => <li key={location.url}>
                <a href={verifiedPublicLink(location.url)} target="_blank" rel="noreferrer">{location.provider} {location.version}入口</a>
                {' · 待核读' + (location.license ? ' · ' + location.license : '')}</li>)}</ul>}
            </div>}</li>)}</ul></details>}
        {Boolean(job.trialMaterialAttempts?.length) && <details className={css.sourceDrawer}><summary>试验注册原始材料</summary>
          {job.trialMaterialAttempts!.map(attempt => <details key={attempt.nctId}><summary>{attempt.nctId}</summary><ul>
            {attempt.entries.map(entry => {
              const archived = job.sources.find(source => source.id === entry.sourceId && source.trialMaterial?.archived);
              return <li key={entry.part}>{trialMaterialLabels[entry.part]} · {entry.status}{entry.sourceId ? ' · [' + entry.sourceId + ']' : ''}
                {entry.url && <> · <a href={verifiedPublicLink(entry.url)} target="_blank" rel="noreferrer">打开官方原件</a></>}
                {archived?.url && <> · <a href={verifiedPublicLink(archived.url)} target="_blank" rel="noreferrer">打开已核读的历史版</a></>}
                <div>{entry.detail}</div>
              </li>;
            })}</ul></details>)}
        </details>}
        <details className={css.sourceDrawer} open><summary><BookOpen size={15}/>资料与实际取得的依据 · {job.sources.length}份</summary><p className={css.scopeNote}>公开资料按需读取 · 本任务依据随成果保留</p>{job.sources.length ? job.sources.map(s => <details key={s.id}><summary>[{s.id}] {s.name} · {sourceReadingLevel(s)}</summary>{s.evidence && <p className={css.scopeNote}>{s.evidence.publisher} · {s.evidence.region}{s.evidence.edition ? ' · ' + s.evidence.edition : ''} · {s.evidence.selection === 'excerpts' ? '本次相关选段' : '本次取得正文'} · 版本当前性待核对</p>}{s.literatureDocument && <p className={css.scopeNote}>关联论文 [{s.literatureDocument.paperSourceId}] · {s.literatureDocument.license}</p>}{s.retrievedAt && <p className={css.scopeNote}>取得时间：{new Date(s.retrievedAt).toLocaleString()}{s.lastCheckedAt ? ' · 最近重取：' + new Date(s.lastCheckedAt).toLocaleString() : ''}</p>}{s.url && <a href={s.url} target="_blank" rel="noreferrer">{bibliographicEntry(s.url) ? '打开检索入口' : '打开原始来源'}</a>}{!bibliographicEntry(s.url) && <pre>{s.text}</pre>}</details>) : <p className={css.scopeNote}>尚未导入引用资料，普通问候无需检索</p>}</details>
      </>}
    </section>;
  }
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'medical-workspace', order: -8 }, MedicalHeader));
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'medical-workspace', order: -10 }, MedicalDock));
  ctx.slots.inject('doctor-workbench.conversation', () => ctx.slots.register({
    name: 'doctor-workbench.conversation', children: { 'doctor-workbench.conversation.results': { kind: 'single', scope: 'session' } },
  }, EmbeddedConversation));
  ctx.slots.inject('doctor-workbench.conversation.results', () => ctx.slots.register({ name: 'doctor-workbench.conversation.results' }, Results));
  ctx.effect(() => ctx.sidebarRightTabs.register({ id: '@local/doctor-workbench/results', kind: 'medical-results', title: () => '依据与成果' }));
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: '@local/doctor-workbench/results' }, Results));
  return async function retainConversation(id: string, signal: AbortSignal, draft?: string): Promise<SessionReference> {
    const reference = ctx.sessions.retain(id, { source: 'doctorWorkbench', signal: AbortSignal.any([lifetime.signal, signal]), facets: { conversation: true } });
    try {
      await reference.ready;
      if (draft) ctx.conversation.input.requestDraftInitialization(reference.binding, { prompt: draft, whenDraftExists: 'keep' });
      return reference;
    } catch (error) {
      reference.release();
      throw error;
    }
  };
}
