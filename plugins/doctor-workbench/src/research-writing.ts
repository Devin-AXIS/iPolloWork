import { setTimeout as sleep } from 'node:timers/promises';
import { digest } from './materials.ts';
import { evidenceRef } from './source-evidence.ts';
import { confidenceMethodSentences, maskExplicitQuantities, quantityTokens, unmatchedConfidenceIntervals } from './quantity-match.ts';
import type { BriefDraft, EvidenceRef, Job, ModelSelection } from './types.ts';
import { withReportSkills } from './report-skills.ts';

export const authoredChapterCount = 7;
export const writingEvidenceSnapshot = (job: Job): string => digest(JSON.stringify(job.sources.map(s => [s.id, s.sha256])));
export type WritingAudit = ModelSelection & { sentences: number; evidenceSnapshot: string; semanticReview: 'model-reviewed' };

export function requireResearchModel(job: Job): ModelSelection {
  if (!job.model) throw Error('医生对话尚未取得主软件的模型，请确认有可用模型后重试');
  return job.model;
}
type Section = BriefDraft['sections'][number];
type Candidate = { text: string; evidence: string[]; paragraph: number };
type Card = { id: string; ref: EvidenceRef; title: string; level: string };
type StreamChunk = { type: 'text-delta'; text: string } | { type: 'finish'; reason: { kind: string; failure?: { status?: number; providerRetryAfterMs?: number } } } | { type: 'block-start' | 'block-end' | 'reasoning-delta' | 'usage' | 'tool-call-delta' };
export interface WritingRuntime {
  stream(options: ModelSelection & {
    system: string; messages: { role: 'user'; content: { type: 'text'; text: string }[] }[];
    maxTokens: number; sessionId?: string; signal: AbortSignal;
  }): AsyncIterable<StreamChunk>;
}

const codes = /(?:\b(?:GLP[ ‑–-]?1|GIP|SGLT[ ‑–-]?2|NCT\d+|PMID\s+\d+|T2DM?|type[ -]?2 diabetes)\b|2\s*型糖尿病)/gi;
const smallNumberWords: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const numeric = (s: string) => (maskExplicitQuantities(s.normalize('NFKC').replace(codes, '').replace(/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)\b(?=\s+(?:(?:randomi[sz]ed|controlled|clinical|prospective)\s+){0,5}(?:trials?|studies|rcts?)\b)/giu, word => String(smallNumberWords[word.toLowerCase()])).replace(/(?<=\d)·(?=\d)/g, '.')
  .replace(/(?<=\d)\s*[,，](?=\d{3}(?!\d))/g, ''))
  .replace(/(?<=\d)\s*[–—~]\s*(?=[-−+]?\d)/g, ' ')
  .replace(/(?<=\d)\s*-\s*(?=\d)/g, ' ')
  .match(/[-−+]?\d+(?:\.\d+)?/g) ?? []).map(n => n.replace(/^\+/, '').replace('−', '-'));

function evidenceCards(job: Job, draft: BriefDraft): Card[] {
  const cited = new Set([
    ...draft.sections.flatMap(s => [...s.refs, ...(s.claimEvidence ?? []).flatMap(c => c.refs)]),
    ...draft.papers.flatMap(p => p.refs), ...(draft.outcomes ?? []).flatMap(o => o.refs),
  ].map(r => r.sourceId));
  const cards: Card[] = [];
  for (const source of job.sources) {
    if (!cited.has(source.id)) continue;
    const split = source.text.split(/\n|(?<=[.!?])\s+(?=[A-Z(])/g);
    const pieces = split.flatMap(line => line.length > 650 ? line.split(/;\s+/g) : [line]);
    for (const quote of [...new Set(pieces.map(s => s.trim()))]) {
      if (quote.length > 650 || quote.length < 3) continue;
      const ref = evidenceRef(source, quote);
      if (!ref?.location) continue;
      cards.push({ id: 'E' + (cards.length + 1), ref, title: source.name, level: source.research?.kind === 'trial' ? '登记，不能支持疗效' : source.acquired ?? '未标注' });
    }
  }
  return cards;
}

const list = (value: unknown, min: number, max: number, label: string): unknown[] => {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw Error(label + ' 数量不符');
  return value;
};
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('正文返回不是对象');
  return value as Record<string, unknown>;
};

export function verifyWrittenGroup(input: unknown, expected: Section[], cards: Card[]): { sections: Section[]; review: unknown[] } {
  const inventory = new Map(cards.map(card => [card.id, card]));
  const review: unknown[] = [];
  const sections = list(input, expected.length, expected.length, '章节').map((entry, index) => {
    const chapter = record(entry);
    const title = expected[index]!.title;
    if (chapter.title !== title) throw Error('章节顺序或标题错误，需为「' + title + '」');
    const sentences = list(chapter.sentences, 2, 12, title).map((value, i) => {
      const row = record(value);
      const label = title + '第' + (i + 1) + '句';
      const text = typeof row.text === 'string' ? row.text.trim() : '';
      if (text.length < 12 || text.length > 420 || /[\r\n\[\]#]|[。！？]./u.test(text) || !/[。！？]$/u.test(text)) {
        throw Error(label + '须是独立中文句子，以句号结束，编号单独提交');
      }
      if (!Number.isInteger(row.paragraph) || Number(row.paragraph) < 1 || Number(row.paragraph) > 6) throw Error(label + '缺段落序号');
      const resolved = list(row.evidence, 1, 12, label + '引文').map(id => {
        const card = typeof id === 'string' && inventory.get(id);
        if (!card) throw Error(label + '含未提供的原文编号 ' + String(id).slice(0, 20));
        return card;
      });
      if (unmatchedConfidenceIntervals(text, resolved.map(card => card.ref)).length) {
        const methods = cards.filter(card => resolved.some(item => item.ref.sourceId === card.ref.sourceId) && confidenceMethodSentences(card.ref.quote).length);
        for (const card of methods) {
          const before = unmatchedConfidenceIntervals(text, resolved.map(item => item.ref));
          if (!resolved.includes(card) && unmatchedConfidenceIntervals(text, [...resolved, card].map(item => item.ref)).length < before.length) resolved.push(card);
        }
      }
      const values = new Set(resolved.flatMap(card => numeric(card.ref.quote)));
      const quotes = resolved.map(card => card.ref.quote);
      const comparable = new Set(quotes.flatMap(quote => quantityTokens(quote, true)));
      const unmatched = [...new Set([
        ...numeric(text).filter(value => !values.has(value)),
        ...quantityTokens(text, true).filter(value => !comparable.has(value)),
        ...unmatchedConfidenceIntervals(text, resolved.map(card => card.ref)),
      ])];
      if (unmatched.length) throw Error(label + '的数字 ' + unmatched.join('、') + ' 未见所列原文。待修句：' + text);
      const checked = [...new Map(resolved.map(card => [card.id, card])).values()];
      review.push({ sentence: review.length + 1, text, evidence: checked.map(card => ({ title: card.title, level: card.level, quote: card.ref.quote })) });
      return { text, refs: checked.map(card => card.ref), paragraph: row.paragraph as Candidate['paragraph'] };
    });
    const paragraphs: string[] = [];
    let current = 0;
    for (const line of sentences) {
      if (line.paragraph !== current && line.paragraph !== current + 1) throw Error(title + '段落序号须从 1 连续增加');
      const text = line.text + ' ' + [...new Set(line.refs.map(ref => '[' + ref.sourceId + ']'))].join(' ');
      if (line.paragraph > current) { paragraphs.push(text); current = line.paragraph; }
      else paragraphs[paragraphs.length - 1] += ' ' + text;
    }
    const claimEvidence = sentences.map(({ text, refs }) => ({ claim: text, refs }));
    return { title, content: paragraphs.join('\n\n'), refs: [], claimEvidence };
  });
  return { sections, review };
}

const authorPrompt = '你是循证医学编辑。根据给定的公开原文为医务人员撰写中文综述，使用自然连续的段落，先讲结论，再讲依据、临床或研究意义和适用边界。参考提纲只是覆盖提示，不是原文，勿照抄或当成证据。稿件应明确区分共同主要复合、组成项、单项死亡和替代机制终点；区分预设、事后、观察性、指南条款和研究建议。避免跨试验直接比较、未经验证的机制归因、把指南目标推断成推荐理由。每句话提供至少一个且不超过八个能完整支持它的 E 编号；无引文的句子不要提交，过多数据拆句。如为综合解读或研究设想，明确标明语气并引支持推理前提的原文。精确数字只能照实际引文，时间和单位一起选相应引文，拿不到就避免写数字。一项研究的一个结局单独成句，多个研究不要挤在一句中。摘要只列出区间但未说明置信水平时，不得自行写成95%置信区间；可只写明确提供的区间或将该水平列为待核对。数字数量或研究结局未能找到对应原句时应省略该数字并说明证据缺口。标题严格按要求，正文句子末尾用中文句号，句中不用其他中文句末标点或方括号。只返回 JSON 数组 [{"title":"指定标题","sentences":[{"text":"独立句子。","evidence":["E1"],"paragraph":1}]}]。每节约三到七句话、两到三段；段号从 1 开始。指南章优先明确中国共识的强度和 ESC 的治疗目标、人群及各自分级，可补 ACC 和 iCARDIO。开头若有完整原文，应同时写清两类药物的症状/功能获益、SUMMIT 事件与死亡的区别，和 CAMEO 的机制信号。原则上减少重复的“目前所给资料”或连续罗列同一类数字。开头先给总判断，用直接试验对照顾及四项结局，说明 SUMMIT 复合终点与单项死亡，接续机制和指南时写明证据边界。其他研究要区分预设、事后、机制、观察和重复入组。研究方法、参考文献和附录由系统生成。';
const reviewPrompt = '逐句独立核对给定中文句子和紧随其后的真实原文，核对效应方向、估计量、单位、时间、组别、适用人群、试验设计和结局层级。若是明确标示的审慎解释、方法建议或研究设想，可用原文支持其出发点；不能把它当指南或已证实的因果结论。医学断言缺依据、方向/单位变了、跨人群外推、把机制写作临床事件、混同复合终点与死亡都必须标为问题。只返回 JSON 对象 {"checked":[所有已逐句审阅的整数编号，按给定顺序],"issues":[{"sentence":编号,"reason":"简短指出具体不支持点"}]}，全部支持时 issues 为空。';

export class ResearchModelUnavailable extends Error {
  constructor(readonly selection: ModelSelection, detail: string) {
    super(`${selection.model} 调用未完成（${detail}）`);
  }
}

export async function modelJson(runtime: WritingRuntime, system: string, payload: unknown, sessionId: string, signal: AbortSignal, maxTokens: number,
  selection: ModelSelection, closeEditorialArray = false): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    let raw = '';
    let finish: Extract<StreamChunk, { type: 'finish' }>['reason'] = { kind: 'no-finish' };
    try {
      for await (const event of runtime.stream({ ...selection, system, messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(payload) }] }], maxTokens, sessionId, signal })) {
        signal.throwIfAborted();
        if (event.type === 'text-delta') raw += event.text;
        if (event.type === 'finish') finish = event.reason;
        if (raw.length > 55000) break;
      }
    } catch {
      signal.throwIfAborted();
      throw new ResearchModelUnavailable(selection, '连接失败');
    }
    signal.throwIfAborted();
    if (raw.length > 55000) throw Error('模型输出超过长度上限');
    const status = finish.failure?.status;
    const delay = finish.failure?.providerRetryAfterMs ?? 1500;
    if (attempt === 0 && !raw && finish.kind === 'error' && status && [429, 502, 503, 504].includes(status) && delay <= 4000) {
      await sleep(Math.max(500, delay), undefined, { signal });
      continue;
    }
    if (finish.kind === 'length' || finish.kind === 'max-tokens') throw Error('模型输出超过长度上限，请缩短返回内容');
    if (finish.kind !== 'stop') throw new ResearchModelUnavailable(selection, status ? `HTTP ${status}` : '连接或输出中断');
    const json = raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
    try { return JSON.parse(json); } catch { /* Check one recoverable editorial format below. */ }
    // An orderly stop may omit just the outer bracket. The caller still checks every chapter and citation.
    if (closeEditorialArray && json.startsWith('[') && json.endsWith('}')) {
      try { return JSON.parse(json + ']'); } catch { /* A broken object or other truncation remains an error. */ }
    }
    throw Error('模型返回格式不是有效 JSON');
  }
  throw new ResearchModelUnavailable(selection, '写作服务暂不可用');
}

export async function writeResearchArticle(runtime: WritingRuntime, job: Job, draft: BriefDraft, parentSignal: AbortSignal): Promise<BriefDraft> {
  if (!job.sessionId) throw Error('正文撰写需要已绑定的医疗会话');
  const selection = requireResearchModel(job);
  const chapters = draft.sections.slice(0, authoredChapterCount);
  const allCards = evidenceCards(job, draft);
  const groups = [chapters.slice(0, 3), chapters.slice(3, 5), chapters.slice(5)];
  const controller = new AbortController();
  const signal = AbortSignal.any([parentSignal, controller.signal]);
  const written = await Promise.all(groups.map(async (group, index) => {
    const ids = new Set(group.flatMap(section => [...section.content.matchAll(/\[(S\d+)\]/g)].map(match => match[1])));
    for (const source of job.sources) {
      if (index === 0 && (/SUMMIT|ESC Guidelines|CAMEO/i.test(source.name) || source.research?.pmid === '43000472')) ids.add(source.id);
      if (index === 2 && (source.research?.kind === 'trial' || /consensus|SUMMIT/i.test(source.name))) ids.add(source.id);
    }
    const cards = allCards.filter(card => ids.has(card.ref.sourceId));
    if (!cards.length) throw Error('可核对原文不足，已保留证据初稿');
    const basis = cards.map(card => [card.id, card.title, card.level, card.ref.quote]);
    const topics = group.map(section => ({ title: section.title, coverage: section.content }));
    let corrections = '';
    let previous: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      signal.throwIfAborted();
      try {
        const repair = attempt >= 2
          ? '优先保证可核查：无法逐项对应原文的数字、置信区间和具体断言一律移除或标为待核对，用有引用的简短定性句代替；仍须保留实际证据与重要局限。问题：'
          : '只修正以下问题，其余已写内容保持。';
        previous = await modelJson(runtime, withReportSkills(authorPrompt), { chapters: topics, basis, ...(corrections ? { corrections: repair + corrections, previous } : {}) }, job.sessionId!, signal, 10000, selection);
        const validated = verifyWrittenGroup(previous, group, cards);
        const review = record(await modelJson(runtime, reviewPrompt, validated.review, job.sessionId!, signal, 5100, selection));
        const checked = list(review.checked, validated.review.length, validated.review.length, '逐句复核');
        if (!checked.every((item, i) => item === i + 1)) throw Error('复核未逐句完成');
        const issues = list(review.issues, 0, validated.review.length, '复核问题');
        if (issues.length) throw Error('逐句复核意见 ' + JSON.stringify(issues).slice(0, 2300));
        return { sections: validated.sections, narrowed: attempt >= 2 };
      } catch (error) {
        signal.throwIfAborted();
        corrections = error instanceof Error ? error.message : '正文核验失败';
      }
    }
    throw Error(group.map(s => s.title).join('、') + '未通过逐句核验。' + corrections);
  })).finally(() => controller.abort());
  const narrowed = written.some(group => group.narrowed);
  const missing = narrowed ? [...draft.missing.slice(0, 29), '正文部分数字或表述因未能对应来源而简化；请结合原文补充并复核。'] : draft.missing;
  return { ...draft, missing, sections: [...written.flatMap(group => group.sections), ...draft.sections.slice(authoredChapterCount)] };
}
