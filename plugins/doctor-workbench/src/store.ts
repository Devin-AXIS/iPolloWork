import { unzipSync, strFromU8 } from 'fflate';
import type { ResearchSop } from './research-sop.ts';
import { mkdir, readFile, readdir, lstat, realpath } from 'node:fs/promises';
import { join, relative, isAbsolute, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateDraft } from './draft.ts';
import { hasLegacyPresentationTheme, presentation, renderArtifacts } from './exports.ts';
import { validateBrief } from './briefs.ts';
import { renderBriefArtifacts } from './brief-exports.ts';
import { hfpefGuidelineCorrection } from './hfpef-guidelines.ts';
import { isChinaConsensus } from './research-guidelines.ts';
import { isSummitChinaLabel } from './summit-label.ts';
import { isSublobarOriginal, sublobarTrialDocuments } from './sublobar-trial-materials.ts';
import { summitCorrection } from './hfpef-depth.ts';
import { writingEvidenceSnapshot } from './research-writing.ts';
import type { WritingAudit } from './research-writing.ts';
import { validateResearchEditorial } from './research-editorial.ts';
import type { ResearchEditorial } from './research-editorial.ts';
import { hfpefTopic } from './hfpef-synthesis.ts';
import { sameResearchSource } from './research.ts';
import { numericProvenance } from './research-outcomes.ts';
import { researchReadingRefs, verifiedReadingNumbers } from './research-reading.ts';
import { qualityEvidenceRefs, verifiedQualityNumbers } from './research-quality.ts';
import { evidenceRef } from './source-evidence.ts';
import { researchReportFormats } from './research-formats.ts';
import { ckdRegulatoryReports, isCkdRegulatorySource } from './ckd-regulatory.ts';
import { isSummitAssessment, summitAssessment } from './summit-hospitalization.ts';
import { activeLiteratureIntent, firstLiteratureQuestion, literatureIntent, sameLiteratureQuestion, selectedResearchReport } from './research-intent.ts';
import { literatureOpeningHeading, literatureReportTitle, preserveReportPopulation } from './report-presentation.ts';
import { literatureReportDeliverable, type LiteratureReportLayout } from './research-entry.ts';
import { researchLayoutSections } from './research-layout.ts';
import { matchesResearchSnapshot } from './research-workflow.ts';
import { applyResearchGapField, previewReadyToCommit } from './research-gap-preview.ts';
import { writeWorkbenchFile } from './workbench-file.ts';
import { revisionCount, isBriefKind } from './types.ts';
import type { BriefDraft, Job, Workspace, TaskKind, Revision, Source, FullTextAttempt, TrialMaterialAttempt } from './types.ts';

interface FullTextBatch {
  attempt: FullTextAttempt; turn?: number;
  supplements?: { name: string; detail: string; documents: Omit<Source, 'id'>[] }[];
}
interface TrialMaterialBatch { attempt: TrialMaterialAttempt; turn?: number; }
interface ResearchEditorialResult { editorial?: ResearchEditorial; editorialIssue?: string; }
interface ResearchLayoutTurn extends ResearchEditorialResult { nativeTurn?: number; pendingTurnId?: string; }
interface ResearchRelease extends ResearchLayoutTurn { sourceSnapshot: ResearchSop['sourceSnapshot']; stage: ResearchSop['stages'][number]; }

function verifyResearchEvidence(job: Job, sop: ResearchSop): void {
  const coverage = (sop.coverage ?? []).filter(item => item.status);
  const fields = coverage.flatMap(row => row.fields ?? []);
  const quality = sop.quality ?? [];
  const refs = [...coverage.flatMap(item => item.refs), ...fields.flatMap(field => field.refs), ...quality.flatMap(qualityEvidenceRefs),
    ...(sop.guidelineComparison ?? []).flatMap(item => item.refs), ...researchReadingRefs(sop.reading)];
  for (const ref of refs) {
    const source = job.sources.find(item => item.id === ref.sourceId);
    const found = source && evidenceRef(source, ref.quote)?.location;
    if (!source || ref.location?.snapshotSha256 !== source.sha256 || !found || found.blockId !== ref.location.blockId ||
      found.anchor !== ref.location.anchor || found.page !== ref.location.page) {
      throw Error('报告要点、结局、质量初评或时间线的原文定位有变化，须在当前任务重新核对');
    }
  }
  if (coverage.some(row => row.answer && (!row.refs.length || !numericProvenance(row.answer, row.refs) || !numericProvenance(row.boundary, row.refs)))) {
    throw Error('结局表中的表述未通过该项对应引文的数值核查');
  }
  if (fields.some(field => field.status === '已核对' ? !field.finding || !field.refs.length || !numericProvenance(field.finding, field.refs) : Boolean(field.finding))) {
    throw Error('逐问字段中的表述未通过该字段对应引文的数值核查');
  }
  if (!verifiedQualityNumbers(quality)) throw Error('逐篇质量初评未通过同一来源的方法、边界和数值核查');
  if (!verifiedReadingNumbers(sop.reading)) throw Error('报告要点、证据时间线或研究问题未通过对应引文核查');
}

function appendSource(job: Job, source: Omit<Source, 'id'>, allowPartial: boolean, exactPaper: boolean): Source | undefined {
  const related = source.literatureDocument;
  const trial = source.trialMaterial;
  const trialOriginal = (item: Omit<Source, 'id'>) => isCkdRegulatorySource(item) || isSummitAssessment(item) || isSublobarOriginal(item);
  const existing = job.sources.find(s => sameResearchSource(s, source) || (!related && !s.literatureDocument && s.trialMaterial?.part === trial?.part &&
    s.sha256 === source.sha256 && s.url === source.url && s.evidence?.originalSha256 === source.evidence?.originalSha256));
  if (existing) { if (source.retrievedAt && Date.parse(source.retrievedAt) > Date.parse(existing.lastCheckedAt ?? existing.retrievedAt ?? '')) existing.lastCheckedAt = source.retrievedAt; return existing; }
  const ordinary = job.sources.filter(s => !s.literatureDocument && !s.trialMaterial && !trialOriginal(s));
  const documents = job.sources.filter(s => s.literatureDocument);
  const trialDocuments = job.sources.filter(s => s.trialMaterial || trialOriginal(s));
  const registrations = allowPartial && source.research?.kind === 'paper' ? job.sources.filter(s => s.research?.kind === 'trial').length : 3;
  const selectSlot = allowPartial && source.research?.pmid === '39181597' && hfpefTopic(job) ? 1 : 0;
  const exactSlots = allowPartial && exactPaper && source.research?.kind === 'paper' && source.acquired !== 'metadata' ? 4 : 0;
  const officialSlots = [isChinaConsensus, isSummitChinaLabel].filter(match => match(source) || ordinary.some(match)).length;
  const limit = 24 - Math.max(0, 3 - registrations) + selectSlot + exactSlots + officialSlots +
    (allowPartial && (summitCorrection(job, source) || hfpefGuidelineCorrection(job, source)) ? 3 : 0);
  const capacity = trial || trialOriginal(source) ? trialDocuments.length < 18 && trialDocuments.reduce((n, s) => n + s.text.length, 0) + source.text.length <= 620_000
    : related ? documents.length < 18 && documents.reduce((n, s) => n + s.text.length, 0) + source.text.length <= 760_000
      : ordinary.length < limit && ordinary.reduce((n, s) => n + s.text.length, 0) + source.text.length <= 240_000;
  if (!capacity) {
    if (allowPartial) return;
    throw Error('本次资料范围已满，请缩小检索或新建任务');
  }
  const next = { ...source, id: `S${job.sources.length + 1}` }; job.sources.push(next);
  return next;
}

export class WorkbenchStore {
  private tails = new Map<string, Promise<unknown>>();
  constructor(private readonly workspace: (id: string) => Workspace | undefined) {}
  async root(id: string, collection: 'jobs' | 'projects' = 'jobs'): Promise<string> {
    const workspace = this.workspace(id);
    if (!workspace) throw Error('请先选择现有工作区');
    let base: string;
    try {
      base = await realpath(workspace.path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw Error('找不到当前工作区的文件夹，请恢复原目录，或在左侧添加可用工作区后重新选择', { cause: error });
      }
      throw error;
    }
    let directory = base;
    for (const component of ['.ipollo-medical', collection]) {
      directory = join(directory, component);
      try { if ((await lstat(directory)).isSymbolicLink()) throw Error('工作台目录不能是符号链接'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      await mkdir(directory, { recursive: true });
      const r = relative(base, await realpath(directory));
      if (r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) throw Error('工作台目录超出工作区');
    }
    return directory;
  }
  async directory(workspaceId: string, id: string): Promise<string> {
    if (!/^[\da-f-]{36}$/i.test(id)) throw Error('任务编号不正确');
    const root = await this.root(workspaceId);
    const path = join(root, id);
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || relative(root, await realpath(path)) !== id) throw Error('任务目录不在当前工作区');
    return path;
  }
  async get(workspaceId: string, id: string): Promise<Job> {
    const path = join(await this.directory(workspaceId, id), 'job.json');
    if ((await lstat(path)).isSymbolicLink()) throw Error('任务文件不能是符号链接');
    const job = JSON.parse(await readFile(path, 'utf8')) as Job;
    if (job.id !== id || job.workspaceId !== workspaceId || !Array.isArray(job.sources) || !Array.isArray(job.revisions)) throw Error('任务记录不完整');
    return job;
  }
  async list(workspaceId: string): Promise<Job[]> {
    const root = await this.root(workspaceId);
    const rows: Job[] = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[\da-f-]{36}$/i.test(entry.name)) continue;
      try { rows.push(await this.get(workspaceId, entry.name)); } catch { /* A damaged record cannot authorize another path. */ }
    }
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 100);
  }
  async create(input: Pick<Job, 'workspaceId' | 'kind' | 'title' | 'audience' | 'duration' | 'notes' | 'sources'> & Pick<Partial<Job>, 'flow'>): Promise<Job> {
    const root = await this.root(input.workspaceId);
    const now = new Date().toISOString(); const id = randomUUID();
    await mkdir(join(root, id));
    const job: Job = { ...input, id, phase: 'ready', createdAt: now, updatedAt: now, revisions: [], ...(input.flow === 'conversation' ? { briefRevisions: [], turns: [{ id: randomUUID(), text: input.notes, createdAt: now }] } : {}) };
    await this.save(job); return job;
  }
  async save(job: Job): Promise<void> {
    const directory = await this.directory(job.workspaceId, job.id);
    await writeWorkbenchFile(join(directory, 'job.json'), JSON.stringify(job, null, 2));
  }
  exclusive<T>(key: string, action: () => Promise<T>): Promise<T> {
    const pending = (this.tails.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
    this.tails.set(key, pending);
    void pending.finally(() => { if (this.tails.get(key) === pending) this.tails.delete(key); }).catch(() => {});
    return pending;
  }
  async update(workspaceId: string, id: string, change: (job: Job) => Promise<void> | void): Promise<Job> {
    return this.exclusive(`${workspaceId}/${id}`, async () => {
      const job = await this.get(workspaceId, id); await change(job);
      job.updatedAt = new Date().toISOString(); await this.save(job); return job;
    });
  }
  async publish(workspaceId: string, id: string, draft: unknown, baseVersion: number, author: Revision['author'], sessionId?: string, reviewOnly = false): Promise<Job> {
    return this.update(workspaceId, id, async job => {
      if (author === 'assistant' && (!sessionId || sessionId !== job.sessionId)) throw Error('只有本次任务的原生会话可以提交成果');
      if (author === 'assistant' && (job.cancelled || (job.native && job.activeNative === false))) throw Error('任务已停止或已切换，请重新开始后提交成果');
      if (job.kind === 'chat') throw Error('自由对话直接显示回复，不保存教学课件');
      if (job.flow === 'conversation' && isBriefKind(job.kind)) throw Error('本任务需要对应的医学简报成果，不生成教学课件');
      if (revisionCount(job) !== baseVersion) throw Error('成果已有新版本，请重新读取后修改');
      if (reviewOnly && (job.kind !== 'case' || !job.native)) throw Error('仅原生病例教学可以单独保存核对稿');
      const validated = validateDraft(draft, job, reviewOnly);
      if (reviewOnly) { job.caseReview = validated; return; }
      const version = baseVersion + 1;
      const directory = await this.directory(workspaceId, id);
      const artifacts = renderArtifacts(validated, job, version);
      for (const [ext, bytes] of Object.entries(artifacts)) {
        await writeWorkbenchFile(join(directory, `v${version}.${ext}`), bytes);
      }
      job.revisions.push({ version, createdAt: new Date().toISOString(), draft: validated, author, turnId: job.pendingTurnId, ...(artifacts.html ? { design: true } : {}) });
      job.phase = 'draft'; job.message = undefined; delete job.caseReview;
    });
  }
  async confirmResearchGap(workspaceId: string, id: string, sessionId: string, baseVersion: number, previewId: string): Promise<Job> {
    return this.publishBrief(workspaceId, id, undefined, baseVersion, 'doctor', sessionId, undefined, undefined, undefined, undefined, previewId);
  }
  async publishResearchLayout(workspaceId: string, id: string, sessionId: string, baseVersion: number, nativeTurn?: number, pendingTurnId?: string, edition?: ResearchEditorialResult): Promise<Job> {
    return this.publishBrief(workspaceId, id, undefined, baseVersion, 'assistant', sessionId, undefined, undefined, undefined, undefined, undefined, { nativeTurn, pendingTurnId, ...edition });
  }
  async verifyResearchChat(original: Job, draft: BriefDraft, edition: ResearchEditorialResult, layout?: LiteratureReportLayout): Promise<{ job: Job; draft: BriefDraft }> {
    let checked: BriefDraft = draft;
    const job = await this.update(original.workspaceId, original.id, current => {
      const sop = current.researchSop;
      if (!sop || sop.stages.length < 6 || current.kind !== 'literature' || current.materialScope !== 'public' ||
        current.sessionId !== original.sessionId || current.cancelled || current.activeNative === false ||
        current.pendingTurnId !== original.pendingTurnId || current.nativeTurn !== original.nativeTurn ||
        revisionCount(current) !== revisionCount(original) || !matchesResearchSnapshot(current)) {
        throw Error('调研阶段、会话或证据快照已改变，须在当前任务重新核对');
      }
      checked = validateBrief(draft, current, draft.writing);
      verifyResearchEvidence(current, sop);
      if (edition.editorial) validateResearchEditorial(current, checked, edition.editorial, layout ?? 'full');
      sop.chatCompleted = { turnId: current.pendingTurnId };
      if (sop.release) return;
      sop.stages = [...sop.stages.slice(0, 6), { step: 7, name: '引用与导出', at: new Date().toISOString(),
        status: edition.editorial && !edition.editorial.omittedSentences && !checked.missing.length ? '完成' : '完成并有缺口',
        summary: '已核对引文和数值，在对话内交付，按要求未生成报告文件。' }];
    });
    return { job, draft: checked };
  }
  async publishBrief(workspaceId: string, id: string, draft: unknown, baseVersion: number, author: Revision['author'], sessionId?: string, researchSnapshot?: string, writing?: WritingAudit, sopRelease?: ResearchRelease, composition?: { snapshot: string; pendingTurnId?: string; nativeTurn?: number }, gapPreviewId?: string, layoutTurn?: ResearchLayoutTurn): Promise<Job> {
    return this.update(workspaceId, id, async job => {
      if (author === 'assistant' && (!sessionId || sessionId !== job.sessionId)) throw Error('只有本次任务的原生会话可以提交成果');
      if (author === 'assistant' && (job.cancelled || !['starting', 'running', 'input-required', 'draft'].includes(job.phase))) throw Error('任务已停止，请重新开始后提交成果');
      if (job.flow !== 'conversation' || !isBriefKind(job.kind)) throw Error('本任务应使用病例教学或教学课件流程');
      const intent = author === 'assistant' && job.kind === 'literature' ? activeLiteratureIntent(job) : undefined;
      if (intent?.clarification) throw Error('请先确认要在对话中查看还是保存文件');
      if (intent?.delivery === 'chat' || job.sopEnabled && (intent?.mode === 'quick' || intent?.mode === 'lookup')) {
        throw Error('本次仅需聊天回答，不保存报告');
      }
      const last = job.briefRevisions?.at(-1);
      if (author === 'assistant' && job.kind === 'literature' && job.native && job.pendingTurnId && last?.turnId === job.pendingTurnId &&
        (last.draft.writing || last.draft.readingLayout || job.researchSop?.release?.version === last.version) &&
        !writing && !sopRelease && !composition && !researchSnapshot && !layoutTurn) return;
      if (revisionCount(job) !== baseVersion) throw Error('成果已有新版本，请重新读取后修改');
      if (writing && writing.evidenceSnapshot !== writingEvidenceSnapshot(job)) throw Error('证据已更新，正文未保存');
      if (composition && (job.activeNative === false || composition.snapshot !== writingEvidenceSnapshot(job) ||
        composition.pendingTurnId !== job.pendingTurnId || composition.nativeTurn !== job.nativeTurn)) throw Error('证据或会话已改变，已保留已有成果');
      const version = baseVersion + 1;
      let release = sopRelease;
      let submitted = draft;
      if (layoutTurn) {
        const selected = selectedResearchReport(job);
        const sop = job.researchSop;
        if (!selected || !sop?.release || !last || !job.native || job.kind !== 'literature' || job.materialScope !== 'public' ||
          job.activeNative === false || job.nativeTurn !== layoutTurn.nativeTurn || job.pendingTurnId !== layoutTurn.pendingTurnId ||
          !sameLiteratureQuestion(sop.question, selected.question) || sop.release.version !== baseVersion || last.version !== baseVersion ||
          sop.stages.length !== 7 || !matchesResearchSnapshot(job)) throw Error('已保存的报告、证据或会话发生变化，请先核对当前任务。');
        const format = intent?.format;
        if (selected.layout === sop.intent?.reportLayout && format === sop.intent?.format && intent?.sequence !== 'quick-then-report' && (!layoutTurn.editorial || last.researchEditorial)) {
          if (layoutTurn.editorialIssue) {
            sop.editorialIssue = layoutTurn.editorialIssue;
            job.message = layoutTurn.editorialIssue;
          }
          return;
        }
        sop.intent = { ...(sop.intent ?? literatureIntent(sop.question)), reportLayout: selected.layout, format };
        if (sop.card) sop.card.deliverable = literatureReportDeliverable(selected.layout, sop.intent.format);
        last.formats ??= sop.release.formats;
        release = { sourceSnapshot: sop.sourceSnapshot, ...layoutTurn, stage: { ...sop.stages[6]!, at: new Date().toISOString(),
          status: layoutTurn.editorial && !layoutTurn.editorial.omittedSentences ? '完成' : '完成并有缺口', summary: layoutTurn.editorial
            ? '复用同题证据，按所选用途单独撰写并逐句核对，保留原报告版本。'
            : layoutTurn.editorialIssue ?? '复用已核证据和底稿，生成所选用途的导出。' } };
        sop.stages = sop.stages.slice(0, 6);
        submitted = last.draft;
      }
      if (gapPreviewId) {
        const preview = job.researchGapPreview;
        const sop = job.researchSop;
        if (!job.native || job.kind !== 'literature' || job.materialScope !== 'public' || job.activeNative === false ||
          job.sessionId !== sessionId || job.cancelled || job.phase !== 'draft' || !last || !sop?.release ||
          sop.release.version !== baseVersion || last.version !== baseVersion || preview?.baseVersion !== baseVersion || preview.id !== gapPreviewId ||
          sop.stages.length !== 7 || !previewReadyToCommit(job, preview)) {
          throw Error('补证预览已失效或没有可保存的变化，请重新核对');
        }
        const { sourceSnapshot, stagedSource, ...change } = preview;
        const savedAt = new Date().toISOString();
        if (stagedSource) {
          const added = appendSource(job, stagedSource, true, true);
          if (added?.id !== stagedSource.id || added.sha256 !== stagedSource.sha256) throw Error('本次新增依据未能写入当前报告，请重新核对');
        }
        if (preview.field) sop.coverage = applyResearchGapField(sop.coverage, preview);
        (sop.gapChanges ??= []).push({ ...change, version, savedAt });
        last.formats ??= sop.release.formats;
        sop.sourceSnapshot = sourceSnapshot;
        const editorial = preview.paragraph && last.researchEditorial
          ? { ...last.researchEditorial, evidenceSnapshot: writingEvidenceSnapshot(job) } : undefined;
        release = { sourceSnapshot, nativeTurn: job.nativeTurn, ...(editorial ? { editorial }
          : sop.editorial ? { editorialIssue: '已另存补证结果，旧正文的逐句核验对应原证据版本。可用新证据重写正文。' } : {}),
          stage: { ...sop.stages[6]!, at: savedAt,
            summary: preview.paragraph ? '已将核对结果写入对应证据表及正文，保留原报告版本。' : '已核对本次补证差异和引用快照，并按原报告格式另存。' } };
        sop.stages = sop.stages.slice(0, 6);
        submitted = last.draft;
        delete job.researchGapPreview;
      }
      const validated = validateBrief(submitted, job, layoutTurn ? last?.draft.writing : writing);
      if (author === 'assistant' && validated.kind === 'literature') {
        const question = job.researchSop?.question ?? firstLiteratureQuestion(job);
        const layout = job.researchSop?.intent?.reportLayout ?? 'full';
        validated.title = layout === 'full' && !validated.abstractComparison
          ? literatureReportTitle(validated.title, question)
          : preserveReportPopulation(validated.title, question);
      }
      const directory = await this.directory(workspaceId, id);
      if (release) {
        const sop = job.researchSop;
        if (!sop || sop.stages.length < 6 || sop.stages.length > 7 || sop.stages.length === 7 && (!sop.chatCompleted || sop.release) || job.nativeTurn !== release.nativeTurn || job.activeNative === false ||
          (release.pendingTurnId !== undefined && release.pendingTurnId !== job.pendingTurnId) ||
          JSON.stringify(release.sourceSnapshot) !== JSON.stringify(job.sources.map(source => ({ id: source.id, sha256: source.sha256 })))) throw Error('调研阶段或证据快照已改变，尚未导出');
        verifyResearchEvidence(job, sop);
        delete sop.editorial;
        delete sop.editorialIssue;
        if (release.editorial) {
          sop.editorial = validateResearchEditorial(job, validated, release.editorial, sop.intent?.reportLayout ?? 'full');
          const opening = sop.editorial.purpose === 'full' ? sop.editorial.sections[0] : undefined;
          if (opening) {
            const title = literatureOpeningHeading(sop.question, opening.title);
            const savedOpening = validated.sections.find(section => section.title === opening.title);
            if (title !== opening.title && savedOpening && !validated.sections.some(section => section.title === title)) {
              savedOpening.title = title;
              sop.editorial = { ...sop.editorial, sections: [{ ...opening, title }, ...sop.editorial.sections.slice(1)] };
            }
          }
          delete job.researchEditorialCheckpoints?.[sop.editorial.purpose];
        }
        if (release.editorialIssue) sop.editorialIssue = release.editorialIssue;
        sop.stages = [...sop.stages.slice(0, 6), release.stage];
        delete sop.chatCompleted;
        sop.release = { version, formats: researchReportFormats(job) };
        if (sop.scopeComparison) sop.scopeComparison.currentVersion ??= version;
        delete sop.draft;
      }
      const artifacts = renderBriefArtifacts(validated, job, version);
      if (release) {
        const wordDocument = unzipSync(artifacts.docx)['word/document.xml'];
        if (!job.researchSop?.release?.formats.every(format => artifacts[format]?.length) || !wordDocument || !strFromU8(wordDocument).includes('依据档案') ||
          !strFromU8(artifacts.md).includes('依据档案') || JSON.parse(strFromU8(artifacts.json)).researchSop?.stages?.length !== 7) throw Error('调研导出结构不完整');
      }
      for (const [ext, bytes] of Object.entries(artifacts)) {
        await writeWorkbenchFile(join(directory, `v${version}.${ext}`), bytes);
      }
      const researchLayout = release && researchLayoutSections(job, validated);
      (job.briefRevisions ??= []).push({ version, createdAt: new Date().toISOString(), draft: validated, author, turnId: job.pendingTurnId,
        ...(researchSnapshot ? { researchSnapshot } : {}), ...(release ? { formats: job.researchSop!.release!.formats } : {}),
        ...(researchLayout ? { researchLayout } : {}), ...(release && job.researchSop?.editorial ? { researchEditorial: job.researchSop.editorial } : {}),
        ...(release && job.researchSop?.scopeComparison ? { researchScopeComparison: job.researchSop.scopeComparison } : {}),
        ...(release?.editorialIssue ? { researchEditorialIssue: release.editorialIssue } : {}) });
      job.phase = 'draft'; job.message = release?.editorialIssue;
    });
  }
  async addTrialMaterials(original: Job, attempt: TrialMaterialAttempt, materials: Omit<Source, 'id'>[]): Promise<Job> {
    await this.addSources(original.workspaceId, original.id, materials, original.sessionId!, true, undefined, false, undefined, { attempt, turn: original.nativeTurn });
    return this.get(original.workspaceId, original.id);
  }
  async addSources(workspaceId: string, id: string, sources: Omit<Source, 'id'>[], sessionId: string, allowPartial = false, search?: Omit<import('./types.ts').LiteratureSearch, 'sourceIds'>, exactPaper = false, fullTextBatch?: FullTextBatch, trialBatch?: TrialMaterialBatch): Promise<Source[]> {
    const added: Source[] = [];
    await this.update(workspaceId, id, job => {
      if (!sessionId || job.sessionId !== sessionId) throw Error('只有本次任务的原生会话可以导入依据');
      if (job.cancelled || !['starting', 'running', 'input-required', 'draft'].includes(job.phase)) throw Error('任务已停止，不能继续导入依据');
      if (fullTextBatch && (job.activeNative === false || job.nativeTurn !== fullTextBatch.turn)) throw Error('会话已变化，请在当前任务重试');
      if (trialBatch && (job.activeNative === false || job.nativeTurn !== trialBatch.turn || job.kind !== 'literature' ||
          job.materialScope !== 'public' || !job.sources.some(source => source.research?.nctIds.includes(trialBatch.attempt.nctId)))) throw Error('试验或会话已变化，请在当前任务重试');
      if (search && (job.literatureSearches?.length ?? 0) >= 100) throw Error('本次文献检索记录已满，请新建任务');
      for (const source of sources) {
        const related = source.literatureDocument;
        const trial = source.trialMaterial;
        const regulatory = isCkdRegulatorySource(source) || isSummitAssessment(source);
        if (regulatory && (job.kind !== 'literature' || job.materialScope !== 'public' || job.activeNative === false ||
          ![...Object.values(ckdRegulatoryReports), { href: summitAssessment.href, paperPmids: [summitAssessment.pmid] }].some(report =>
            report.href === source.url && job.sources.some(item => (report.paperPmids as readonly string[]).includes(item.research?.pmid ?? ''))))) {
          throw Error('EMA 审评选段必须关联当前公开文献任务中的试验论文');
        }
        if (isSublobarOriginal(source) && (job.kind !== 'literature' || job.materialScope !== 'public' || !job.native || job.activeNative === false ||
          !sublobarTrialDocuments.some(document => document.href === source.url &&
            job.sources.some(item => item.research?.pmid === document.parentPmid && item.acquired !== 'metadata')))) {
          throw Error('肺切除试验原件必须关联当前公开文献任务中的主论文');
        }
        if (trial && trial.nctId !== trialBatch?.attempt.nctId) throw Error('试验原始材料必须关联本任务中的已核对登记号');
        if (related && (job.kind !== 'literature' || job.materialScope !== 'public' || job.activeNative === false ||
          !job.sources.some(s => s.id === related.paperSourceId && s.research?.kind === 'paper' && !s.literatureDocument))) throw Error('全文必须关联当前文献任务中已入库的论文');
        if (related?.part === 'supplement' && fullTextBatch && !job.sources.some(s =>
          s.literatureDocument?.paperSourceId === related.paperSourceId && s.literatureDocument.part === 'article')) continue;
        const saved = appendSource(job, source, allowPartial, exactPaper);
        if (saved) added.push(saved);
      }
      if (fullTextBatch) {
        const { attempt, supplements } = fullTextBatch;
        const article = added.some(s => s.literatureDocument?.part === 'article');
        const existing = job.fullTextAttempts ?? [];
        job.fullTextAttempts = [...existing.filter(item => item.paperSourceId !== attempt.paperSourceId), {
          ...attempt, sourceIds: added.map(s => s.id),
          ...(attempt.status === '取得正文' && !article ? { status: '超出范围' as const, detail: '全文库容量已满，仍使用题录或摘要' } : {}),
          ...(supplements?.length ? { supplements: supplements.map(item => {
            const sourceIds = added.filter(s => item.documents.some(document => sameResearchSource(s, document))).map(s => s.id);
            return { name: item.name, status: sourceIds.length ? '已取得' as const : '未取得' as const, sourceIds,
              detail: sourceIds.length < item.documents.length ? item.detail + '；有文件超过本任务全文库容量' : item.detail };
          }) } : {}),
        }];
      }
      if (trialBatch) {
        const attempt = trialBatch.attempt;
        const entries = attempt.entries.map(entry => {
          const source = added.find(row => row.trialMaterial?.nctId === attempt.nctId && row.trialMaterial.part === entry.part);
          if (source) return { ...entry, sourceId: source.id };
          return entry.status === '已取得' ? { ...entry, status: '超出范围' as const, detail: '本任务的试验材料库容量已满。' } : entry;
        });
        const previous = job.trialMaterialAttempts?.find(item => item.nctId === attempt.nctId);
        const merged = (['results', 'protocol', 'sap'] as const).flatMap(part => {
          const entry = entries.find(row => row.part === part) ?? previous?.entries.find(row => row.part === part);
          return entry ? [entry] : [];
        });
        job.trialMaterialAttempts = [...(job.trialMaterialAttempts ?? []).filter(item => item.nctId !== attempt.nctId), { ...attempt, entries: merged }];
      }
      if (search) (job.literatureSearches ??= []).push({ ...search, sourceIds: added.map(s => s.id) });
    });
    return added;
  }
  async artifact(workspaceId: string, id: string, version: number, format: string): Promise<Buffer> {
    if (!['md', 'docx', 'club.docx', 'pptx', 'csv', 'json', 'html', 'xlsx'].includes(format)) throw Error('不支持的成果格式');
    const job = await this.get(workspaceId, id);
    const brief = job.briefRevisions?.find(r => r.version === version);
    const lesson = job.revisions.find(r => r.version === version);
    if (!lesson && !brief) throw Error('该版本尚未生成');
    const formats = brief?.formats ?? (job.researchSop?.release?.version === version ? job.researchSop.release.formats : undefined);
    if (format === 'html' && !lesson?.design && !formats?.includes(format)) throw Error('该版本没有独立 HTML 成果');
    if (format === 'xlsx' && !formats?.includes(format)) throw Error('该版本没有 Excel 成果');
    if (format === 'club.docx' && !formats?.includes(format)) throw Error('该版本没有读书会短稿');
    if (brief && ((format === 'pptx' && !formats?.includes(format)) || (format === 'csv' && brief.draft.kind === 'patient'))) throw Error('本任务没有该类成果');
    if (lesson && ['csv', 'json'].includes(format)) throw Error('教学课件没有该类成果');
    const path = join(await this.directory(workspaceId, id), `v${version}.${format}`);
    if ((await lstat(path)).isSymbolicLink()) throw Error('成果路径不正确');
    const stored = await readFile(path);
    if (format === 'pptx' && lesson && hasLegacyPresentationTheme(stored)) {
      return Buffer.from(presentation(lesson.draft, version, job.kind === 'case'));
    }
    return stored;
  }
}

export function taskKind(value: unknown): TaskKind {
  if (typeof value !== 'string' || !['chat', 'case', 'literature', 'clinical', 'teaching', 'medication', 'patient', 'research'].includes(value)) throw Error('请选择有效任务');
  return value as TaskKind;
}
