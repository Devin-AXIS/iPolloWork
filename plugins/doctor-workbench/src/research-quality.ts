import { matchesLiteratureScope } from './research-intent.ts';
import { numericProvenance } from './research-outcomes.ts';
import { evidenceRef, textBlocks } from './source-evidence.ts';
import type { EvidenceRef, Source } from './types.ts';

export type ResearchQuality = {
  sourceId: string;
  design: string;
  role: string;
  limitation: string;
  certainty: '信息不足' | '存在局限' | '摘要支持初评' | '正文支持初评';
  basis: EvidenceRef;
  status?: '已完成初评' | '资料不足' | '登记背景' | '文件核对';
  methodRefs?: EvidenceRef[];
  limitationRefs?: EvidenceRef[];
};

export type ResearchQualitySummary = { appraised: number; unresolved: number; registry: number; official: number };
type QualitySelection = { basis: EvidenceRef; extraction: { field: string; ref?: EvidenceRef }[] };
type PassageKind = '方法' | '边界' | '结果';
type Passage = { id: string; kind: PassageKind; ref: EvidenceRef };
type QualityPacket = {
  source: Source;
  selection: QualitySelection;
  passages: Passage[];
  reading: '摘要' | '正文' | '正文选段' | '题录';
};

const method = /randomi[sz]|placebo[- ]controlled|double[- ]blind|masked|cross[- ]sectional|prospectiv|retrospectiv|cohort|adjudicat|eligibility|studies were included|meta-analysis|compared with|propensity|enrollment|assign(?:ed|ment)|^methods?\b|using the risk of bias|独立筛选|随机|入组|队列|盲法|对照|系统综述|荟萃|倾向评分/iu;
const explicitLimit = /\blimitations?\b|\brestricts? the precision\b|\bnot (?:centrally|powered|collect|designed|available|performed)|\bdid not control\b|\bwithout (?:central|blind)|\bsmall number of\b|\bwide confidence\b|investigator[- ]reported|loss to follow[- ]up|residual confounding|limit generalizability|局限|间接|探索性|缺失/iu;
const limits = /\bheterogeneity\b|missing data|exploratory|post[- ]hoc|sensitivit(?:y|ies) analys|异质/iu;
const boundary = /eligib|inclusi|exclusi|were excluded|were included|randomly assigned|investigator[- ]reported|primary (?:end ?point|outcome)|follow[- ]up|biomarker|invasively measured|mean difference|入组|排除|随访|外推|主要终点|主要结局/iu;
const result = /\bCI\b|confidence interval|hazard ratio|risk ratio|I[²2]\s*[=:]|结果|置信区间|风险比/iu;

const uniqueRefs = (refs: EvidenceRef[]) => [...new Map(refs.map(ref => [ref.sourceId + '\n' + ref.quote, ref])).values()];
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const checkedText = (value: unknown, minimum: number, maximum: number) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= minimum && text.length <= maximum && !/[<>\r\n\[\]]|https?:\/\//iu.test(text) ? text : '';
};

function located(source: Source, quote: string): EvidenceRef | undefined {
  const ref = evidenceRef(source, quote);
  return ref?.location?.snapshotSha256 === source.sha256 ? ref : undefined;
}

function qualityPacket(source: Source, selection: QualitySelection): QualityPacket {
  const abstract = source.acquired === 'abstract' ? source.text.split(/实际取得摘要，未读取全文[：:]?\s*/u).at(-1) : undefined;
  const blocks = source.evidence?.blocks ?? textBlocks(abstract ?? source.text);
  const sentences = blocks.flatMap(block => {
    const heading = block.heading ?? '';
    if (/^(?:title|license|references?|affiliations?|funding)(?:\b|$)/iu.test(heading) || block.tableRow) return [];
    return block.text.split(/(?<=[.!?])\s+(?=[A-Z])|(?<=[。！？])\s*/u).flatMap(sentence =>
      sentence.length <= 560 ? [sentence] : sentence.split(/;\s+|；/u)).map(text => ({ text: text.trim(), heading }))
      .filter(row => row.text.length >= 20 && row.text.length <= 560);
  });
  const extraction = selection.extraction.flatMap(({ field, ref }) =>
    ref?.location?.snapshotSha256 === source.sha256 && ref.sourceId === source.id &&
    ref.quote !== selection.basis.quote && ref.quote.length <= 560 ? [{ text: ref.quote, field }] : []);
  const available = (kind: PassageKind, values: string[], count: number): Passage[] => {
    const found: Passage[] = [];
    for (const quote of new Set(values)) {
      const ref = located(source, quote);
      if (ref) found.push({ id: `${source.id}-${kind === '方法' ? 'M' : kind === '边界' ? 'L' : 'R'}${found.length + 1}`, kind, ref });
      if (found.length === count) break;
    }
    return found;
  };
  const methods = available('方法', [
    ...sentences.filter(row => /method|方法/iu.test(row.heading) && /studies were included|independently screened|using the risk of bias|randomly assigned|allocation/iu.test(row.text)).map(row => row.text).slice(0, 3),
    ...sentences.filter(row => /methods?(?:\s|$)|方法/iu.test(row.heading) && method.test(row.text)).map(row => row.text).slice(0, 5),
    ...sentences.filter(row => /randomly assigned|prespecified|cohort|were included|performed a (?:systematic|meta-analysis)|enroll/iu.test(row.text)).map(row => row.text),
    ...extraction.filter(row => /人群|干预|样本|主要终点/u.test(row.field) && method.test(row.text)).map(row => row.text),
    ...sentences.filter(row => method.test(row.text)).map(row => row.text),
  ], 5);
  const boundaries = available('边界', [
    ...sentences.filter(row => /limitation|局限/iu.test(row.heading) || explicitLimit.test(row.text)).map(row => row.text).slice(0, 5),
    ...extraction.filter(row => /排除人群|人群|随访|主要终点/u.test(row.field)).map(row => row.text),
    ...sentences.filter(row => boundary.test(row.text)).map(row => row.text),
    ...sentences.filter(row => limits.test(row.text)).map(row => row.text),
  ], 6);
  const results = available('结果', [
    ...extraction.filter(row => /效应量/u.test(row.field)).map(row => row.text),
    ...sentences.filter(row => result.test(row.text)).map(row => row.text),
  ], 3);
  const reading = source.acquired === 'fulltext' ? source.evidence?.selection === 'excerpts' ? '正文选段' : '正文'
    : source.acquired === 'abstract' ? '摘要' : '题录';
  return { source, selection, passages: [...methods, ...boundaries, ...results], reading };
}

const base = (source: Source, selection: QualitySelection) => ({
  sourceId: source.id, basis: selection.basis, design: source.research?.design || source.text.match(/^研究类型：([^\n]+)/m)?.[1] || '待复核',
});

function backgroundQuality(source: Source, selection: QualitySelection): ResearchQuality | undefined {
  if (source.research?.kind === 'trial') {
    const methodRefs = textBlocks(source.text).filter(block => /^研究类型：|^登记状态：/u.test(block.text))
      .flatMap(block => located(source, block.text) ?? []);
    return { ...base(source, selection), status: '登记背景', certainty: '信息不足', basis: methodRefs[0] ?? selection.basis, methodRefs,
      role: '用于确认登记研究的设计或进展。', limitation: '登记方案及进展可供查核。疗效和安全性另查已发布结果。' };
  }
  const citation = selection.extraction.find(item => item.field === '推荐条文与分级')?.ref;
  if (source.acquired === 'fulltext' && matchesLiteratureScope(source, { scope: 'guidelines', chinaOnly: false }) &&
      citation?.sourceId === source.id && citation.location?.snapshotSha256 === source.sha256 && citation.quote !== source.name) {
    return { ...base(source, selection), design: '指南或共识文件', status: '文件核对', certainty: '正文支持初评', basis: citation, methodRefs: [citation],
      role: '用于核对原发布文件的适用人群、推荐表述和分级。',
      limitation: '评述限实际取得的条文。按文件自身分级解释推荐，证据方法与版本当前性需查相应章节。' };
  }
}

export const qualityPrompt =
  '逐篇评价已纳入的公开论文。仅用提供的同一来源片段及实际阅读层级。为每篇写 design（所见研究设计）、role（能回答的具体问题与引用用途）、limitation（影响其解释的具体边界或尚缺的方法）。' +
  '选择一至两个编号填 methodIds，必须来自“方法”片段。选择一至两个“边界”或“结果”片段填 limitationIds；原文没有作者自述局限时，用入组、终点、时点或可见的区间指出直接性或精度边界，未见的方法另外标明待核实。' +
  '摘要不可推断未披露的随机化实施、失访处理或盲法。若提及偏倚工具或结论，明确是研究作者所报告。不要给本次评审授予正式证据等级；不要从期刊信息推定质量。避免不必要的数字。缺少可定位依据的条目留空。' +
  '只返回 JSON 数组，例如 [{"sourceId":"S2","design":"安慰剂对照随机试验","role":"说明目标人群的干预效应与测量范围。","limitation":"现有方法显示的适用范围有限，具体缺失处理待核实。","methodIds":["S2-M1"],"limitationIds":["S2-L1"]}]。';

function evaluateQuality(packet: QualityPacket, item: Record<string, unknown>): ResearchQuality | undefined {
  const design = checkedText(item.design, 3, 145);
  const role = checkedText(item.role, 10, 230);
  const limitation = checkedText(item.limitation, 12, 400);
  const select = (ids: unknown, kind: 'method' | 'limitation') => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 2 || new Set(ids).size !== ids.length) return [];
    const selected = ids.map(id => packet.passages.find(passage => passage.id === id && (kind === 'method' ? passage.kind === '方法' : passage.kind !== '方法')));
    return selected.every(Boolean) ? selected.map(passage => passage!.ref) : [];
  };
  const methodRefs = select(item.methodIds, 'method');
  const limitationRefs = select(item.limitationIds, 'limitation');
  const scope = uniqueRefs([...methodRefs, ...limitationRefs]);
  if (!design || !role || !limitation || !methodRefs.length || !limitationRefs.length ||
      !numericProvenance(design, methodRefs) || !numericProvenance(role, scope) || !numericProvenance(limitation, scope)) return;
  const certainty = packet.reading === '摘要' ? '摘要支持初评' : scope.some(ref =>
    ref.location && !/abstract|^title$/iu.test(ref.location.heading ?? '')) ? '正文支持初评' : '存在局限';
  return { sourceId: packet.source.id, design, role, limitation, certainty, status: '已完成初评',
    basis: methodRefs[0]!, methodRefs, limitationRefs };
}

function abstractTrialAppraisal(packet: QualityPacket): ResearchQuality | undefined {
  if (packet.reading !== '摘要' || /\b(?:pooled|subgroup|secondary analysis|post[- ]hoc|meta-analysis|protocol|extension study)\b/iu.test(packet.source.name)) return;
  const assignment = packet.passages.find(piece => piece.kind === '方法' &&
    /\brandomly assigned\b/iu.test(piece.ref.quote) &&
    /\b(?:patients?|participants?|adults?|children) (?:who|with|aged)\b/iu.test(piece.ref.quote) &&
    /\bor (?:matching )?placebo\b/iu.test(piece.ref.quote));
  const duration = assignment?.ref.quote.match(/\bor (?:matching )?placebo for (\d{1,3}) (weeks?|months?|years?)\b/iu);
  const endpoints = packet.passages.find(piece => piece.kind === '边界' &&
    /\bprimary (?:end ?points?|outcomes?)\b/iu.test(piece.ref.quote));
  if (!assignment || !duration || !endpoints || !packet.passages.some(piece => piece.kind === '结果')) return;

  const population = assignment.ref.quote;
  const hfpef = /heart failure with preserved ejection fraction|\bHFpEF\b/iu.test(population);
  const bmi = /(?:body[- ]mass index|\bBMI\b)(?:\s*\([^)]{1,95}\))?\s+(?:of\s+)?(\d{1,3})\s+or (?:higher|more|greater)\b/iu.exec(population)?.[1];
  const diabetes = /\b(?:and|with|had) type 2 diabetes\b/iu.test(population);
  const eligibility = [bmi ? `体质指数至少为 ${bmi}` : '', diabetes ? '合并 2 型糖尿病' : ''].filter(Boolean);
  const scope = hfpef ? (eligibility.length ? eligibility.join('、') + '的 ' : '') + 'HFpEF 患者'
    : diabetes ? '入组的 2 型糖尿病患者' : '原试验纳入的人群';
  const time = duration[1] + (/^week/iu.test(duration[2]) ? ' 周' : /^month/iu.test(duration[2]) ? ' 个月' : ' 年');
  const reported = endpoints.ref.quote;
  const symptom = /\bKCCQ(?:-CSS)?\b|cardiomyopathy questionnaire clinical summary score/iu.test(reported);
  const weight = /\b(?:change in (?:body )?weight|body weight change)\b/iu.test(reported);
  const endpoint = symptom && weight ? '患者报告的症状与活动受限、体重变化' : symptom ? '患者报告的症状与活动受限' :
    weight ? '体重变化' : '摘要规定的主要结局';
  const design = '安慰剂对照随机试验';
  const role = `可比较${scope}接受试验干预或安慰剂 ${time} 后，${endpoint}在两组间的差异。`;
  const limitation = (symptom || weight) && !/\bdeath\b|\bmortality\b|\bhospitali[sz]ation\b/iu.test(reported)
    ? '所引主要结局限于上述评估内容，不能单独回答长期住院或死亡。完整分配和缺失数据处理待查正文。'
    : '将结论限于原入组人群、时间窗及所定义的主要结局。完整分配和缺失数据处理待查正文。';
  const appraisal = { sourceId: packet.source.id, design, role, limitation, methodIds: [assignment.id], limitationIds: [endpoints.id] };
  return evaluateQuality(packet, appraisal);
}

type QualityRequest = (instructions: string, records: {
  id: string; title: string; reading: QualityPacket['reading']; passages: { id: string; kind: PassageKind; quote: string; location?: string }[];
}[]) => Promise<unknown>;

export async function assessResearchQuality(rows: { source: Source; screening: QualitySelection }[], request: QualityRequest): Promise<ResearchQuality[]> {
  const saved = new Map<string, ResearchQuality>();
  const pending = rows.flatMap(({ source, screening }) => {
    const fixed = backgroundQuality(source, screening);
    if (fixed) { saved.set(source.id, fixed); return []; }
    return [qualityPacket(source, screening)];
  });
  const assessable = pending.filter(row => row.reading !== '题录' && row.passages.some(item => item.kind === '方法') && row.passages.some(item => item.kind !== '方法'));
  for (let attempt = 0; attempt < 2; attempt++) {
    const group = assessable.filter(row => !saved.has(row.source.id));
    if (!group.length) break;
    const raw = await request(qualityPrompt + (attempt ? '本批只包括上一轮未通过的条目；核对编号类别与来源，去掉片段不能支持的具体数字。' : ''),
      group.map(row => ({ id: row.source.id, title: row.source.name, reading: row.reading,
        passages: row.passages.map(item => ({ id: item.id, kind: item.kind, quote: item.ref.quote, location: item.ref.location?.heading })) })));
    const output = Array.isArray(raw) ? raw.map(record) : [];
    for (const row of group) {
      const matches = output.filter(item => item.sourceId === row.source.id);
      if (matches.length !== 1) continue;
      const checked = evaluateQuality(row, matches[0]!);
      if (checked) saved.set(row.source.id, checked);
    }
  }
  for (const row of pending) {
    if (saved.has(row.source.id)) continue;
    const abstractAppraisal = abstractTrialAppraisal(row);
    if (abstractAppraisal) { saved.set(row.source.id, abstractAppraisal); continue; }
    const refs = row.passages.filter(item => item.kind === '方法').slice(0, 2).map(item => item.ref);
    saved.set(row.source.id, { ...base(row.source, row.selection), status: '资料不足', certainty: '信息不足',
      basis: refs[0] ?? row.selection.basis, methodRefs: refs, role: refs.length ? '可回查已定位的方法片段，仍需复核其在本题中的用途。' : '用于识别文献和组织后续查核。',
      limitation: assessable.includes(row) ? '已定位部分方法或边界，自动初评未通过对应引文或字段核对。请沿原件复核。'
        : `本次所获${row.reading}缺少可同时定位的研究方法和解释边界，暂缓评价。` });
  }
  return rows.map(row => saved.get(row.source.id)!);
}

export function summarizeResearchQuality(rows: ResearchQuality[]): ResearchQualitySummary {
  return {
    appraised: rows.filter(row => row.status === '已完成初评').length,
    unresolved: rows.filter(row => row.status === '资料不足').length,
    registry: rows.filter(row => row.status === '登记背景').length,
    official: rows.filter(row => row.status === '文件核对').length,
  };
}

export function qualityEvidenceRefs(row: ResearchQuality): EvidenceRef[] {
  return uniqueRefs([...row.methodRefs ?? [], ...row.limitationRefs ?? []]);
}

export function verifiedQualityNumbers(rows: ResearchQuality[]): boolean {
  return rows.every(row => {
    if (row.status !== '已完成初评') return true;
    const refs = qualityEvidenceRefs(row);
    return Boolean(row.methodRefs?.length && row.limitationRefs?.length && refs.every(ref => ref.sourceId === row.sourceId) &&
      numericProvenance(row.design, row.methodRefs) && numericProvenance(row.role, refs) && numericProvenance(row.limitation, refs));
  });
}
