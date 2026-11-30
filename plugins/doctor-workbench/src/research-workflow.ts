import { coverageStatus } from './research-coverage.ts';
import { canResumeLiteratureEditorial, verifiedPublicLink } from './research-intent.ts';
import { gapFieldBaseline, researchFieldKey, researchGapTargets, type ResearchGapTarget } from './research-gap.ts';
import { trialMaterialLabels, type EvidenceRef, type Job } from './types.ts';

export const sopStages = ['任务定性', '检索设计与执行', '原文核验与逐篇筛选', '证据质量评价', '跨研究一致性核查', '结构化写作', '引用与导出'] as const;

export const researchWorkflowActions = {
  resume: { label: '按检查点继续', prompt: '请继续按七步流程完成这份循证调研报告，从已保存的环节接着做。' },
  acquire: { label: '补取原始材料', prompt: '请补取全文和试验原始材料并更新报告，保留原版本。' },
  revise: { label: '按已有证据另存', prompt: '请按已有证据补齐逐问表并另存。' },
} as const;

export function matchesResearchSnapshot(job: Job): boolean {
  const snapshot = job.researchSop?.sourceSnapshot;
  return snapshot?.length === job.sources.length &&
    snapshot.every(({ id, sha256 }, index) => id === job.sources[index]?.id && sha256 === job.sources[index]?.sha256);
}

export function savedResearchReceipt(job: Job | null) {
  const release = job?.researchSop?.release;
  const revision = job?.briefRevisions?.at(-1);
  if (!job || job.kind !== 'literature' || job.activeNative === false || !release || !revision || release.version !== revision.version ||
    !release.formats.includes('docx')) return;
  const thisTurn = Boolean(job.pendingTurnId && job.pendingTurnId === revision.turnId);
  const state = revision.researchEditorialIssue || !revision.researchEditorial ? '可核查底稿' : '文献报告';
  const query = new URLSearchParams({ workspaceId: job.workspaceId, version: String(release.version), format: 'docx' });
  return { text: `${thisTurn ? '本轮已保存' : '最近保存'} v${release.version} · ${state}`,
    wordUrl: '/doctor-workbench/jobs/' + encodeURIComponent(job.id) + '/export?' + query };
}

export function canReviseResearchSnapshot(job: Job): boolean {
  const sop = job.researchSop;
  return Boolean(sop?.screening && sop.quality && sop.comparisons && sop.stages.length >= 5 && matchesResearchSnapshot(job));
}

export type ResearchGap = {
  title: string;
  detail?: string;
  status: string;
  sourceIds: string[];
  url?: string;
  refs?: EvidenceRef[];
  target?: ResearchGapTarget;
};

export function researchWorkflow(job: Job) {
  const sop = job.researchSop;
  const saved = new Map(sop?.stages.map(stage => [stage.step, stage]));
  const stages = sopStages.map((name, index) => ({ name, step: index + 1, record: saved.get(index + 1) }));
  const next = stages.find(stage => !stage.record);
  const completed = stages.filter(stage => stage.record).length;
  const screening = sop?.screening ?? sop?.preliminaryScreening;
  const screeningCounts = screening && (['纳入', '排除', '待定', '登记背景'] as const).map(decision =>
    ({ decision, count: screening.filter(row => row.decision === decision).length }));
  const snapshotChanged = Boolean(sop?.sourceSnapshot && !matchesResearchSnapshot(job));
  const sources = new Map(job.sources.map(source => [source.id, source]));
  const targets = researchGapTargets(job);
  const evidence: ResearchGap[] = [];
  const materials: ResearchGap[] = [];
  for (const target of targets) {
    if (target.kind !== 'field' || !target.trial) continue;
    const field = gapFieldBaseline(sop?.coverage, target)?.field;
    if (field) evidence.push({ title: target.title, status: field.status, detail: field.needed, sourceIds: target.sourceIds, target });
  }
  for (const row of sop?.coverage ?? []) {
    if (row.fields?.length) {
      for (const field of row.fields) {
        if (field.status === '已核对') continue;
        const target = targets.find(item => item.kind === 'field' && item.fieldKey === researchFieldKey(row.question, field.label));
        if (target?.kind === 'field' && target.trial) continue;
        const destination = field.status === '待补原始材料' ? materials : evidence;
        const title = field.label.includes(row.question) ? field.label : `${row.question} · ${field.label}`;
        destination.push({ title, status: field.status, detail: field.needed,
          sourceIds: [...new Set(field.refs.map(ref => ref.sourceId))], refs: field.refs,
          target });
      }
    } else {
      const status = coverageStatus(row);
      if (status === '完整回答') continue;
      const destination = status === '缺少原始材料' ? materials : evidence;
      destination.push({ title: row.question, status, detail: row.boundary,
        sourceIds: [...new Set(row.refs.map(ref => ref.sourceId))], refs: row.refs });
    }
  }
  for (const target of sop?.fullTextTargets ?? []) {
    const paper = sources.get(target.paperSourceId);
    if (!paper) continue;
    const attempt = job.fullTextAttempts?.find(row => row.paperSourceId === paper.id);
    const hasArticle = paper.acquired === 'fulltext' || job.sources.some(source =>
      source.literatureDocument?.paperSourceId === paper.id && source.literatureDocument.part === 'article');
    const url = verifiedPublicLink(attempt?.publisherUrl) ?? verifiedPublicLink(paper.url);
    if (!hasArticle) materials.push({ title: paper.name, status: attempt?.status === '取得正文' ? '正文待核对' : attempt?.status ?? '待补取正文',
      detail: target.fields.join('、'), sourceIds: [paper.id], url,
      target: targets.find(item => item.kind === 'paper' && item.paperSourceId === paper.id && item.part === 'article') });
    for (const item of attempt?.supplements ?? []) {
      if (item.status !== '已取得') materials.push({ title: `${paper.name} · ${item.name}`, status: item.status, detail: item.detail, sourceIds: [paper.id], url,
        target: targets.find(candidate => candidate.kind === 'paper' && candidate.paperSourceId === paper.id && candidate.part === 'supplement' && candidate.name === item.name) });
    }
  }
  for (const attempt of job.trialMaterialAttempts ?? []) {
    for (const entry of attempt.entries) {
      if (entry.status === '已取得') continue;
      if (job.sources.some(source => source.trialMaterial?.nctId === attempt.nctId && source.trialMaterial.part === entry.part)) continue;
      materials.push({ title: `${attempt.nctId} · ${trialMaterialLabels[entry.part]}`, status: entry.status, detail: entry.detail,
        sourceIds: [], url: verifiedPublicLink(entry.url),
        target: targets.find(item => item.kind === 'trial' && item.nctId === attempt.nctId && item.part === entry.part) });
    }
  }
  for (const guideline of sop?.guidelineComparison ?? []) {
    if (guideline.status === '已核对相关原文') continue;
    materials.push({ title: guideline.name, status: guideline.status, detail: guideline.location,
      sourceIds: [...new Set(guideline.refs.map(ref => ref.sourceId))], url: verifiedPublicLink(guideline.url), refs: guideline.refs,
      target: targets.find(item => item.kind === 'guideline' && item.url === verifiedPublicLink(guideline.url) && item.location === guideline.location) });
  }

  const actions: (keyof typeof researchWorkflowActions)[] = [];
  if (sop && job.native && job.materialScope === 'public') {
    if (snapshotChanged) actions.push('acquire');
    else if (!sop.release && next) actions.push('resume');
    else if (sop.release) {
      if (canResumeLiteratureEditorial(job)) actions.push('resume');
      if (sop.sourceSnapshot && materials.length) actions.push('acquire');
      if (canReviseResearchSnapshot(job)) actions.push('revise');
    }
  }

  return { stages, next, completed, screeningCounts, evidence, materials, actions, snapshotChanged };
}
