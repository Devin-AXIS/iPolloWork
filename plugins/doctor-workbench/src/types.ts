import type { WorkspaceRegistryView } from '../../_shared/workspace-path.ts'
import type { WritingAudit } from './research-writing.ts';
import type { ResearchAttempt } from './research.ts';

import type { ResearchSop } from './research-sop.ts';
import type { ResearchGapPreview } from './research-gap.ts';

export type TaskKind = 'chat' | 'case' | 'literature' | 'clinical' | 'teaching' | 'medication' | 'patient' | 'research';
export type BriefKind = 'literature' | 'clinical' | 'medication' | 'patient';
export type Phase = 'ready' | 'starting' | 'running' | 'input-required' | 'failed' | 'draft';
export const articleOpening = '总结改变了什么';
export const guidelineSection = '中外指南对照';
export const timelineSection = '试验综述与指南证据时间线';
export interface Source {
  id: string; name: string; text: string; sha256: string; pages?: number;
  url?: string; retrievedAt?: string; lastCheckedAt?: string; acquired?: 'metadata' | 'abstract' | 'fulltext' | 'label' | 'results';
  research?: { kind: 'paper' | 'trial'; pmid?: string; pmcid?: string; doi?: string; design?: string; nctIds: string[]; authors?: string[]; authorCount?: number; journal?: string; year?: string; publicationDate?: string; onlinePublicationDate?: string; issuePublicationDate?: string };
  evidence?: { publisher: string; region: string; edition?: string; publishedAt?: string; currentness: 'unconfirmed'; originalSha256: string; selection: 'complete' | 'excerpts'; focus?: string; blocks: SourceBlock[] };
  literatureDocument?: LiteratureDocument;
  trialMaterial?: TrialMaterial;
}
export type TrialMaterialPart = 'results' | 'protocol' | 'sap';
export const trialMaterialLabels = { results: '已发布结果', protocol: '研究方案', sap: '统计分析计划' } as const;
export interface TrialMaterial {
  nctId: string; part: TrialMaterialPart; file?: string; date?: string; archived?: boolean;
}
export interface TrialMaterialAttempt {
  nctId: string; checkedAt: string;
  entries: { part: TrialMaterialPart; status: '已取得' | '未发布' | '读取失败' | '超出范围'; detail: string; url?: string; sourceId?: string }[];
}
export interface LiteratureReference {
  title: string; pmid?: string; doi?: string;
}
export interface LiteratureDocument {
  paperSourceId: string; part: 'article' | 'supplement'; provider: 'PMC' | 'Europe PMC' | 'PLOS' | '授权文件';
  license: string; version?: string; file?: string; references?: LiteratureReference[]; analysisModel?: ModelSelection;
}
export interface FullTextAttempt {
  paperSourceId: string; checkedAt: string;
  status: '取得正文' | '未查到公开全文' | '未确认自动读取许可' | '读取失败' | '超出范围';
  detail: string; sourceIds: string[]; publisherUrl?: string;
  supplements?: { name: string; status: '已取得' | '未取得'; detail: string; sourceIds?: string[] }[];
  openVersions?: OpenVersionCheck;
}
export interface OpenVersionCheck {
  services: { name: 'Crossref' | 'Unpaywall'; status: '已查询' | '读取失败' | '未配置' }[];
  locations: { provider: 'Crossref' | 'Unpaywall'; url: string; version: string; license?: string }[];
}
export interface SourceBlock { id: string; text: string; page?: number; paragraph: number; heading?: string; table?: string; tableRow?: number; anchor?: string; }
export interface LiteratureSearch {
  criterion: 'query' | 'pmid' | 'doi'; query: string; limit: number; searchedAt: string;
  services: { name: string; query: string; status: string; hitCount?: number; returned?: number; abstracts?: number; translated?: string;
    steps?: { stage: string; attempt: number; status: string }[] }[];
  sourceIds: string[];
}
export interface EvidenceRef { sourceId: string; quote: string; location?: { blockId: string; page?: number; paragraph: number; endBlockId?: string; endParagraph?: number; heading?: string; table?: string; tableRow?: number; anchor?: string; snapshotSha256: string }; }
export interface EvidenceClaim { claim: string; refs: EvidenceRef[]; reviewWarnings?: string[]; }
export interface ClinicalEstimate { label: string; value: string; interval: string; refs: EvidenceRef[] }
export interface TrialComparison {
  kind?: 'sublobar-resection';
  columns: { name: string; population?: EvidenceClaim }[];
  rows: { outcome: string; measure?: string; cells: (ClinicalEstimate | null)[] }[];
}
export const trialComparisonTitle = '三项试验四项结局对照';
export const trialComparisonNote = '均与安慰剂比较。STEP 胜比含症状与步行，SUMMIT 风险比对应首次复合事件。';
export const comparisonEstimate = (cell: ClinicalEstimate): string => cell.interval ? cell.value + '（' + cell.interval + '）' : cell.value;
export const trialComparisonLabels = (comparison: TrialComparison) => comparison.kind === 'sublobar-resection' ? {
  title: '两项肺切除随机试验横向对照',
  note: '每格保留该试验的组别、时点和定义。JCOG 的 10 年数据来自研究组公开随访报告；CALGB 的分术式数据是事后分析。',
} : { title: trialComparisonTitle, note: trialComparisonNote };
export interface EvidenceReview {
  coverage: { requirement: string; sectionTitles: string[]; status: 'covered' | 'gap'; note: string }[];
  quantities: { claim: string; valueText: string; conditions: string; exceptions: string; refs: EvidenceRef[] }[];
  warnings: string[];
}
export interface CaseDraft {
  title: string;
  summary: string;
  timeline: { date: string; event: string; refs: EvidenceRef[] }[];
  conflicts: { description: string; refs: EvidenceRef[] }[];
  missing: string[];
  slides: { title: string; bullets: string[]; notes: string; sourceIds: string[] }[];
  reviewNotes: string[];
  discussion?: string[];
  theme?: 'ward-round' | 'academic';
}
export interface MedicalAttachment { attachmentId: string; name: string; bytes: number }
export interface Revision { version: number; createdAt: string; draft: CaseDraft; author: 'assistant' | 'doctor'; turnId?: string; design?: boolean; }
export interface BriefDraft {
  readingLayout?: 'journal-club' | 'narrative';
  abstractComparison?: import('./abstract-comparison.ts').AbstractComparison;
  kind: BriefKind; title: string; summary: string;
  sections: { title: string; content: string; refs: EvidenceRef[]; claimEvidence?: EvidenceClaim[] }[];
  papers: { title: string; year: string; studyType: string; finding: string; limitation: string; refs: EvidenceRef[] }[];
  checks: { item: string; detail: string; status: '核查线索' | '待核对' | '资料不足'; refs: EvidenceRef[] }[];
  faqs: { question: string; answer: string; refs: EvidenceRef[] }[];
  missing: string[]; reviewNotes: string[];
  evidenceReview?: EvidenceReview;
  outcomes?: OutcomeEvidence[];
  writing?: WritingAudit;
}
export const outcomeNames = ['体重', '症状', '运动能力', '心血管结局'] as const;
export interface OutcomeEvidence {
  outcome: typeof outcomeNames[number];
  status: '已取得依据' | '资料不足';
  studyType: string;
  population: string;
  followUp: string;
  finding: string;
  refs: EvidenceRef[];
}
export interface BriefRevision {
  version: number; createdAt: string; draft: BriefDraft; author: 'assistant' | 'doctor'; turnId?: string; researchSnapshot?: string; formats?: string[];
  researchLayout?: { label: string; sections: import('./research-layout.ts').ResearchLayoutSection[] };
  researchEditorial?: import('./research-editorial.ts').ResearchEditorial;
  researchEditorialIssue?: string;
  researchScopeComparison?: import('./research-scope-comparison.ts').ResearchScopeComparison;
}
export interface ModelSelection { provider: string; model: string; }
export interface ConversationTurn { id: string; text: string; createdAt: string; afterSeq?: number; reply?: string; replySeq?: number; model?: ModelSelection; }
export interface Job {
  id: string; workspaceId: string; kind: TaskKind; title: string; audience: string; duration: number;
  notes: string; sources: Source[]; phase: Phase; createdAt: string; updatedAt: string;
  sessionId?: string; agentId?: string; submittedAt?: string; message?: string; revisions: Revision[];
  flow?: 'conversation' | 'case'; briefRevisions?: BriefRevision[]; turns?: ConversationTurn[]; pendingTurnId?: string; cancelled?: boolean; model?: ModelSelection;
  native?: boolean; activeNative?: boolean; nativeTurn?: number; nativeStep?: number; parentJobId?: string; materialScope?: 'public' | 'synthetic';
  nativeTopicTurnId?: string;
  caseReview?: CaseDraft;
  attachmentIssues?: string[];
  importedAttachmentIds?: string[];
  inheritedLiteratureLayout?: import('./research-entry.ts').LiteratureReportLayout;
  literatureRouting?: import('./literature-continuation.ts').LiteratureRoutingState;
  sopEnabled?: boolean;
  researchSop?: ResearchSop;
  researchEditorialCheckpoints?: Partial<Record<import('./research-editorial.ts').EditorialPurpose, import('./research-editorial.ts').ResearchEditorialCheckpoint>>;
  researchGapPreview?: ResearchGapPreview;
  researchAttempts?: ResearchAttempt[];
  literatureSearches?: LiteratureSearch[];
  fullTextAttempts?: FullTextAttempt[];
  trialMaterialAttempts?: TrialMaterialAttempt[];
}
export const revisionCount = (job: Job): number => job.revisions.length + (job.briefRevisions?.length ?? 0);
export const isBriefKind = (kind: TaskKind): kind is BriefKind => ['literature', 'clinical', 'medication', 'patient'].includes(kind);
export interface Workspace { id: string; title: string; path: string; sessionIds?: readonly string[]; }
export const builtinDoctorId = 'doctor-workbench-default';
export interface DoctorAgent { id: string; name: string; preset: string; model?: ModelSelection; }
interface NativeAgent { id: string; session: { header: { cwd?: string } }; }
type RequestErrorAction = { kind: 'retry' } | undefined;
export type NativePreStepListener = (event: { agent: NativeAgent; messages: { content: { type: string; text?: string; attachment?: MedicalAttachment }[]; source?: { kind: string } }[]; turn: number; step: number; modelSelection?: unknown; signal: AbortSignal }, next: () => Promise<unknown>) => Promise<unknown>;
export type NativeRequestErrorListener = (event: { agent: NativeAgent; turn: number; failure: { code: string; message: string }; signal: AbortSignal }, next: () => Promise<RequestErrorAction>) => Promise<RequestErrorAction>;
export interface NativeContext {
  on(event: 'agent/pre-step', listener: NativePreStepListener): unknown;
  on(event: 'agent/request-error', listener: NativeRequestErrorListener): unknown;
  systemPrompt: { context(value: { name: string; order: number; required: boolean; interpolate: false; text(context: { agent?: { id: string }; signal?: AbortSignal }): string }): unknown };
  effect(setup: () => void | (() => void | Promise<void>), label?: string): unknown;
  get(name: string): unknown;
  web?: { searchReady?(llmProvider?: string): Promise<boolean>; search(request: { query: string; maxResults?: number; llmProvider?: string }, signal?: AbortSignal): Promise<{ sources: readonly { url: string; title?: string; snippet?: string; summary?: string; publishedAt?: string }[]; truncated: boolean }> };
  webServer: { register(route: { kind: 'prefix'; path: string; handler(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> }): () => void };
  connection: { admit(req: import('node:http').IncomingMessage): { rejection: number } | { peer: { principal?: { kind: string } } } };
  workspaceRegistry: WorkspaceRegistryView<Workspace & { sessionIds: readonly string[] }> & { get(id: string): Workspace | undefined; };
  sessionController: {
    create(input: { workspaceId: string; agentPreset: string }): Promise<{ sessionId: string }>;
    prompt(input: { sessionId: string; requestId: string; mode: 'queue'; content: { type: 'text'; text: string }[]; clientTimeZone?: string }, signal: AbortSignal): Promise<unknown>;
    state(input: { sessionId: string }, signal: AbortSignal): Promise<unknown>;
    events(input: { address: { kind: 'session'; sessionId: string }; maxMessages: number }, signal: AbortSignal): Promise<unknown>;
    cancel(input: { sessionId: string }): Promise<unknown>;
  };
  tools: { register(tool: unknown): unknown; include(registry: { get(name: string, scope?: object): unknown; getAll(scope?: object): readonly unknown[] }): unknown };
  skills: { register(skill: { name: string; description: string; content: string; source: 'runtime'; resourceBase: { kind: 'directory'; path: string } }): unknown };
}
/** Tools whose availability follows the latest decision for an Agent's conversation turn. */
export interface TurnToolOffers { longPublish: boolean; hfpefWriting: boolean; legacyResearchReport: boolean; }
export interface ToolExecution { agent?: { id: string; session: { id?: string; header: { cwd?: string } } }; signal: AbortSignal; }
