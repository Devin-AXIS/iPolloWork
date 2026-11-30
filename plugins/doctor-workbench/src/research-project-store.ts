import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanText } from './materials.ts';
import { writeWorkbenchFile } from './workbench-file.ts';
import { verifiedPublicLink } from './research-intent.ts';
import { projectDraftAppendix, projectEntryKinds, projectStages, projectStatuses } from './research-project.ts';
import type { ProjectDraft, ProjectEntry, ProjectEvidence, ProjectGoal, ProjectStage, ResearchProject } from './research-project.ts';
import type { WorkbenchStore } from './store.ts';
import type { Job, BriefRevision, EvidenceRef, Source } from './types.ts';

type Input = Record<string, unknown>;
type StoredProject = ResearchProject & { workspaceId: string };
export const projectIdPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const idPattern = new RegExp('^' + projectIdPattern + '$');

function field(value: unknown, label: string, limit: number, multiline = false): string {
  const text = typeof value === 'string' ? cleanText(value) : '';
  if (!text || text.length > limit || (!multiline && text.includes('\n'))) throw Error(`${label}需填写且限 ${limit} 字`);
  return text;
}
function key<T extends object>(value: unknown, choices: T, label: string): keyof T & string {
  if (typeof value !== 'string' || !Object.hasOwn(choices, value)) throw Error(`${label}无效`);
  return value as keyof T & string;
}
export const readProjectStage = (value: unknown): ProjectStage => key(value, projectStages, '科研阶段');
function goals(value: unknown): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) throw Error('请填写 1 到 20 条任务书指标');
  return value;
}
function uniqueGoals(items: ProjectGoal[]): ProjectGoal[] {
  if (new Set(items.map(item => item.id)).size !== items.length || new Set(items.map(item => item.text)).size !== items.length) throw Error('任务书指标有重复');
  return items;
}
function plan(input: Input) {
  return { title: field(input.title, '课题名称', 120), question: field(input.question, '研究问题', 2000, true) };
}
function dateField(value: unknown): string {
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00Z') : null;
  if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw Error('请选择有效的记录日期');
  return value as string;
}
function evidenceBase(job: Job, revision: BriefRevision): Pick<ProjectEvidence, 'jobId' | 'version' | 'title'> {
  return { jobId: job.id, version: revision.version, title: revision.draft.title };
}
function sourceReference(source: Source): ProjectEvidence['references'][number] {
  const url = verifiedPublicLink(source.url);
  return { id: source.id, title: source.name, ...(source.research?.pmid ? { pmid: source.research.pmid } : {}),
    ...(source.research?.doi ? { doi: source.research.doi } : {}), ...(url ? { url } : {}) };
}
function references(citations: EvidenceRef[], sources: Source[]) {
  const cited = new Set(citations.map(ref => ref.sourceId));
  return sources.filter(source => cited.has(source.id)).map(sourceReference);
}

export class ResearchProjectStore {
  constructor(private readonly workbench: WorkbenchStore) {}

  private async file(workspaceId: string, id: string): Promise<string> {
    if (!idPattern.test(id)) throw Error('课题编号无效');
    return join(await this.workbench.root(workspaceId, 'projects'), id + '.json');
  }
  async get(workspaceId: string, id: string): Promise<StoredProject> {
    const file = await this.file(workspaceId, id);
    try {
      if (!(await lstat(file)).isFile()) throw Error('课题记录需为普通文件');
      const project = JSON.parse(await readFile(file, 'utf8')) as StoredProject;
      if (project.id !== id || project.workspaceId !== workspaceId || !Array.isArray(project.goals) ||
          !Array.isArray(project.entries) || !Array.isArray(project.evidence) || !Array.isArray(project.drafts) ||
          !Array.isArray(project.planHistory)) throw Error('课题记录不完整');
      return project;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('当前工作区未找到此课题');
      throw error;
    }
  }
  async list(workspaceId: string): Promise<ResearchProject[]> {
    const files = await readdir(await this.workbench.root(workspaceId, 'projects'), { withFileTypes: true });
    const projects = await Promise.all(files.filter(file => file.isFile() && file.name.endsWith('.json') && idPattern.test(file.name.slice(0, -5)))
      .map(file => this.get(workspaceId, file.name.slice(0, -5))));
    return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  private async save(project: StoredProject): Promise<void> {
    const path = await this.file(project.workspaceId, project.id);
    await writeWorkbenchFile(path, JSON.stringify(project, null, 2));
  }
  async create(workspaceId: string, input: Input): Promise<ResearchProject> {
    if (input.confirmed !== true) throw Error('请先确认仅使用公开或虚构的科研资料');
    const now = new Date().toISOString();
    const project: StoredProject = { id: randomUUID(), workspaceId, ...plan(input), createdAt: now, updatedAt: now, version: 1,
      goals: uniqueGoals(goals(input.goals).map(value => ({ id: randomUUID(), text: field(value, '任务书指标', 240), revision: 1 }))),
      entries: [], evidence: [], drafts: [], planHistory: [] };
    await this.save(project);
    return project;
  }
  private async change(workspaceId: string, id: string, input: Input, update: (project: StoredProject) => boolean | void | Promise<boolean | void>) {
    return this.workbench.exclusive(`project:${workspaceId}/${id}`, async () => {
      const project = await this.get(workspaceId, id);
      if (input.baseVersion !== project.version) throw Error('课题已有新版本，请重新读取后再保存');
      if (await update(project) === false) return project;
      project.version++;
      project.updatedAt = new Date().toISOString();
      await this.save(project);
      return project;
    });
  }
  updatePlan(workspaceId: string, id: string, input: Input) {
    return this.change(workspaceId, id, input, project => {
      const next = plan(input);
      const nextGoals = uniqueGoals(goals(input.goals).map(value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('任务书指标格式无效');
        const row = value as Input;
        const existing = project.goals.find(goal => goal.id === row.id);
        if (row.id !== undefined && !existing) throw Error('任务书指标已变更，请重新读取课题');
        const text = field(row.text, '任务书指标', 240);
        return { id: existing?.id ?? randomUUID(), text, revision: existing ? existing.revision + Number(existing.text !== text) : 1 };
      }));
      if (project.entries.some(entry => entry.goalId && !nextGoals.some(goal => goal.id === entry.goalId))) throw Error('已关联进展的指标须保留，可更新描述并登记变更原因');
      if (project.title === next.title && project.question === next.question && JSON.stringify(project.goals) === JSON.stringify(nextGoals)) return false;
      project.planHistory.push({ title: project.title, question: project.question, goals: project.goals, version: project.version, replacedAt: new Date().toISOString() });
      Object.assign(project, next, { goals: nextGoals });
    });
  }
  addEntry(workspaceId: string, id: string, input: Input) {
    return this.change(workspaceId, id, input, project => {
      const goal = project.goals.find(item => item.id === input.goalId);
      if ((input.goalId !== undefined || input.status !== undefined) && !goal) throw Error('请选择有效的任务书指标');
      const entry: ProjectEntry = {
        id: randomUUID(), kind: key(input.kind, projectEntryKinds, '记录类型'), stage: readProjectStage(input.stage), date: dateField(input.date),
        title: field(input.title, '记录标题', 120), detail: field(input.detail, '记录内容', 4000, true),
        ...(goal ? { goalId: goal.id, goalText: goal.text, goalRevision: goal.revision } : {}),
        ...(input.status !== undefined ? { status: key(input.status, projectStatuses, '指标状态') } : {}),
      };
      project.entries.push(entry);
    });
  }
  async evidenceOptions(workspaceId: string): Promise<ProjectEvidence[]> {
    const jobs = await this.workbench.list(workspaceId);
    const options: ProjectEvidence[] = [];
    for (const job of jobs) {
      const revision = job.kind === 'literature' ? job.briefRevisions?.at(-1) : undefined;
      if (!revision) continue;
      try {
        const evidence = await this.evidence(workspaceId, job, revision);
        if (evidence.sourceCount) options.push({ ...evidence, references: [] });
      } catch { /* Incomplete report artifacts are unavailable for linking. */ }
    }
    return options;
  }
  private async evidence(workspaceId: string, job: Job, revision: BriefRevision): Promise<ProjectEvidence> {
    const bytes = await this.workbench.artifact(workspaceId, job.id, revision.version, 'json');
    const snapshot = JSON.parse(bytes.toString('utf8')) as { artifactVersion: number; sources: Source[]; citations: EvidenceRef[] };
    if (snapshot.artifactVersion !== revision.version || !Array.isArray(snapshot.citations) || !Array.isArray(snapshot.sources)) throw Error('文献报告依据档案不完整');
    const refs = references(snapshot.citations, snapshot.sources);
    return { ...evidenceBase(job, revision), references: refs, sourceCount: refs.length };
  }
  linkEvidence(workspaceId: string, id: string, input: Input) {
    return this.change(workspaceId, id, input, async project => {
      const jobId = field(input.jobId, '文献任务', 36);
      if (!idPattern.test(jobId)) throw Error('文献任务编号无效');
      const job = await this.workbench.get(workspaceId, jobId);
      const revision = job.kind === 'literature' ? job.briefRevisions?.find(rev => rev.version === input.version) : undefined;
      if (!revision) throw Error('当前工作区未找到已保存的文献报告版本');
      if (project.evidence.some(item => item.jobId === jobId && item.version === revision.version)) return false;
      const evidence = await this.evidence(workspaceId, job, revision);
      if (!evidence.sourceCount) throw Error('文献报告没有可关联的原文引用');
      project.evidence.push(evidence);
    });
  }
  addDraft(workspaceId: string, id: string, input: Input) {
    return this.change(workspaceId, id, input, project => {
      const stage = readProjectStage(input.stage);
      const text = field(input.text, '阶段草稿', 50000, true);
      const version = project.drafts.filter(draft => draft.stage === stage).length + 1;
      const draft: ProjectDraft = { stage, version, text, createdAt: new Date().toISOString(), appendix: projectDraftAppendix(project, stage) };
      project.drafts.push(draft);
    });
  }
}
