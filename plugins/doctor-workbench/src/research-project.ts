export const projectStages = {
  application: '申报',
  kickoff: '开题',
  progress: '日常进展与讨论',
  midterm: '中期',
  closeout: '结题',
} as const;
export const projectEntryKinds = { progress: '工作进展', discussion: '讨论决定', change: '方案变更', result: '阶段成果' } as const;
export const projectStatuses = { planned: '待启动', ongoing: '进行中', complete: '已完成', blocked: '受阻' } as const;

export type ProjectStage = keyof typeof projectStages;
export type ProjectGoal = { id: string; text: string; revision: number };
export interface ProjectEntry {
  id: string;
  kind: keyof typeof projectEntryKinds;
  stage: ProjectStage;
  date: string;
  title: string;
  detail: string;
  goalId?: string;
  goalText?: string;
  goalRevision?: number;
  status?: keyof typeof projectStatuses;
}
export interface ProjectEvidence {
  jobId: string;
  version: number;
  title: string;
  sourceCount: number;
  references: { id: string; title: string; pmid?: string; doi?: string; url?: string }[];
}
export interface ProjectDraft {
  stage: ProjectStage;
  version: number;
  createdAt: string;
  text: string;
  appendix: string;
}
export interface ResearchProject {
  id: string;
  title: string;
  question: string;
  goals: ProjectGoal[];
  createdAt: string;
  updatedAt: string;
  version: number;
  entries: ProjectEntry[];
  evidence: ProjectEvidence[];
  drafts: ProjectDraft[];
  planHistory: { version: number; replacedAt: string; title: string; question: string; goals: ProjectGoal[] }[];
}

const stageIndex = (stage: ProjectStage) => Object.keys(projectStages).indexOf(stage);
const singleLine = (value: string) => value.replace(/\s+/g, ' ').trim();
const evidenceLabel = (item: ProjectEvidence, index: number) => `[文献${index + 1}] ${singleLine(item.title)}（报告 v${item.version}，${item.sourceCount} 条引用来源；任务 ${item.jobId}）`;
const pendingSections: Record<ProjectStage, readonly string[]> = {
  application: ['研究现状、意义与证据空白', '国内外政策方向', '已有研究基础', '拟议设计、技术路线与可行性'],
  kickoff: ['文献依据与研究假设', '研究对象、主要结局及测量时点', '研究设计、分析计划与技术路线', '分工、时间节点与可行性'],
  progress: ['下次讨论议题与待办'],
  midterm: ['进度偏差、风险与调整计划'],
  closeout: ['结果、局限与结题指标核对', '成果材料与后续问题'],
};

export function projectStageRecords(project: ResearchProject, stage: ProjectStage): ProjectEntry[] {
  return project.entries.filter(entry => stageIndex(entry.stage) <= stageIndex(stage))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function projectGoalRecord(entries: readonly ProjectEntry[], goal: ProjectGoal): ProjectEntry | undefined {
  return entries.reduce<ProjectEntry | undefined>((latest, entry) =>
    entry.goalId === goal.id && entry.goalRevision === goal.revision && entry.status && (!latest || latest.date <= entry.date)
      ? entry : latest, undefined);
}

export function buildProjectDraft(project: ResearchProject, stage: ProjectStage): string {
  const records = projectStageRecords(project, stage);
  const goals = project.goals.map(goal => {
    const latest = projectGoalRecord(records, goal);
    return `- ${goal.text} · ${latest?.status ? projectStatuses[latest.status] + '（' + latest.date + '，记录 ' + latest.id + '）' : '待核对进度'}`;
  });
  const entries = records.map(entry =>
    `### ${entry.date} · ${projectEntryKinds[entry.kind]} · ${entry.title}\n\n记录编号 ${entry.id}${entry.goalText ? ' · 对应指标 ' + entry.goalText : ''}\n\n${entry.detail}`);
  return [
    `# ${singleLine(project.title)} · ${projectStages[stage]}`,
    '## 研究问题\n\n' + project.question,
    '## 任务书指标\n\n' + goals.join('\n'),
    '## 阶段记录\n\n' + (entries.join('\n\n') || '暂无阶段记录。'),
    '## 已关联的文献报告\n\n' + (project.evidence.map((item, index) => '- ' + evidenceLabel(item, index)).join('\n') || '待补充文献调研报告。'),
    ...pendingSections[stage].map(title => '## ' + title + '\n\n待课题组补充或核对。'),
  ].join('\n\n') + '\n';
}

export function projectDraftAppendix(project: ResearchProject, stage: ProjectStage): string {
  const history = project.planHistory.map(plan => `- ${plan.replacedAt.slice(0, 10)} 更新前的任务书 v${plan.version} · ${singleLine(plan.title)}\n  - 研究问题 ${singleLine(plan.question)}\n${plan.goals.map(goal => '  - 指标 ' + goal.text).join('\n')}`);
  const records = projectStageRecords(project, stage).map(entry => `- ${entry.date} · ${projectEntryKinds[entry.kind]} · ${entry.title}（记录 ${entry.id}）`);
  const evidence = project.evidence.map((item, index) => '- ' + evidenceLabel(item, index) + '\n' +
    item.references.map(ref => '  - [' + ref.id + '] ' + singleLine(ref.title) +
      (ref.pmid ? ' · PMID ' + ref.pmid : '') + (ref.doi ? ' · DOI ' + ref.doi : '') +
      (ref.url ? ' · [原文入口](<' + ref.url + '>)' : '')).join('\n'));
  return [
    '## 保存时的课题记录',
    `课题编号 ${project.id} · 课题版本 v${project.version} · 阶段稿待课题组复核`,
    ...(history.length ? ['### 历史任务书\n\n' + history.join('\n')] : []),
    ...(records.length ? ['### 关联进展\n\n' + records.join('\n')] : []),
    ...(evidence.length ? ['### 关联文献及出处\n\n' + evidence.join('\n')] : []),
  ].join('\n\n') + '\n';
}
