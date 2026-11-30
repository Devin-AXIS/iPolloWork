import type { LiteratureIntent } from './research-intent.ts';
import type { Job } from './types.ts';

type InferIntent = (text: string, delivery?: 'chat' | 'file') => LiteratureIntent;
type ClarificationKind = 'scope' | 'delivery' | 'topic';

export interface LiteratureScopeRevision {
  turnId: string;
  rootQuestion: string;
  request: string;
  timePeriod?: string;
  basedOnVersion?: number;
}

export interface LiteratureRoutingState {
  pending?: { kind: ClarificationKind; turnId: string; requestTurnId?: string };
  resolved?: {
    kind: ClarificationKind;
    turnId: string;
    question: string;
    intent: LiteratureIntent;
    scope?: LiteratureScopeRevision;
  };
}

export function resolvedLiteratureRequest(job: Job) {
  const request = job.literatureRouting?.resolved;
  return request && request.turnId === job.pendingTurnId ? request : undefined;
}

export function relativeLiteraturePeriod(text: string): string | undefined {
  return /(?:近|最近|过去)\s*(?:\d{1,2}|[一二两三四五六七八九十])\s*(?:年|个?月)|\b(?:past five years|last 5 years)\b/iu.exec(text)?.[0];
}

const affirmative = /^(?:好(?:的)?|可以|确认|对|是的|没问题|同意|继续|按(?:这|该|上述|原定)(?:个)?范围(?:(?:继续|执行|复筛|检索|重筛|做))?|按(?:前面|刚才|上面)(?:的)?范围(?:继续|执行|做)?)[。！!，,\s]*$/u;
const stop = /^(?:取消(?:这次)?|不(?:用了|改了|继续了)|算了|先不(?:做|查|改)(?:了)?|保持原范围)[。！!，,\s]*$/u;

function deliveryReply(text: string): { delivery: 'chat' | 'file'; format?: 'xlsx' | 'pptx' | null } | undefined {
  const chat = /^(?:(?:请|就|只|直接|放|发|选|要|给我|在|用)\s*)*(?:聊天|对话)(?:里(?:面)?|中)?(?:回复|回答|展示|交付|即可|就行|可以|吧)?(?:[，,\s]*(?:不要|不用|不保存)(?:文件|文档))?[。！!\s]*$/u;
  if (chat.test(text) || /^(?:不要|不用|不保存)(?:文件|文档)(?:了)?[。！!\s]*$/u.test(text)) return { delivery: 'chat' };
  const file = /^(?:(?:请|还是|就|只|要|给我|选|另存为|保存为|保存|导出为|导出|生成)\s*)*(?:成\s*)?(?:一份)?\s*(Word|docx|xlsx|Excel|pptx?|幻灯片|电子表格|文件|文档)(?:文件|文档)?(?:即可|就行|吧|版)?[。！!\s]*$/iu.exec(text);
  if (!file) return;
  const format = /xlsx|Excel|电子表格/iu.test(file[1]) ? 'xlsx' : /pptx?|幻灯片/iu.test(file[1]) ? 'pptx' : /Word|docx/iu.test(file[1]) ? null : undefined;
  return { delivery: 'file', format };
}

export function literatureScopeExpansion(text: string) {
  const allTypes = /(?:不限|不限定|不再限制|放开)(?:证据|研究|文献)?(?:类型|设计)|(?:所有|各类)(?:研究|证据|文献)类型/u.test(text);
  const allRegions = /(?:也|同时|一并)\s*(?:纳入|查阅|检索|查)?(?:国际|国外)(?:指南|共识)|不限(?:地区|地域)/u.test(text);
  return { allTypes, allRegions };
}

function scopeCriteria(text: string, infer: InferIntent) {
  const timePeriod = relativeLiteraturePeriod(text);
  const intent = infer(text);
  const sourceScope = intent.scope === 'all' ? undefined : intent.scope;
  const population = /(?:只|仅)(?:限|查|纳入|保留|看|分析)\s*(?:成人|儿童|青少年|老年|孕妇|男性|女性|[^，,。；;\n]{1,30}(?:患者|患儿|人群))/u.test(text);
  return { timePeriod, sourceScope, primaryTrialReportsOnly: intent.primaryTrialReportsOnly, chinaOnly: intent.chinaOnly, population,
    ...literatureScopeExpansion(text) };
}

function hasScopeCriteria(criteria: ReturnType<typeof scopeCriteria>): boolean {
  return Boolean(criteria.timePeriod || criteria.sourceScope || criteria.population || criteria.allTypes || criteria.allRegions);
}

function scopeFollowUp(text: string, infer: InferIntent) {
  return text.length <= 200 && /^(?:(?:请|就|那|还是|改成|改为|范围|限制|时间窗|换成|调整为|筛选|查)[：:\s]*)*(?:只|仅|不限|放开|所有|各类|也纳入|同时纳入|近|最近|过去|按近|以近)/u.test(text) && hasScopeCriteria(scopeCriteria(text, infer));
}

/** Advance only on a stored, real user turn. The raw conversation text stays intact. */
export function advanceLiteratureClarification(job: Job, input: string, turnId: string, infer: InferIntent): void {
  const state = job.literatureRouting;
  if (state?.pending?.turnId === turnId || state?.resolved?.turnId === turnId) return;
  let pending = state?.pending;
  if (pending && job.turns?.at(-2)?.id !== pending.turnId) pending = undefined;
  const previous = pending && job.turns?.find(turn => turn.id === (pending!.requestTurnId ?? pending!.turnId));
  delete job.literatureRouting;
  if (pending && previous && !stop.test(input)) {
    const sop = job.researchSop;
    const original = previous.text;
    const originalIntent = infer(original);
    const keepPending = () => { job.literatureRouting = { pending: { kind: pending!.kind, turnId, requestTurnId: previous.id } }; };
    const resolved = (question: string, intent: LiteratureIntent, scope?: LiteratureScopeRevision) => {
      job.literatureRouting = { resolved: { kind: pending!.kind, turnId, question, intent, scope } };
    };
    if (pending.kind === 'scope' && sop && (affirmative.test(input) || scopeFollowUp(input, infer))) {
      const response = scopeFollowUp(input, infer) ? input : undefined;
      const requested = scopeCriteria(original, infer);
      const confirmed = scopeCriteria(response ?? original, infer);
      if (response || hasScopeCriteria(confirmed)) {
        const originalScope = sop.scopeRevision;
        const rootQuestion = originalScope?.rootQuestion ?? sop.question;
        const current = sop.intent ?? infer(sop.question);
        const scope = confirmed.allTypes ? 'all' : confirmed.sourceScope ?? (requested.allTypes ? 'all' : requested.sourceScope) ?? current.scope;
        const trialRestriction = confirmed.sourceScope ? confirmed.primaryTrialReportsOnly : requested.sourceScope ? requested.primaryTrialReportsOnly : current.primaryTrialReportsOnly;
        const chinaOnly = scope === 'guidelines' && !confirmed.allRegions && !requested.allRegions &&
          (confirmed.sourceScope ? confirmed.chinaOnly : requested.sourceScope ? requested.chinaOnly : current.chinaOnly);
        const timePeriod = confirmed.timePeriod ?? requested.timePeriod ?? originalScope?.timePeriod ?? relativeLiteraturePeriod(rootQuestion);
        const layout = originalIntent.reportLayout ?? current.reportLayout;
        const request = response ? original + '\n确认时明确：' + response : original;
        const question = rootQuestion + '\n\n本次证据范围（以本段和任务卡为准）：' + request;
        resolved(question, { ...current, mode: 'report', scope, chinaOnly, primaryTrialReportsOnly: scope === 'trials' ? trialRestriction : undefined, reportLayout: layout,
          entryMode: layout === 'club' ? 'journal-club' : layout ?? 'research', clarification: undefined, evidenceContext: 'same', sequence: undefined },
          { turnId, rootQuestion, request, timePeriod, basedOnVersion: sop.release?.version });
        return;
      }
      keepPending();
      return;
    }
    if (pending.kind === 'delivery') {
      const choice = deliveryReply(input);
      if (choice) {
        const selected = infer(original, choice.delivery);
        const same = selected.evidenceContext === 'same';
        const question = same && sop ? sop.question : original;
        const inherit = same && selected.reusePreviousLayout && !selected.reportLayout ? sop?.intent?.reportLayout : undefined;
        const layout = selected.reportLayout ?? inherit;
        resolved(question, { ...selected, mode: 'report', clarification: undefined, delivery: choice.delivery,
          reportLayout: layout, entryMode: layout === 'club' ? 'journal-club' : layout ?? 'research',
          format: choice.delivery === 'file' ? choice.format === null ? undefined : choice.format ?? selected.format : undefined });
        return;
      }
      if (affirmative.test(input)) { keepPending(); return; }
    }
    if (pending.kind === 'topic' && !originalIntent.clarification && !affirmative.test(input) && input.length >= 3 &&
      /^(?:主题(?:是|为|[：:])|方向(?:是|为|[：:]))\s*\S/u.test(input)) {
      const question = original + '\n' + input;
      const selected = infer(question);
      resolved(question, { ...selected, evidenceContext: undefined });
      return;
    }
  }
  const intent = infer(input);
  const kind = intent.clarification ? 'delivery' : intent.evidenceContext === 'changed' && job.researchSop ? 'scope'
    : intent.mode === 'report' && intent.evidenceContext === 'same' && !job.researchSop ? 'topic' : undefined;
  if (kind) job.literatureRouting = { pending: { kind, turnId } };
}

export function pendingLiteratureQuestion(job: Job, infer: InferIntent): string | undefined {
  const pending = job.literatureRouting?.pending;
  if (!pending) return;
  if (pending.kind === 'delivery') return '这次要在聊天中看分析，还是要保存文件？';
  if (pending.kind === 'topic') return '这次想查什么医学主题？请发一句「主题是……」，我会接着按刚才的用途准备。';
  const request = job.turns?.find(turn => turn.id === (pending.requestTurnId ?? pending.turnId))?.text ?? '';
  return hasScopeCriteria(scopeCriteria(request, infer))
    ? '要按刚才的新范围重新筛选吗？回复「按这个范围继续」即可，也可以直接补充限制。原报告会保留。'
    : '请告诉我新的时间范围、证据类型或适用人群，我会在原医学主题上重新筛选。';
}
