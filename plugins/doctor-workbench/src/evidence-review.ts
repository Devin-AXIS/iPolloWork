import { authoredChapterCount } from './research-writing.ts';
import type { BriefDraft, EvidenceRef, EvidenceReview, Job } from './types.ts';
import { quantityQuote, quantityTokens } from './quantity-match.ts';

const object = (x: unknown): Record<string, unknown> => { if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('证据复核表格式不正确'); return x as Record<string, unknown>; };
const text = (x: unknown, name: string, max = 1000) => { if (typeof x !== 'string' || !x.trim() || x.length > max) throw Error(`${name}为空或过长`); return x.trim(); };
const list = (x: unknown, max = 40): unknown[] => { if (!Array.isArray(x) || x.length > max) throw Error('证据复核表项目数量不正确'); return x; };

/** Mechanically checks provenance/coverage mappings. It does not establish medical correctness. */
export function evidenceReview(input: unknown, draft: Pick<BriefDraft, 'sections' | 'faqs' | 'missing' | 'writing'>, job: Job, refs: (x: unknown, required: boolean, path: string) => EvidenceRef[]): EvidenceReview {
  const data = input === undefined ? { coverage: [], quantities: [] } : object(input);
  const coverage = list(data.coverage).map(value => {
    const row = object(value); const requirement = text(row.requirement, '需求项', 300);
    if (row.status !== 'covered' && row.status !== 'gap') throw Error('需求覆盖状态只用covered或gap');
    const sectionTitles = list(row.sectionTitles, 12).map(x => text(x, '对应章节', 100));
    const missingTitles = sectionTitles.filter(title => !draft.sections.some(s => s.title === title));
    const note = text(row.note, '覆盖说明');
    if (job.kind === 'literature' && (missingTitles.length || (row.status === 'covered' && !sectionTitles.length))) {
      return { requirement, sectionTitles: sectionTitles.filter(title => !missingTitles.includes(title)), status: 'gap' as const,
        note: note + '；章节映射未核实' + (missingTitles.length ? '：' + missingTitles.join('、') : '') };
    }
    if (missingTitles.length) throw Error(`需求「${requirement}」指向了不存在的章节`);
    if (row.status === 'covered' && !sectionTitles.length) throw Error(`需求「${requirement}」需指向实际正文，否则标为gap`);
    return { requirement, sectionTitles, status: row.status as 'covered' | 'gap', note };
  });
  if (job.kind === 'literature') {
    const sources = job.sources.filter(source => source.research?.kind === 'paper');
    for (const item of coverage.filter(entry => entry.status === 'covered' && /作者|authors?/i.test(entry.requirement))) {
      const content = draft.sections.filter(section => item.sectionTitles.includes(section.title)).map(section => section.content).join('\n').toLowerCase();
      const missingAuthor = sources.some(source => {
        const first = source.research?.authors?.[0]?.trim().split(/\s+/)[0];
        return !first || !content.includes(first.toLowerCase());
      });
      if (sources.length && missingAuthor) {
        item.status = 'gap';
        item.note += '；对应正文未逐篇列出可核对的作者，或索引未提供作者。';
      }
    }
  }
  const incompleteDetails: string[] = [];
  const quantities = list(data.quantities).map((value, i) => {
    const row = object(value); const citations = refs(row.refs, true, `draft.evidenceReview.quantities[${i}].refs`);
    const requested = text(row.valueText, '数值原文', 160);
    const valueText = /\d/.test(requested) ? citations.map(r => quantityQuote(r.quote, requested, job.kind === 'literature')).find(Boolean) : undefined;
    if (!valueText) throw Error(`数值「${requested}」必须逐字见于对应引文（允许中点小数写法）；请复制完整片段，不要省略中间文字或自行换算`);
    const claim = text(row.claim, '数值所支持的表述', 600);
    const detail = (value: unknown, label: string) => {
      if (job.kind === 'literature' && typeof value === 'string' && !value.trim()) {
        incompleteDetails.push(`「${claim}」的${label}未提供，需复核`);
        return '未提供，需复核';
      }
      return text(value, label);
    };
    return { claim, valueText, conditions: detail(row.conditions, '适用人群与条件'), exceptions: detail(row.exceptions, '例外或待核对条件'), refs: citations };
  });
  const warnings: string[] = [];
  warnings.push(...incompleteDetails);
  if (!coverage.length) warnings.push('尚未提供需求覆盖清单，完整度需人工核对');
  for (const item of coverage.filter(x => x.status === 'gap')) warnings.push(`待补充：${item.requirement}（${item.note}）`);
  if (draft.missing.length) warnings.push('仍有待补充资料，当前成果为部分初稿');
  const sectionsForGenericNumericReview = draft.writing ? draft.sections.slice(authoredChapterCount) : draft.sections;
  const body = [...sectionsForGenericNumericReview.map(s => s.content), ...draft.faqs.map(f => f.answer)].join('\n');
  const values = quantityTokens(body);
  const mapped = new Set(quantities.flatMap(q => quantityTokens(q.valueText)));
  if (job.kind === 'literature') for (const section of draft.sections) for (const item of section.claimEvidence ?? []) {
    const available = new Set(item.refs.flatMap(ref => quantityTokens(ref.quote)));
    for (const token of quantityTokens(item.claim)) if (available.has(token)) mapped.add(token);
  }
  for (const value of new Set(values)) if (!mapped.has(value)) warnings.push(`正文数值「${value}」尚未映射至数值依据表，需复核`);
  if (job.kind === 'literature') {
    for (const section of draft.sections.filter(s => s.refs.length || s.claimEvidence?.length || /试验|研究|患者|术后|生存|复发|疗效|风险|结局|剂量|阈值|trial|patient|treatment|outcome/i.test(s.content))) {
      let remaining = section.content;
      for (const item of section.claimEvidence ?? []) remaining = remaining.replace(item.claim, '');
      remaining = remaining.replace(/【本句部分内容缺少直接引文，待核实】|【本节含未逐项对应原文的表述，需核实】|\[S\d+\]/gu, '');
      if (/[\p{L}\p{N}]/u.test(remaining)) warnings.push(`章节「${section.title}」仍有文字未逐项绑定引文，需复核`);
      if (section.claimEvidence?.some(item => !item.refs.length)) warnings.push(`章节「${section.title}」含未取得依据的说明，需继续核查`);
      for (const item of section.claimEvidence ?? []) for (const warning of item.reviewWarnings ?? []) warnings.push(`章节「${section.title}」：${warning}，需核实`);
    }
    if (draft.sections.some(s => s.claimEvidence?.length)) warnings.push('引文对应仅核验来源片段与数值字面匹配，不证明语义、适用人群或医学结论正确');
  }
  if (job.sources.some(s => s.evidence?.currentness === 'unconfirmed')) warnings.push('来源版本当前性尚未确认，关键推荐使用前需核对是否更新');
  return { coverage, quantities, warnings: warnings.slice(0, 60) };
}
