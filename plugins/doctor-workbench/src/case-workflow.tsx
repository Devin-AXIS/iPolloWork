import React, { useEffect, useRef, useState } from 'react';
import { FormButton, FormSelect, TextInput, TextArea, SegmentedControl } from '../../_shared/ui/controls.tsx';
import { ArrowRight, ChevronLeft, Plus, BookOpen, Stethoscope, GraduationCap, Pill, MessagesSquare, FileText, ClipboardList, Library, RefreshCw } from '../../_shared/ui/icons.ts';
import '../../_shared/ui/controls.css';
import css from './case-workflow.module.css';
import { builtinDoctorId } from './types.ts';
import type { CaseDraft, DoctorAgent, Job, TaskKind } from './types.ts';

interface Bootstrap { workspaces: { id: string; title: string }[]; agents: DoctorAgent[]; }
interface Props { openSession(id: string): Promise<void>; workspaceId: string; jobId?: string; onExit(workspaceId: string): void; }
async function request<T>(path: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch('/doctor-workbench' + path, { credentials: 'same-origin', signal, ...(payload === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) });
  const data = await r.json() as T & { error?: string };
  if (!r.ok) throw Error(data.error || '操作未完成，请稍后重试');
  return data;
}
const phaseLabel = { ready: '资料已准备', starting: '正在连接医生助手', running: '原生助手正在执行', 'input-required': '等待原生确认', failed: '任务尚未完成', draft: '初稿已保存 待医务人员审核' };
const active = (job?: Job | null): boolean => Boolean(job && ['starting', 'running', 'input-required'].includes(job.phase));
const defaults = { chat: '自由对话', clinical: '临床问题与循证', medication: '用药资料核查', case: '准备病例教学查房', literature: '准备文献研读汇报', teaching: '制作医学教学材料', patient: '整理患者沟通与宣教材料', research: '准备科研阶段汇报' };
const modules = [
  { title: '检索解读文献', detail: '核对出处，梳理研究方法、结果与适用范围', icon: BookOpen, kind: 'literature' },
  { title: '临床诊疗与循证', detail: '整理病例资料，保留冲突与待核对事项', icon: Stethoscope, kind: 'case' },
  { title: '医学教学与汇报总结', detail: '从资料形成教学提纲、讲稿和可编辑课件', icon: GraduationCap, kind: 'teaching' },
  { title: '用药查询与处方审核', detail: '专业药品资料与药事规则接入后开放', icon: Pill, kind: undefined },
  { title: '医学科普与患者沟通', detail: '围绕审定材料，整理通俗说明与患者问答', icon: MessagesSquare, kind: 'patient' },
] as const;

export function CaseWorkflow({ openSession, workspaceId, jobId, onExit }: Props) {
  const [boot, setBoot] = useState<Bootstrap>({ workspaces: [], agents: [] });
  const [workspace, setWorkspace] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]); const [job, setJob] = useState<Job | null>(null);
  const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [page, setPage] = useState<'home' | 'task'>('task'); const [kind, setKind] = useState<TaskKind>('case');
  const [title, setTitle] = useState(defaults.case); const [audience, setAudience] = useState('住院医师');
  const [duration, setDuration] = useState(5); const [notes, setNotes] = useState(''); const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]); const [scope, setScope] = useState('synthetic'); const [confirmed, setConfirmed] = useState(false);
  const [tab, setTab] = useState<'facts' | 'slides' | 'review'>('facts'); const [version, setVersion] = useState(0);
  const [edit, setEdit] = useState<CaseDraft | null>(null); const [instruction, setInstruction] = useState('');
  const epoch = useRef(0); const lifetime = useRef<AbortController | null>(null);
  const query = (suffix = '') => `?workspaceId=${encodeURIComponent(workspace)}${suffix}`;
  const latest = job?.revisions.at(-1); const revision = job?.revisions.find(r => r.version === (version || latest?.version));
  const running = active(job);
  const agent = boot.agents.find(choice => choice.id === (job?.agentId ?? builtinDoctorId));
  useEffect(() => {
    const abort = new AbortController(); lifetime.current = abort;
    request<Bootstrap>('/bootstrap', undefined, abort.signal).then(data => {
      setBoot(data); setWorkspace(data.workspaces.some(w => w.id === workspaceId) ? workspaceId : data.workspaces[0]?.id ?? '');
    }).catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '无法读取工作台'); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => { abort.abort(); epoch.current++; };
  }, []);
  useEffect(() => {
    setJob(null); setJobs([]); setVersion(0); setEdit(null);
    if (!workspace) return;
    const abort = new AbortController();
    request<{ jobs: Job[] }>('/jobs' + query(), undefined, abort.signal).then(v => { setJobs(v.jobs); if (jobId) { const existing = v.jobs.find(j => j.id === jobId); if (existing) { setJob(existing); setKind(existing.kind); } } }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [workspace]);
  useEffect(() => {
    if (!job || !active(job)) return;
    const abort = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const updated = await request<Job>(`/jobs/${job.id}` + query(), undefined, abort.signal);
        if (!abort.signal.aborted) { setJob(updated); setJobs(rows => [updated, ...rows.filter(r => r.id !== updated.id)]); }
      } catch (e) { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '状态读取失败'); }
      if (!abort.signal.aborted) timer = setTimeout(poll, 2200);
    };
    timer = setTimeout(poll, 800);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [workspace, job?.id, job?.phase]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(''); const generation = epoch.current;
    try { await action(); } catch (e) { if (generation === epoch.current) setError(e instanceof Error ? e.message : '操作未完成'); }
    finally { if (generation === epoch.current) setBusy(false); }
  };
  const begin = (next: TaskKind) => {
    setKind(next); setTitle(defaults[next]); setJob(null); setVersion(0); setEdit(null); setError(''); setFiles([]); setText(''); setNotes(''); setConfirmed(false); setPage('task'); setTab('facts');
    setAudience(next === 'patient' ? '普通成年读者' : '住院医师');
  };
  const selectJob = (next: Job) => { setJob(next); setKind(next.kind); setVersion(0); setPage('task'); setEdit(null); setError(''); };
  const acceptJob = (next: Job) => { setJob(next); setJobs(rows => [next, ...rows.filter(r => r.id !== next.id)]); setVersion(0); };
  const fileData = async (file: File): Promise<{ name: string; base64: string }> => {
    if (file.size > 8 * 1024 * 1024) throw Error('每份资料需小于8 MB');
    const bytes = new Uint8Array(await file.arrayBuffer()); let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { name: file.name, base64: btoa(binary) };
  };
  const create = () => run(async () => {
    const generation = epoch.current;
    const created = await request<Job>('/jobs' + query(), { kind, title, audience, duration, notes, scope, confirmed, text, files: await Promise.all(files.map(fileData)) }, lifetime.current?.signal);
    if (generation !== epoch.current) return;
    acceptJob(created);
    const started = await request<Job>(`/jobs/${created.id}/start` + query(), { agentId: builtinDoctorId }, lifetime.current?.signal);
    if (generation === epoch.current) acceptJob(started);
  });
  const jobAction = (action: string, data: unknown) => run(async () => { if (!job) return; const generation = epoch.current; const updated = await request<Job>(`/jobs/${job.id}/${action}` + query(), data, lifetime.current?.signal); if (generation === epoch.current) acceptJob(updated); });
  const sample = () => { setText('【虚构病例 仅用于软件演示】\n2026-11-01 检验单：HbA1c 7.6%。\n2026-11-02 门诊转述：HbA1c 7.8%，原检验单待核对。\n2026-11-03 居家自测：07:00，空腹血糖6.2 mmol/L。\n2026-11-08 电话未接通。\n患者询问HbA1c与当天血糖为何不同。\n药物、影像、完整血糖曲线及治疗变更未提供。'); setScope('synthetic'); setTitle('血糖监测资料的病例教学整理'); };

  return <section className={css.workbench} aria-label="医生工作台">
    <header className={css.header}>
      <div className={css.identity}><Stethoscope size={23}/><div><h1>医生工作台</h1><p>iPolloWork · 医学资料与专业成果</p></div></div>
      <div className={css.context}><label>工作区<FormSelect aria-label="工作区" value={workspace} disabled={busy || Boolean(edit)} onChange={e => { epoch.current++; setWorkspace(e.target.value); setPage('home'); setError(''); }}>{boot.workspaces.map(w => <option key={w.id} value={w.id}>{w.title}</option>)}{!boot.workspaces.length && <option value="">请先创建工作区</option>}</FormSelect></label><FormButton aria-label="刷新工作台" disabled={busy} onClick={() => void run(async () => { const b = await request<Bootstrap>('/bootstrap'); setBoot(b); if (workspace) setJobs((await request<{ jobs: Job[] }>('/jobs' + query())).jobs); })}><RefreshCw size={16}/></FormButton></div>
    </header>
    {error && <p className={css.error} role="alert">{error}</p>}
    {loading ? <div className={css.loading} role="status">正在读取工作台…</div> : <main className={css.task}>
      <div className={css.taskHeading}><FormButton disabled={busy || Boolean(edit)} onClick={() => onExit(workspace)}><ChevronLeft size={16}/>工作台</FormButton><div><h2>{job?.title ?? defaults[kind]}</h2><p>{job ? phaseLabel[job.phase] : '导入或填写资料，由内置医生助手整理'}{job?.revisions.length ? ` · 已保存${job.revisions.length}个版本` : ''}</p></div>{job?.sessionId && <FormButton disabled={busy} onClick={() => void run(() => openSession(job.sessionId!))}>查看工作台对话<ArrowRight size={14}/></FormButton>}</div>
      <div className={css.taskGrid}>
        <aside className={css.sources}><div className={css.sectionHeading}><h3>本次资料</h3><span>{job?.sources.length ?? files.length}份</span></div>
          {job ? job.sources.map(s => <details key={s.id}><summary><FileText size={15}/><span>[{s.id}] {s.name}</span></summary><pre>{s.text}</pre></details>) : <><p className={css.muted}>导入文字版PDF、DOCX、文本或表格资料，扫描件需先完成OCR</p><input className={css.file} type="file" aria-label="导入本次资料" multiple accept=".pdf,.docx,.txt,.md,.csv,.tsv,.json" disabled={busy} onChange={e => { setFiles(Array.from(e.target.files ?? [])); }}/>{files.map((f, i) => <p key={`${f.name}-${i}`} className={css.fileName}><FileText size={14}/>{f.name}</p>)}<FormButton disabled={busy} onClick={sample}>填入虚构病例</FormButton></>}
          <p className={css.sourceNote}>导入文件只作为待处理资料。展开可核对实际取得的文字；PDF保留页码，DOCX按正文读取。</p>
        </aside>
        <section className={css.taskCenter}>
          {!job ? <div className={css.form}>
            <label>任务标题<TextInput value={title} maxLength={180} onChange={e => setTitle(e.target.value)} disabled={busy}/></label>
            <div className={css.fields}><label>面向谁<TextInput value={audience} maxLength={120} onChange={e => setAudience(e.target.value)} disabled={busy}/></label><label>讲述时长<FormSelect value={duration} disabled={busy} onChange={e => setDuration(Number(e.target.value))}>{[5, 10, 15, 20].map(n => <option key={n} value={n}>{n}分钟</option>)}</FormSelect></label></div>
            <label>补充或粘贴资料<TextArea value={text} rows={8} placeholder="粘贴获准的公开或虚构资料，保留日期与原始记录" onChange={e => setText(e.target.value)} disabled={busy}/></label>
            <label>希望重点整理什么<TextArea value={notes} rows={3} maxLength={6000} placeholder="例如：保留检验值冲突，第3页用于讨论缺失资料" onChange={e => setNotes(e.target.value)} disabled={busy}/></label>
            <label>资料范围<FormSelect value={scope} onChange={e => setScope(e.target.value)} disabled={busy}><option value="synthetic">虚构或合成资料</option><option value="public">获准使用的公开资料</option></FormSelect></label>
          </div> : <div className={css.execution}>
            <h3>任务进展</h3><ol><li data-done="true"><span>资料已取得</span><p>{job.sources.length}份资料已提取，保留原文与来源编号</p></li><li data-done={Boolean(job.sessionId)}><span>连接原生医生助手</span><p>{boot.agents.find(a => a.id === job.agentId)?.name ?? '已选原生助手'}</p></li><li data-done={Boolean(latest)}><span>{latest ? '教学初稿已保存' : '等待提交结构化初稿'}</span><p>{latest ? '已校验引文和版本，仍需医务人员复核内容' : '完成以真实成果文件为准，可打开原生对话查看执行与确认'}</p></li></ol>
            {job.message && <p className={css.notice} role="status">{job.message}</p>}
            {running && <FormButton disabled={busy} onClick={() => void jobAction('cancel', {})}>停止本次任务</FormButton>}
            {!running && !latest && <FormButton disabled={busy || !agent} onClick={() => void jobAction('start', { agentId: agent!.id })}>继续生成</FormButton>}
            {latest && !edit && <><h3>请助手继续修改</h3><TextArea rows={4} value={instruction} disabled={busy || running} onChange={e => setInstruction(e.target.value)} placeholder="例如：保留原值冲突，把第3页改为缺失资料讨论"/><FormButton disabled={busy || running || !agent || !instruction.trim()} onClick={() => void jobAction('revise', { agentId: agent!.id, instruction })}>生成新版本</FormButton></>}
          </div>}
          {!job && <div className={css.launch}><label className={css.confirm}><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)}/>我确认本次仅使用公开或虚构资料</label><FormButton variant="primary" disabled={busy || !workspace || !agent || !confirmed || (!text.trim() && !files.length) || !title.trim()} onClick={() => void create()}>{busy ? '正在整理资料并启动…' : '开始整理与生成'}<ArrowRight size={16}/></FormButton></div>}
        </section>
        <section className={css.results} aria-label="教学成果">
          <div className={css.resultHeading}><h3>教学成果</h3>{job?.revisions.length ? <FormSelect aria-label="成果版本" value={version || latest?.version} disabled={Boolean(edit)} onChange={e => setVersion(Number(e.target.value))}>{[...job.revisions].reverse().map(r => <option key={r.version} value={r.version}>v{r.version} · {r.author === 'doctor' ? '手动修订' : '助手生成'}</option>)}</FormSelect> : <span className={css.muted}>待生成</span>}</div>
          {!revision ? <div className={css.resultEmpty}><GraduationCap size={32}/><h3>在这里核对并修改成果</h3><p>生成后可查看时间线、资料冲突、逐页提纲与讲稿，并下载可编辑的Word和PPT</p>{running && <p role="status">原生医生助手正在执行任务…</p>}</div> : edit ? <div className={css.editor}>
            <label>标题<TextInput value={edit.title} onChange={e => setEdit({ ...edit, title: e.target.value })}/></label><label>摘要<TextArea rows={3} value={edit.summary} onChange={e => setEdit({ ...edit, summary: e.target.value })}/></label>
            <label>缺失与待核对 每行一项<TextArea rows={4} value={edit.missing.join('\n')} onChange={e => setEdit({ ...edit, missing: e.target.value.split('\n').filter(Boolean) })}/></label>
            {edit.slides.map((s, i) => <div className={css.slide} key={i}><label>第{i + 1}页标题<TextInput value={s.title} onChange={e => setEdit({ ...edit, slides: edit.slides.map((r, n) => n === i ? { ...r, title: e.target.value } : r) })}/></label><label>要点 每行一项<TextArea rows={4} value={s.bullets.join('\n')} onChange={e => setEdit({ ...edit, slides: edit.slides.map((r, n) => n === i ? { ...r, bullets: e.target.value.split('\n').filter(Boolean) } : r) })}/></label><label>讲稿<TextArea rows={5} value={s.notes} onChange={e => setEdit({ ...edit, slides: edit.slides.map((r, n) => n === i ? { ...r, notes: e.target.value } : r) })}/></label></div>)}
            <div className={css.actions}><FormButton disabled={busy} variant="primary" onClick={() => void run(async () => { if (!job) return; const saved = await request<Job>(`/jobs/${job.id}/save` + query(), { baseVersion: latest?.version, draft: edit }); acceptJob(saved); setEdit(null); })}>保存新版本</FormButton><FormButton disabled={busy} onClick={() => setEdit(null)}>取消修改</FormButton></div>
          </div> : <>
            <SegmentedControl<'facts' | 'slides' | 'review'> label="成果内容" value={tab} options={[{ id: 'facts', label: '事实与依据' }, { id: 'slides', label: '教学与讲稿' }, { id: 'review', label: '待复核' }]} change={setTab}/>
            <div className={css.resultBody}><h2>{revision.draft.title}</h2><p>{revision.draft.summary}</p>
              {tab === 'facts' && <><h3>病程时间线</h3>{revision.draft.timeline.map((t, i) => <article className={css.fact} key={i}><span className={css.date}>{t.date}</span><p>{t.event}</p><details><summary>查看原文依据</summary>{t.refs.map((r, n) => <blockquote key={n}>[{r.sourceId}] {r.quote}</blockquote>)}</details></article>)}<h3>资料冲突</h3>{revision.draft.conflicts.length ? revision.draft.conflicts.map((c, i) => <article className={css.fact} key={i}><p>{c.description}</p>{c.refs.map((r, n) => <blockquote key={n}>[{r.sourceId}] {r.quote}</blockquote>)}</article>) : <p className={css.muted}>本次整理未列出冲突，仍需核查原始资料</p>}</>}
              {tab === 'slides' && revision.draft.slides.map((s, i) => <article className={css.slide} key={i}><span className={css.eyebrow}>第{i + 1}页</span><h3>{s.title}</h3><ul>{s.bullets.map((b, n) => <li key={n}>{b}</li>)}</ul><details open><summary>逐页讲稿</summary><p>{s.notes}</p></details><small>来源：{s.sourceIds.map(id => `[${id}]`).join(' ') || '教学组织与讨论'}</small></article>)}
              {tab === 'review' && <><h3>缺失与待核对</h3><ul>{revision.draft.missing.map((m, i) => <li key={i}>{m}</li>)}</ul><h3>医务人员复核事项</h3><ul>{revision.draft.reviewNotes.map((m, i) => <li key={i}>{m}</li>)}</ul><p className={css.muted}>引文和结构校验不代替医学内容审核</p></>}
            </div>
            <div className={css.actions}><FormButton disabled={busy || running || revision.version !== latest?.version} onClick={() => setEdit(structuredClone(revision.draft))}>编辑内容</FormButton>{['docx', 'pptx', 'md'].map(format => <a key={format} className={css.download} href={`/doctor-workbench/jobs/${job!.id}/export${query(`&version=${revision.version}&format=${format}`)}`} download>下载{format === 'docx' ? 'Word' : format === 'pptx' ? 'PPT' : '文稿'}</a>)}</div>
          </>}
        </section>
      </div>
    </main>}
  </section>;
}
