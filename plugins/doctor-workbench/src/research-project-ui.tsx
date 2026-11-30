import React, { useEffect, useRef, useState } from 'react';
import { FormButton, FormSelect, SegmentedControl, TextArea, TextInput } from '../../_shared/ui/controls.tsx';
import { todayKey } from '../../_shared/ui/date-keys.ts';
import { ArrowRight, BookOpen, ChevronLeft, ClipboardList, FileText, Plus, RefreshCw } from '../../_shared/ui/icons.ts';
import { buildProjectDraft, projectEntryKinds, projectGoalRecord, projectStages, projectStatuses } from './research-project.ts';
import type { ProjectEvidence, ProjectStage, ResearchProject } from './research-project.ts';
import shell from './workbench.module.css';
import css from './research-project.module.css';

type GoalInput = { id?: string; text: string };
type EntryKind = keyof typeof projectEntryKinds;
type GoalStatus = keyof typeof projectStatuses;
type ProjectRequest = <T>(path?: string, payload?: unknown) => Promise<T>;
type ProjectSave = (path: string, payload: object, done?: () => void, baseVersion?: number) => void;

const stages = (Object.keys(projectStages) as ProjectStage[]).map(id => ({ id, label: projectStages[id] }));
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试';
const projectPath = (id: string) => '/projects/' + encodeURIComponent(id);
const query = (workspaceId: string) => new URLSearchParams({ workspaceId });
const dateLabel = (date: string) => date.slice(0, 10);

async function send<T>(workspaceId: string, path: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/doctor-workbench' + path + '?' + query(workspaceId), {
    credentials: 'same-origin', signal,
    ...(payload === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw Error(data?.error ?? '课题服务暂时不可用，请重试');
  return data as T;
}

function PlanForm({ project, busy, save, exit }: {
  project?: ResearchProject; busy: boolean;
  save(fields: { title: string; question: string; goals: GoalInput[]; confirmed: boolean; baseVersion?: number }): void;
  exit?: () => void;
}) {
  const [title, setTitle] = useState(project?.title ?? '');
  const [question, setQuestion] = useState(project?.question ?? '');
  const [goals, setGoals] = useState<GoalInput[]>(project?.goals ?? [{ text: '' }]);
  const [confirmed, setConfirmed] = useState(Boolean(project));
  const [baseVersion] = useState(project?.version);
  return <form className={css.form} onSubmit={event => {
    event.preventDefault();
    save({ title, question, goals: goals.filter(goal => goal.text.trim()), confirmed, baseVersion });
  }}>
    <label>课题名称<TextInput value={title} onChange={event => setTitle(event.target.value)} required maxLength={120} placeholder="填写课题名称" disabled={busy}/></label>
    <label>研究问题<TextArea value={question} onChange={event => setQuestion(event.target.value)} required maxLength={2000} rows={3} placeholder="写明研究对象、拟回答的问题和预期用途" disabled={busy}/></label>
    <fieldset className={css.goals}><legend>研究目标与考核指标</legend>
      {goals.map((goal, index) => <div key={goal.id ?? `new-${index}`} className={css.goalInput}>
        <TextInput aria-label={`目标 ${index + 1}`} maxLength={240} value={goal.text} placeholder="写明可核对的目标或交付物" disabled={busy} onChange={event => setGoals(rows => rows.map((row, at) => at === index ? { ...row, text: event.target.value } : row))}/>
        {goals.length > 1 && <FormButton type="button" aria-label={`移除目标 ${index + 1}`} disabled={busy || project?.entries.some(entry => entry.goalId === goal.id && goal.id !== undefined)} onClick={() => setGoals(rows => rows.filter((_, at) => at !== index))}>移除</FormButton>}
      </div>)}
      <FormButton type="button" disabled={busy || goals.length >= 20} onClick={() => setGoals(rows => [...rows, { text: '' }])}><Plus size={14} aria-hidden="true"/>添加目标</FormButton>
    </fieldset>
    {!project && <label className={shell.scopeConfirm}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={busy}/>我确认本课题仅使用公开或虚构资料</label>}
    <div className={css.actions}><FormButton type="submit" variant="primary" disabled={busy || !confirmed || !title.trim() || !question.trim() || !goals.some(goal => goal.text.trim())}>{project ? '保存任务书' : '创建课题'}</FormButton>
      {exit && <FormButton type="button" disabled={busy} onClick={exit}>取消</FormButton>}</div>
  </form>;
}

function EntryForm({ project, stage, busy, save, exit }: {
  project: ResearchProject; stage: ProjectStage; busy: boolean; save: ProjectSave; exit(): void;
}) {
  const [kind, setKind] = useState<EntryKind>('progress');
  const [entryStage, setStage] = useState(stage);
  const [date, setDate] = useState(todayKey);
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [goalId, setGoal] = useState('');
  const [status, setStatus] = useState<GoalStatus | ''>('');
  return <form className={css.form} onSubmit={event => {
    event.preventDefault();
    save('/entries', { kind, stage: entryStage, date, title, detail, ...(goalId ? { goalId, ...(status ? { status } : {}) } : {}) }, exit);
  }}>
    <div className={css.formGrid}>
      <label>记录类型<FormSelect disabled={busy} value={kind} onChange={event => setKind(event.target.value as EntryKind)}>{Object.entries(projectEntryKinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</FormSelect></label>
      <label>所属阶段<FormSelect disabled={busy} value={entryStage} onChange={event => setStage(event.target.value as ProjectStage)}>{stages.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</FormSelect></label>
      <label>记录日期<TextInput type="date" required value={date} onChange={event => setDate(event.target.value)} disabled={busy}/></label>
    </div>
    <label>记录标题<TextInput required maxLength={120} value={title} onChange={event => setTitle(event.target.value)} disabled={busy}/></label>
    <label>记录内容<TextArea required maxLength={4000} rows={3} value={detail} onChange={event => setDetail(event.target.value)} placeholder="记录进展、讨论结论或方案变更。需要跟进时可写明行动、负责人和日期。" disabled={busy}/></label>
    <div className={css.formGrid}>
      <label>关联目标<FormSelect disabled={busy} value={goalId} onChange={event => setGoal(event.target.value)}><option value="">暂不关联</option>{project.goals.map(goal => <option key={goal.id} value={goal.id}>{goal.text}</option>)}</FormSelect></label>
      {goalId && <label>目标状态<FormSelect disabled={busy} value={status} onChange={event => setStatus(event.target.value as GoalStatus | '')}><option value="">保持现有状态</option>{Object.entries(projectStatuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</FormSelect></label>}
    </div>
    <div className={css.actions}><FormButton type="submit" variant="primary" disabled={busy || !date || !title.trim() || !detail.trim()}>保存记录</FormButton><FormButton type="button" disabled={busy} onClick={exit}>取消</FormButton></div>
  </form>;
}

const evidenceKey = ({ jobId, version }: ProjectEvidence) => `${jobId}@${version}`;
function EvidenceForm({ project, busy, request, save, close }: {
  project: ResearchProject; busy: boolean; request: ProjectRequest; save: ProjectSave; close(): void;
}) {
  const [rows, setRows] = useState<ProjectEvidence[] | null>(null);
  const [choice, setChoice] = useState('');
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    void request<{ evidence: ProjectEvidence[] }>('/projects/evidence').then(({ evidence }) => {
      if (current) setRows(evidence);
    }).catch(error => { if (current) setError(message(error)); });
    return () => { current = false; };
  }, [attempt, request]);
  if (error) return <div className={css.actions}><p role="alert" className={css.error}>{error}</p><FormButton onClick={() => { setError(''); retry(count => count + 1); }}>重新读取</FormButton><FormButton onClick={close}>关闭</FormButton></div>;
  if (!rows) return <p role="status" className={css.muted}>正在读取工作区的文献成果…</p>;
  const available = rows.filter(evidence => !project.evidence.some(link => evidenceKey(link) === evidenceKey(evidence)));
  if (!available.length) return <div className={css.actions}><p className={css.muted}>当前工作区没有可关联的新增文献成果</p><FormButton onClick={close}>关闭</FormButton></div>;
  const selected = available.find(row => evidenceKey(row) === choice);
  return <form className={css.form} onSubmit={event => {
    event.preventDefault();
    if (selected) save('/evidence', { jobId: selected.jobId, version: selected.version }, close);
  }}>
    <label>选择文献成果<FormSelect value={choice} onChange={event => setChoice(event.target.value)} disabled={busy}><option value="">选择已保存的报告</option>{available.map(row => <option key={evidenceKey(row)} value={evidenceKey(row)}>{row.title} · v{row.version}</option>)}</FormSelect></label>
    <div className={css.actions}><FormButton type="submit" variant="primary" disabled={busy || !selected}>确认关联</FormButton><FormButton type="button" disabled={busy} onClick={close}>取消</FormButton></div>
  </form>;
}

function DraftForm({ project, stage, workspaceId, busy, save, write }: {
  project: ResearchProject; stage: ProjectStage; workspaceId: string; busy: boolean; save: ProjectSave;
  write(prompt: string): void;
}) {
  const versions = project.drafts.filter(draft => draft.stage === stage).slice().reverse();
  const latest = versions[0];
  const [draft, setDraft] = useState(latest?.text ?? '');
  const [baseline, setBaseline] = useState(latest?.text ?? '');
  const [replace, confirmReplace] = useState(false);
  const [pendingText, setPendingText] = useState('');
  function copyToEditor(text: string) {
    if (draft.trim() && draft !== baseline && draft !== text) {
      confirmReplace(true); setPendingText(text); return;
    }
    setDraft(text);
  }
  function exportUrl(version: number, format: string) {
    const params = query(workspaceId);
    params.set('stage', stage); params.set('version', String(version)); params.set('format', format);
    return '/doctor-workbench' + projectPath(project.id) + '/export?' + params;
  }
  const subject = projectStages[stage];
  return <section className={css.card} aria-label="阶段文稿">
    <header className={css.sectionHeading}><div><h3>{subject}文稿</h3><p className={css.muted}>依据任务书、关联文献和累计记录起草，保存后保留版本。</p></div><FileText size={19} aria-hidden="true"/></header>
    <div className={css.actions}><FormButton disabled={busy} onClick={() => copyToEditor(buildProjectDraft(project, stage))}>按课题记录起草</FormButton>
      <FormButton disabled={busy} onClick={() => {
        const context = buildProjectDraft(project, stage);
        const included = context.slice(0, 5800);
        const citations = project.evidence.flatMap((evidence, index) => evidence.references.map(ref =>
          `[文献${index + 1} · ${ref.id}] ${ref.title}${ref.doi ? ' · DOI ' + ref.doi : ''}${ref.pmid ? ' · PMID ' + ref.pmid : ''}`));
        const evidenceSummary = citations.join('\n').slice(0, 1400);
        write(`请把下列课题资料整理成可编辑、供研究者复核的${subject}文稿。按本阶段需求组织章节，区分文献依据、项目组记录和待核问题。保留引用。只有书目信息的来源仅列为核读线索。没有材料支持的内容标为待核对。只输出文稿。\n\n${included}${included.length < context.length ? '\n\n［课题材料较长，当前附节选］' : ''}${evidenceSummary ? '\n\n书目线索（节选）\n' + evidenceSummary : ''}`);
      }}>交给医生助手润色<ArrowRight size={14} aria-hidden="true"/></FormButton></div>
    <p className={css.muted}>也可打开医生对话，润色后将复核稿粘贴回本页保存。</p>
    {replace && <div className={css.actions} role="status"><p>当前文稿有未保存的修改</p><FormButton disabled={busy} onClick={() => { setDraft(pendingText); confirmReplace(false); }}>替换编辑区</FormButton><FormButton disabled={busy} onClick={() => confirmReplace(false)}>保留修改</FormButton></div>}
    <form className={css.form} onSubmit={event => {
      event.preventDefault(); save('/drafts', { stage, text: draft }, () => setBaseline(draft));
    }}>
      <label>编辑{subject}文稿<TextArea aria-label="编辑阶段文稿" className={css.draftInput} maxLength={50000} rows={10} value={draft} onChange={event => setDraft(event.target.value)} placeholder="按课题记录起草，或粘贴已经复核的文稿" disabled={busy}/></label>
      <div className={css.actions}><FormButton type="submit" variant="primary" disabled={busy || !draft.trim() || draft === latest?.text}>保存新版本</FormButton></div>
    </form>
    {versions.length > 0 && <div className={css.history}><h4>已保存版本</h4><ul>{versions.map(version => <li key={version.version}>
      <span>v{version.version}<small>{dateLabel(version.createdAt)}</small></span>
      <div className={css.actions}><FormButton disabled={busy} onClick={() => copyToEditor(version.text)}>载入编辑</FormButton><a href={exportUrl(version.version, 'docx')} download>下载 Word</a><a href={exportUrl(version.version, 'md')} download>下载 Markdown</a></div>
    </li>)}</ul></div>}
  </section>;
}

function ProjectDetail({ project, workspaceId, busy, request, save, onLiterature, onWriting, openEvidence }: {
  project: ResearchProject; workspaceId: string; busy: boolean; request: ProjectRequest; save: ProjectSave;
  onLiterature(): void; onWriting(prompt: string): void; openEvidence(jobId: string): void;
}) {
  const [stage, setStage] = useState<ProjectStage>('application');
  const [editing, editPlan] = useState(false);
  const [recording, recordEntry] = useState(false);
  const [linking, linkEvidence] = useState(false);
  const entries = project.entries.slice().reverse().sort((a, b) => b.date.localeCompare(a.date));
  return <article className={css.project} aria-label="课题详情">
    <header className={css.projectHeading}><h2>{project.title}</h2><p>{project.question}</p></header>
    <section className={css.card} aria-label="课题任务书">
      <header className={css.sectionHeading}><h3>课题任务书</h3>{!editing && <FormButton disabled={busy} onClick={() => editPlan(true)}>编辑任务书</FormButton>}</header>
      {editing ? <PlanForm project={project} busy={busy} save={({ title, question, goals, baseVersion }) => save('/plan', { title, question, goals }, () => editPlan(false), baseVersion)} exit={() => editPlan(false)}/> :
        <ul className={css.goalList}>{project.goals.map(goal => {
          const status = projectGoalRecord(project.entries, goal)?.status;
          return <li key={goal.id}><span>{goal.text}</span><span className={css.pill}>{status ? projectStatuses[status] : '待跟踪'}</span></li>;
        })}</ul>}
      {project.planHistory.length > 0 && <details className={css.history}><summary>历史任务书</summary><ul>{project.planHistory.slice().reverse().map(plan => <li key={plan.version}>
        <div><h4>{plan.title}</h4><p>{plan.question}</p><p>{plan.goals.map(goal => goal.text).join(' · ')}</p></div><small>v{plan.version} · {dateLabel(plan.replacedAt)}</small>
      </li>)}</ul></details>}
    </section>
    <section className={css.card} aria-label="进展与讨论">
      <header className={css.sectionHeading}><h3>进展与讨论</h3>{!recording && <FormButton variant="primary" disabled={busy} onClick={() => recordEntry(true)}><Plus size={14} aria-hidden="true"/>新增记录</FormButton>}</header>
      {recording && <EntryForm project={project} stage={stage === 'application' ? 'progress' : stage} busy={busy} save={save} exit={() => recordEntry(false)}/>}
      {entries.length > 0 ? <ol className={css.timeline}>{entries.map(entry => <li key={entry.id}>
        <div className={css.entryMeta}><time dateTime={entry.date}>{entry.date}</time><span>{projectStages[entry.stage]}</span><span className={css.pill}>{projectEntryKinds[entry.kind]}</span>{entry.status && <span>{projectStatuses[entry.status]}</span>}</div>
        <h4>{entry.title}</h4><p>{entry.detail}</p>{entry.goalText && <small>记录时对应指标 · {entry.goalText}</small>}
      </li>)}</ol> : !recording && <p className={css.muted}>把日常进展、讨论决定、方案变更和成果记在同一课题下。</p>}
    </section>
    <section className={css.card} aria-label="课题文献">
      <header className={css.sectionHeading}><div><h3>课题文献</h3><p className={css.muted}>关联已保存的文献报告及其对应版本。</p></div><BookOpen size={19} aria-hidden="true"/></header>
      <div className={css.actions}><FormButton disabled={busy} onClick={onLiterature}>检索解读文献<ArrowRight size={14} aria-hidden="true"/></FormButton>
        {!linking && <FormButton disabled={busy} onClick={() => linkEvidence(true)}>关联已有文献成果</FormButton>}</div>
      {linking && <EvidenceForm project={project} busy={busy} request={request} save={save} close={() => linkEvidence(false)}/>}
      {project.evidence.length > 0 && <ul className={css.goalList}>{project.evidence.map(evidence => {
        const params = query(workspaceId);
        params.set('version', String(evidence.version)); params.set('format', 'docx');
        return <li key={evidenceKey(evidence)} className={css.evidenceRow}><div><span>{evidence.title}</span><small>v{evidence.version} · {evidence.sourceCount} 份来源</small></div><div className={css.actions}>
          <FormButton disabled={busy} onClick={() => openEvidence(evidence.jobId)}>打开文献任务</FormButton><a href={'/doctor-workbench/jobs/' + encodeURIComponent(evidence.jobId) + '/export?' + params} download>下载关联版本</a>
        </div></li>;
      })}</ul>}
    </section>
    <section className={css.stages} aria-label="科研阶段">
      <h3>阶段文稿</h3><SegmentedControl<ProjectStage> label="选择科研阶段" value={stage} options={stages} change={setStage} disabled={busy} className={css.stagePicker}/>
      {stages.map(({ id }) => <div key={id} hidden={id !== stage}><DraftForm project={project} stage={id} workspaceId={workspaceId} busy={busy} save={save} write={onWriting}/></div>)}
    </section>
  </article>;
}

export function ResearchProjectPage({ workspaceId, workspaceTitle, onExit, onLiterature, onWriting, openEvidence }: {
  workspaceId: string; workspaceTitle: string; onExit(): void; onLiterature(draft: string): Promise<void>;
  onWriting(draft: string): Promise<void>; openEvidence(jobId: string): Promise<void>;
}) {
  const lifetime = useRef<AbortController>(null);
  const [projects, setProjects] = useState<ResearchProject[] | null>(null);
  const [selectedId, select] = useState('');
  const [creating, create] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const selected = projects?.find(project => project.id === selectedId);
  const request = React.useCallback<ProjectRequest>((path = '/projects', payload) => send(workspaceId, path, payload, lifetime.current?.signal), [workspaceId]);
  const read = React.useCallback(async () => {
    const signal = lifetime.current?.signal;
    setLoading(true); setError(''); setStatus('');
    try {
      const { projects } = await request<{ projects: ResearchProject[] }>();
      if (signal?.aborted) return;
      setProjects(projects);
      select(id => projects.some(project => project.id === id) ? id : projects[0]?.id ?? '');
    } catch (error) { if (!signal?.aborted) setError(message(error)); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [request]);
  useEffect(() => {
    const abort = new AbortController();
    lifetime.current = abort;
    void read();
    return () => abort.abort();
  }, [read]);
  async function run(action: () => Promise<void>) {
    const signal = lifetime.current?.signal;
    setBusy(true); setError(''); setStatus('');
    try { await action(); }
    catch (error) { if (!signal?.aborted) setError(message(error)); }
    finally { if (!signal?.aborted) setBusy(false); }
  }
  function accept(project: ResearchProject) {
    setProjects(rows => [project, ...(rows ?? []).filter(row => row.id !== project.id)]);
    select(project.id); create(false); setStatus('已保存');
  }
  const save: ProjectSave = (path, payload, done, baseVersion) => {
    if (!selected) return;
    void run(async () => {
      const project = await request<ResearchProject>(projectPath(selected.id) + path, { ...payload, baseVersion: baseVersion ?? selected.version });
      accept(project); done?.();
    });
  };
  return <section className={`${shell.workbench} ${css.page}`} aria-label="医学科研项目">
    <header className={shell.header}><div className={shell.identity}><span className={shell.identityIcon}><ClipboardList size={21} aria-hidden="true"/></span><div><h1>医学科研项目</h1><p>{workspaceTitle}</p></div></div><FormButton disabled={busy} onClick={onExit}><ChevronLeft size={15} aria-hidden="true"/>返回医生工作台</FormButton></header>
    <main className={`${shell.main} ${css.main}`}>
      {error && <div className={css.notice}><p role="alert" className={css.error}>{error}</p><FormButton aria-label="重新读取课题" disabled={busy || loading} onClick={() => void read()}><RefreshCw size={14} aria-hidden="true"/>重新读取</FormButton></div>}
      {loading && <p role="status" className={css.muted}>正在读取课题…</p>}
      {status && <p role="status" className={css.status}>{status}</p>}
      <div className={css.layout}>
        <aside className={css.sidebar} aria-label="课题列表"><div className={css.sectionHeading}><h2>课题列表</h2><FormButton disabled={busy || loading || creating || projects === null} onClick={() => { create(true); setError(''); setStatus(''); }}><Plus size={15} aria-hidden="true"/>新建</FormButton></div>
          {projects && projects.length > 0 && <div className={css.projectList}>{projects.map(project => <button key={project.id} type="button" aria-pressed={selectedId === project.id && !creating} disabled={busy} onClick={() => { select(project.id); create(false); setError(''); setStatus(''); }}><span>{project.title}</span><small>{dateLabel(project.updatedAt)} 更新</small></button>)}</div>}
          <p className={css.muted}>仅使用公开或虚构资料</p>
        </aside>
        <div className={css.content}>
          {creating ? <section className={css.card} aria-label="新建课题"><header className={css.sectionHeading}><h2>新建课题</h2></header><PlanForm busy={busy || loading} save={({ title, question, goals, confirmed }) => void run(async () => accept(await request('/projects', { title, question, goals: goals.map(goal => goal.text), confirmed })))} exit={() => create(false)}/></section> :
            selected ? <ProjectDetail key={selected.id} project={selected} workspaceId={workspaceId} busy={busy || loading} request={request} save={save} openEvidence={id => void run(() => openEvidence(id))}
              onLiterature={() => void run(() => onLiterature(`请围绕课题「${selected.title}」完成循证调研。研究问题：${selected.question}\n请核对文献、试验登记和来源版本，形成可回查的文献报告。`))}
              onWriting={prompt => void run(() => onWriting(prompt))}/> : !loading && !error && <section className={css.card} aria-label="暂无课题"><h2>开始一个课题</h2><p className={css.muted}>先填写研究问题和目标，再跟踪申报、开题、日常进展、中期和结题。</p><div className={css.actions}><FormButton variant="primary" onClick={() => create(true)}><Plus size={15} aria-hidden="true"/>新建课题</FormButton></div></section>}
        </div>
      </div>
    </main>
  </section>;
}
