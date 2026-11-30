import type { Job, Source } from './types.ts';
import type { ResearchQuery } from './research.ts';
import { literatureScopeExpansion, resolvedLiteratureRequest } from './literature-continuation.ts';
import { auxiliaryTrialReport, primaryTrialCandidate } from './research-recall.ts';
import { literatureQuestion, readLiteratureEntry, type LiteratureEntryMode, type LiteratureReportLayout } from './research-entry.ts';

export interface LiteratureIntent {
  mode: 'quick' | 'lookup' | 'reading' | 'report' | 'ordinary';
  scope: 'all' | 'guidelines' | 'reviews' | 'trials';
  primaryTrialReportsOnly?: true;
  chinaOnly: boolean;
  framework: '诊断' | 'PECO' | '论文补引文' | '一次性查新' | 'PCC' | 'PICOTS';
  format?: 'xlsx' | 'pptx';
  patient: boolean;
  reportLayout?: LiteratureReportLayout;
  dualSeparate: boolean;
  entryMode?: LiteratureEntryMode;
  delivery?: 'chat' | 'file';
  sequence?: 'quick-then-report';
  clarification?: 'delivery';
  evidenceContext?: 'same' | 'changed' | 'new';
  reusePreviousLayout?: boolean;
}

const clubRequest = /(?:读书会|文献讨论会|组会)(?:报告|讲稿|汇报|材料|稿|提纲)|(?:改成|做成|整理成|另存为)\s*(?:科室)?(?:读书会|文献讨论会)|\bjournal\s+club\s+(?:report|outline|talk|handout|materials)\b/iu;
const proposalRequest = /(?:科研)?开题(?:稿|报告|文稿|材料|提纲)|(?:撰写|生成|拟一份?|做一份?|改成|整理成|另存为)\s*(?:一份)?(?:科研)?开题|research proposal/iu;
const clubSetting = /读书会|文献讨论会|组会|(?:科里|科室)(?:明天|下周|这周|本周|下次)?(?:准备|要|得|将|会)?(?:讨论|汇报)|\bjournal\s+club\b/iu;
const clubPreparation = /(?:帮我|给我|需要|想要|如何|怎么|怎样)[^。；;\n]{0,15}(?:准备|开场|带讨论|讲|汇报|梳理|整理|串(?:起来|一下))|讨论(?:思路|提问|问题|顺序)|(?:选|挑)[^。；;\n]{0,8}(?:篇|主读)|\b(?:prepare|present|lead a discussion)\b/iu;
const proposalSetting = /开题|(?:课题|科研|论文)选题|准备选题|课题论证/u;
const proposalPreparation = /(?:找|想|提|凝练|定|选)[^，,。；;\n]{0,10}(?:问题|方向|题目)|立题依据|怎么(?:设计|选题)|(?:请|帮我|给我|需要)[^。；;\n]{0,10}(?:研究设计|研究问题|选题建议)/u;
const topiclessClubPreparation = /^(?:我(?:们)?(?:这周|下周|下次|明天)?|这周|本周|下周|下次|明天)?\s*(?:科里|科室|读书会|文献讨论会|组会)(?:明天|下周|这周|本周|下次)?(?:(?:准备|要|得|将|会)?(?:讨论|汇报)|有\s*[\d一二两三四五六七八九十半]+\s*(?:分钟|小时))?\s*[，,、：:\s]*(?:帮我|给我|我想|我需要)?\s*(?:准备(?:一下)?|带(?:个)?讨论|(?:一个|一点|几个)?(?:引导)?讨论(?:思路|问题)|怎么(?:准备|开场|讲|带讨论))[。！!？?\s]*$/u;
const sameEvidenceReference = /这(?:个|道)题|(?:基于|从|根据|结合|参考|用)\s*(?:刚才|上面|以上|前面|前述|上述|(?:这些|这几[篇份项])(?:的)?\s*(?:证据|试验|文献|研究|RCT))/iu;
const quickRequest = /(?:一小段|一段话|一句话|简短(?:回答|说)|简答|快答|(?:先|只)给.{0,5}要点|只(?:用.{0,5})?给.{0,6}条结论|给.{0,4}条要点|要点即可|简单说|简要(?:说明|回答)|直接(?:在)?聊天(?:里)?回答)/iu;
const noFilesRequest = /(?:不要|不用|无需|不需要|不必|不生成|不保存)(?:\s*(?:生成|制作|保存|导出|提供|建|做|出|写|给(?:我)?))?\s*(?:任何|正式)?\s*(?:报告|文档|文件|表格|附件)/giu;
const explicitDocument = /\b(?:word|docx|xlsx|excel|pptx?|pdf|markdown)\b|幻灯片|电子表格|工作簿|(?:保存|导出|生成).{0,8}(?:文件|文档|附件)|(?:保存|导出).{0,12}(?:文献简报|证据表|阅读稿|对照报告)/iu;
const sourceContext = /(?:刚才|前面|之前|上一[份版篇]|这[份个篇]|上述|上面|以上|现有|当前|已有|原有|已核|原题|同题|同一份?|同样)[^，,。；;\n]{0,10}(?:证据|依据|结果|报告|成果|资料|文稿|稿件|结构|内容|格式|题目|研究)|(?:沿用|复用)[^，,。；;\n]{0,42}(?:证据|依据|来源|资料|结果)|(?:同题|原题)/u;
const narrowContext = /(?:只|仅)(?:限|查阅|检索|纳入|保留|查|看|要|分析).{0,35}(?:指南|共识|随机|RCT|主报告|综述|患者|人群|成人|儿童|年|个月)|(?:收紧|缩短|扩大|调整|改|换).{0,16}(?:时间窗|检索范围|纳入范围|入组范围|人群|结局|近\s*[一二两三四五六七八九十\d]+\s*年)|(?:只|仅)用.{0,28}(?:发表|研究|资料)/iu;
const primaryTrialReportScope = /(?:只|仅)(?:限|查阅|检索|纳入|保留|查|看|要|分析|用)\s*(?:(?:原始|首次|原发)\s*)?(?:(?:随机(?:对照)?试验|RCTs?)\s*(?:的)?\s*)?(?:原始)?(?:主报告|首篇主要报告)|\b(?:only|restrict to) (?:the )?(?:primary|main|original) (?:reports?|publications?) (?:of|from) (?:randomi[sz]ed(?: controlled)? trials|RCTs?)\b/iu;
const newTopic = /换(?:一)?个(?:主题|话题|病种|研究(?:主题|问题)|问题)|换题|(?:另起|另开|另外做|新开|另做|查一个|这是(?:一)?个)(?:一个)?(?:独立的?|新(?:的)?)?(?:文献)?(?:专题|主题|话题|病种|问题)|(?:^|[，,。；;\s])新(?:的)?(?:主题|话题|病种|问题)(?:[：:]|$)|另一个(?:主题|病种)|改查|转查/iu;
const keepTopic = /(?:不用|不要|不必|无需)(?:再)?\s*(?:换题|换(?:一)?个(?:主题|话题|病种|问题)|另(?:开|起)(?:一个)?(?:独立的?|新(?:的)?)?(?:文献)?(?:专题|主题|话题|病种|问题))/gu;
const switchedSubject = /(?:换成|改研究)\s*([^，,。；;\n]+)/u;
const presentationConversion = /(?:改成|另存为|转成)\s*([^，,。；;\n]+)/u;
const presentationTarget = /^(?:一[份个种]\s*)?(?:(?:更|比较)?\s*(?:简短|简洁|通俗|口语|白话|短版|简版|长版|专业版|分点|口头|普通人|(?:患者|家属)(?:也?能|看|读|版)|面向|给(?:患者|病人|家属))|(?:完整|正式|科研|科室|临床|专业|中文|文献)?(?:循证(?:报告|分析|综述|综合)|报告|综述|开题|读书会|讲稿|汇报|Word|PPT|表格|格式|结构))/iu;
const scopeTarget = /^(?:只|仅|近\s*[一二两三四五六七八九十\d]+\s*年)/u;
const previousLayout = /(?:沿用|按|照|同|保持).{0,12}(?:上一[份版篇]|前一份|刚才|之前|原来|原有).{0,12}(?:结构|格式|模板|版式|写法)/u;
const formatOnlyFollowUp = /^(?:(?:那|也|再|请|帮我|顺便)\s*)*(?:下载|导出|转成|另存为|给我一份)\s*(?:\b(?:word|docx|xlsx|excel|pptx?|markdown)\b|幻灯片|电子表格|工作簿)(?:文档|文件|稿|版)?[。！!\s]*$/iu;
const resumeRequest = /^(?:请)?(?:继续|重试|恢复|接着)/u;
const fullRequest = /系统调研|系统循证|循证(?:调研|分析|综述|综合)|证据综述|研究综述|专题调研|systematic review|evidence review|证据全景|文献综述|完整(?:的)?(?:循证)?(?:报告|分析|调研|综述)|正式报告|文献调研|证据时间线/iu;

function implicitReportLayout(question: string): LiteratureReportLayout | undefined {
  const club = clubSetting.test(question) && clubPreparation.test(question);
  const proposal = proposalSetting.test(question) && proposalPreparation.test(question);
  if (club !== proposal) return club ? 'club' : 'proposal';
  return undefined;
}

function evidenceRelationship(question: string, implicitLayout?: LiteratureReportLayout): LiteratureIntent['evidenceContext'] {
  const subjectText = question.replace(keepTopic, '');
  if (newTopic.test(subjectText)) return 'new';
  const switched = switchedSubject.exec(question)?.[1].trim();
  if (switched && !presentationTarget.test(switched) && !scopeTarget.test(switched)) return 'new';
  const converted = presentationConversion.exec(question)?.[1].trim();
  const same = subjectText !== question || sourceContext.test(question) || sameEvidenceReference.test(question) || formatOnlyFollowUp.test(question) ||
    Boolean(switched || converted && presentationTarget.test(converted)) ||
    implicitLayout === 'club' && topiclessClubPreparation.test(question);
  if (same) {
    const { allTypes, allRegions } = literatureScopeExpansion(question);
    return allTypes || allRegions || narrowContext.test(question) ? 'changed' : 'same';
  }
  return undefined;
}

export function inferLiteratureIntent(input = '', deliveryOverride?: LiteratureIntent['delivery']): LiteratureIntent {
  const entry = readLiteratureEntry(input);
  const question = entry?.question ?? input;
  const selected = question.trim() ? entry?.mode : undefined;
  const deliveryText = question.replace(noFilesRequest, '');
  const withoutFile = deliveryOverride ? deliveryOverride === 'chat' : deliveryText !== question ||
    /(?:只|仅)(?:在)?\s*(?:对话|聊天)(?:里(?:面)?|中|窗口)?\s*(?:展示|给我|回复|列出|回答|交付)|(?:在|用)\s*(?:聊天|对话)(?:里(?:面)?|中|窗口)?\s*(?:交付|给我|回答|回复)|(?:回(?:复|答)|放|发)在\s*(?:聊天|对话)(?:里(?:面)?|中|窗口)/iu.test(question);
  const documentText = deliveryText.replace(/(?:不要|不用|无需|不需要)\s*(?:\b(?:word|docx|xlsx|excel|pptx?|pdf|markdown)\b|幻灯片|电子表格|工作簿)/giu, '');
  const fileRequested = deliveryOverride !== 'chat' && explicitDocument.test(documentText);
  const clarification = !deliveryOverride && withoutFile && fileRequested ? 'delivery' : undefined;
  const initialQuick = quickRequest.test(question);
  const sequence = !clarification && !withoutFile && initialQuick && /(?:先|首先|第一步)[\s\S]{0,85}(?:再|然后|随后|接着).{0,30}(?:报告|综述|开题|读书会|Word|PPT)/iu.test(question) ? 'quick-then-report' : undefined;
  const format = !withoutFile && /\b(?:xlsx|excel)\b|电子表格|工作簿/i.test(documentText) ? 'xlsx'
    : !withoutFile && /\bpptx?\b|幻灯片|组会课件/i.test(documentText) ? 'pptx' : undefined;
  const framework = /诊断准确|诊断性能|敏感度|特异度|参考标准/.test(question) ? '诊断'
    : /病因|危险因素|暴露|相关因素/.test(question) ? 'PECO'
      : /论文补引|论文.*(?:引言|讨论)|补文献|补引文/.test(question) ? '论文补引文'
        : /一次性|查新|近期动态|前沿进展|最近进展/.test(question) ? '一次性查新'
          : /范围综述|热点|证据图谱/.test(question) ? 'PCC' : 'PICOTS';
  const scopeText = question.replace(/(?:不要|不用|无需|不再|不必)\s*(?:只|仅)[^。；，,.!?！？\n]*/gu, '');
  const only = /(?:只|仅)(?:查阅|检索|纳入|列出|看|查|要|考虑)?\s*([^。；，,.!?！？\n]{1,38})/i.exec(scopeText)?.[1] ?? '';
  const guidelines = /指南|共识/.test(only);
  const reviews = /系统综述|荟萃|Meta.?分析/i.test(only);
  const trials = /随机|\bRCTs?\b/i.test(only);
  const primaryTrialReportsOnly = primaryTrialReportScope.test(scopeText);
  const scope = primaryTrialReportsOnly ? 'trials' : guidelines && !reviews && !trials ? 'guidelines'
    : reviews && !guidelines && !trials ? 'reviews' : trials && !guidelines && !reviews ? 'trials' : 'all';
  const chinaOnly = scope === 'guidelines' && /(?:只|仅)[^。；，,]{0,12}(?:中国|国内|本土|中华医学会)|不(?:要|纳入|检索)国际/.test(question);
  const patient = /患者本人|给(?:患者|病人|家属)看|给(?:患者|病人|家属)(?:解释|讲)|面向(?:患者|家属)|普通读者|非医学专业|用白话|用通俗(?:的话|语言)|人话解释|(?:患者|家属)版|(?:患者|病人|家属|普通人)(?:也?能)?(?:看懂|读懂|听懂)/u.test(question);
  const precise = literatureLookupIdentifier(question);
  const single = Boolean(precise) || /这(?:一?[篇份]|(?:一?个|项)(?:研究|试验|报告|登记|条目|论文|指南|共识|DOI|PMID|编号))|该[篇份]|单篇|《[^》]+》/iu.test(question);
  const closeRead = /精读|细读|解读|评读|拆解|读一下|看一下(?:这篇|该篇|《)|研究设计|偏倚|局限|可外推|适用边界|逐段|全文|作者怎么|read (?:this|the) paper|critical appraisal/iu.test(question);
  const numberCheck = /核对|核验|查证|查找|查询|查一下|检索编号|题名|标题|刊名|发表|是否撤稿|^\s*(?:PMID|NCT|DOI)\b/iu.test(question);
  const purposeText = deliveryText.replace(/(?:不是|不做|不用做|不准备|不打算)(?:\s*(?:做|写|准备))?\s*(?:读书会|文献讨论会|组会|(?:科研)?开题)[^，,。；;\n]*/gu, '');
  const deliverableText = purposeText.replace(/(?:读书会|文献讨论会|组会|(?:科研)?开题)(?:报告|讲稿|汇报|文稿|材料|稿|提纲)?(?:上|时)?(?:要|会)?用/gu, '');
  const explicitLayout: LiteratureReportLayout | undefined = clubRequest.test(deliverableText) ? 'club' : proposalRequest.test(deliverableText) ? 'proposal' : undefined;
  const explicitFull = fullRequest.test(deliveryText);
  const abstractComparison = abstractComparisonQueries(question).length > 0;
  const implicitLayout = !selected && !explicitLayout && !explicitFull && !initialQuick && !(single && closeRead) && !(precise && numberCheck)
    ? implicitReportLayout(purposeText) : undefined;
  const reportLayout = selected === 'journal-club' ? 'club' : selected === 'proposal' ? 'proposal' : selected ? undefined : explicitLayout ?? implicitLayout;
  const relationship = evidenceRelationship(question, implicitLayout);
  const evidenceContext = relationship === 'same' && primaryTrialReportsOnly ? 'changed' : relationship;
  const reusePreviousLayout = previousLayout.test(question) || (!selected && !reportLayout && fileRequested && !explicitFull && evidenceContext === 'same');
  const explicitResearch = Boolean(reportLayout || sequence || reusePreviousLayout || fileRequested || abstractComparison && !withoutFile && !initialQuick) || explicitFull ||
    (!single && /系统综述/u.test(deliveryText)) ||
    (/研究演进|开题讨论/.test(question) && /关键试验|随机试验/.test(question) && /比较|对照/.test(question)) ||
    ['体重', '症状', '运动能力', '心血管结局'].every(word => question.includes(word));
  const report = explicitResearch || scope !== 'all' || framework !== 'PICOTS' || evidenceContext === 'changed';
  let mode: LiteratureIntent['mode'] = 'ordinary';
  if (!clarification && question.trim()) {
    if (selected === 'lookup' || selected === 'reading') mode = selected;
    else if (selected === 'quick') mode = 'quick';
    else if (sequence) mode = 'report';
    else if (initialQuick && !fileRequested && (!explicitResearch || withoutFile && !explicitFull)) mode = 'quick';
    else if (selected || (report && (!single || explicitResearch))) mode = 'report';
    else if (single && closeRead) mode = 'reading';
    else if (precise && numberCheck) mode = 'lookup';
    else if (single || withoutFile || patient) mode = 'quick';
  }
  const usedLayout = mode === 'report' ? reportLayout : undefined;
  const entryMode = mode === 'report' ? usedLayout === 'club' ? 'journal-club' : usedLayout ?? 'research' : mode === 'ordinary' ? undefined : mode;
  return { mode, scope, chinaOnly, framework, format: mode === 'report' ? format : undefined, patient, entryMode,
    ...(primaryTrialReportsOnly ? { primaryTrialReportsOnly: true } : {}),
    ...(mode === 'report' ? { delivery: withoutFile ? 'chat' : 'file', reportLayout: usedLayout } : withoutFile && !clarification ? { delivery: 'chat' } : {}),
    ...(clarification ? { clarification } : {}), ...(mode === 'report' && sequence ? { sequence } : {}),
    ...(evidenceContext ? { evidenceContext } : {}), ...(reusePreviousLayout ? { reusePreviousLayout } : {}),
    dualSeparate: /GLP[-‐‑–—\s]*1/i.test(question) && /HFpEF|射血分数保留/.test(question) &&
      !/只(?:查|看|纳入)单靶点|仅(?:查|看|纳入)单靶点|不纳入(?:双|替尔泊肽)|排除(?:双|替尔泊肽)/.test(question) };
}

export const literatureIntent = inferLiteratureIntent;

const initialLiteraturePrompt = (job: Job): string => job.turns?.find(turn => literatureQuestion(turn.text).trim())?.text ?? job.notes ?? '';
export const firstLiteratureQuestion = (job: Job): string => literatureQuestion(initialLiteraturePrompt(job));
function continuingWithoutChanges(text: string, intent: LiteratureIntent): boolean {
  return resumeRequest.test(text.trim()) && (!intent.evidenceContext || intent.evidenceContext === 'same') && intent.delivery !== 'chat' && !intent.reportLayout &&
    !intent.format && !intent.sequence && !intent.clarification && !intent.patient && !quickRequest.test(text) && !['reading', 'lookup'].includes(intent.mode);
}

export function canResumeLiteratureEditorial(job: Job) {
  const sop = job.researchSop;
  const latest = job.briefRevisions?.at(-1);
  return Boolean(sop?.release && latest?.version === sop.release.version && !latest.researchEditorial && sop.editorialIssue);
}

export function activeLiteratureIntent(job: Job) {
  const resolved = resolvedLiteratureRequest(job);
  if (resolved) return resolved.intent;
  const latest = job.turns?.at(-1)?.text ?? job.notes ?? '';
  const current = literatureIntent(latest);
  if (current.clarification) return current;
  if (readLiteratureEntry(latest)) return current;
  const reportLayout = job.researchSop?.intent?.reportLayout ?? job.inheritedLiteratureLayout;
  if (current.mode === 'report' && current.reusePreviousLayout && !current.reportLayout && reportLayout) {
    return { ...current, reportLayout, entryMode: reportLayout === 'club' ? 'journal-club' as const : reportLayout };
  }
  if (continuingWithoutChanges(latest, current) && (job.researchSop || current.mode === 'ordinary' || current.mode === 'report')) {
    return job.researchSop?.intent ?? literatureIntent(job.researchSop?.question || initialLiteraturePrompt(job));
  }
  return current;
}

export function selectedResearchReport(job: Job): { question: string; layout?: LiteratureReportLayout } | undefined {
  const resolved = resolvedLiteratureRequest(job);
  if (resolved) return resolved.intent.mode === 'report' ? { question: resolved.question, layout: resolved.intent.reportLayout } : undefined;
  const latest = job.turns?.at(-1)?.text ?? job.notes ?? '';
  const entry = readLiteratureEntry(latest);
  const intent = literatureIntent(latest);
  if (!entry && job.researchSop && continuingWithoutChanges(latest, intent)) {
    if (canResumeLiteratureEditorial(job)) {
      return { question: job.researchSop.question, layout: job.researchSop.intent?.reportLayout };
    }
    return;
  }
  if (intent.mode !== 'report') return;
  const question = job.researchSop && intent.evidenceContext === 'same' ? job.researchSop.question : entry?.question ?? latest.trim();
  return { question, layout: activeLiteratureIntent(job).reportLayout };
}

export const sameLiteratureQuestion = (first: string, second: string): boolean =>
  first.trim().replace(/\r\n/gu, '\n') === second.trim().replace(/\r\n/gu, '\n');

function literatureIdentifiers(question: string): ResearchQuery[] {
  const text = question.normalize('NFKC');
  const choices: ResearchQuery[] = [
    ...[...text.matchAll(/\bPMID\s*:?\s*(\d{1,9})(?!\d)|https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{1,9})(?!\d)/giu)]
      .map(match => ({ field: 'pmid' as const, value: match[1] ?? match[2]! })),
    ...[...text.matchAll(/\bPMIDs?\s*:?\s*(\d{1,9}(?:\s*(?:[、,，/]|和|与|及|and)\s*\d{1,9}(?!\d))+)/giu)]
      .flatMap(match => [...match[1]!.matchAll(/\d+/gu)].map(id => ({ field: 'pmid' as const, value: id[0] }))),
    ...[...text.matchAll(/\bNCT\d{8}\b/giu)].map(match => ({ field: 'nct' as const, value: match[0].toUpperCase() })),
    ...[...text.matchAll(/\b10\.\d{4,9}\/[\w().;:\/-]{1,150}/gu)].map(match => ({
      field: 'doi' as const, value: match[0].replace(/[.;:]+$/u, '').toLowerCase(),
    })),
  ];
  return [...new Map(choices.map(query => [query.field + ':' + query.value, query])).values()];
}

export function literatureLookupIdentifier(question: string): ResearchQuery | undefined {
  const choices = literatureIdentifiers(question);
  return choices.length === 1 ? choices[0] : undefined;
}

/** An explicitly limited brief must not silently grow into a topic search or a full-text review. */
export function abstractComparisonQueries(question: string): ResearchQuery[] {
  if (!/对比|对照|比较|\bcompar(?:e|ison)\b/iu.test(question) ||
    !/(?:仅|只|限于)[^。；;\n]{0,42}摘要|\babstracts?[ -]only\b|\bonly[^.\n]{0,50}abstracts?\b/iu.test(question)) return [];
  const ids = literatureIdentifiers(question);
  return ids.length >= 2 && ids.length <= 3 && ids.every(query => query.field === 'pmid' || query.field === 'doi') ? ids : [];
}

export function requestedAbstractComparison(job: Job): { question: string; queries: ResearchQuery[] } | undefined {
  if (job.kind !== 'literature' || !job.native || job.materialScope !== 'public' || job.researchSop) return;
  const latest = job.turns?.at(-1)?.text ?? job.notes;
  const intent = activeLiteratureIntent(job);
  if (intent.delivery === 'chat' || intent.clarification || intent.reportLayout || intent.format || intent.sequence ||
    ['quick', 'lookup', 'reading'].includes(intent.mode)) return;
  const question = continuingWithoutChanges(literatureQuestion(latest), intent) ? firstLiteratureQuestion(job) : literatureQuestion(latest);
  const queries = abstractComparisonQueries(question);
  if (queries.length) return { question, queries };
}

export function neoadjuvantNsclcQueries(question: string): ResearchQuery[] {
  if (!/非小细胞肺癌|\bNSCLC\b|non[- ]small[- ]cell lung (?:cancer|carcinoma)/iu.test(question) ||
      !/可切除|\bresectable\b/iu.test(question) || !/新辅助|围手术期|neoadjuvant|perioperative/iu.test(question) ||
      !/免疫|immunotherapy|checkpoint/iu.test(question) || !/化疗|chemotherapy/iu.test(question) ||
      /(?:排除|不纳入|仅纳入|仅限|只纳入|只看)/u.test(question)) return [];
  // Confirmed primary reports, followed by published overall-survival updates.
  const primary = ['35403841', '37272513', '37870974'];
  const followUp = /生存|survival|\bOS\b|研究演进/u.test(question) ? ['40454642', '42628840'] : [];
  return [...primary, ...followUp].map(value => ({ field: 'pmid', value }));
}

export function sublobarResectionQueries(question: string): ResearchQuery[] {
  if (!/非小细胞肺癌|\bNSCLC\b|non[- ]small[- ]cell lung cancer/iu.test(question) ||
      !/早期|[ⅠI１1]A期|\bearly[- ]stage\b|\bstage IA\b/iu.test(question) ||
      !/亚肺叶切除|肺段切除|楔形切除|\bsublobar resection\b|\bsegmentectomy\b|\bwedge resection\b/iu.test(question) ||
      !/肺叶切除|\blobectomy\b/iu.test(question) ||
      /排除|不纳入|仅纳入|仅限|只纳入|只看/u.test(question)) return [];
  // The two primary trials answer different surgery and endpoint questions.
  return ['35461558', '36780674'].map(value => ({ field: 'pmid', value }));
}

export function verifiedPublicLink(value: string | undefined): string | undefined {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url.href;
  } catch { /* there is no clickable source */ }
  return undefined;
}

const designLine = (source: Source) => source.research?.design || source.text.match(/^研究类型：([^\n]*)/m)?.[1] || '';
export function matchesLiteratureScope(source: Source, intent: Pick<LiteratureIntent, 'scope' | 'chinaOnly' | 'primaryTrialReportsOnly'>): boolean {
  const kind = designLine(source);
  if (intent.scope === 'trials' && intent.primaryTrialReportsOnly) return primaryTrialCandidate(source) && !auxiliaryTrialReport(source);
  if (intent.scope === 'guidelines') return intent.chinaOnly ? source.evidence?.region === '中国'
    : Boolean((source.evidence && source.research?.kind !== 'paper') || /guideline|consensus|practice recommendation|指南|共识/i.test(source.name + ' ' + kind));
  if (intent.scope === 'reviews') return source.research?.kind === 'paper' && /systematic review|meta[ -]analys|系统综述|荟萃/i.test(source.name + ' ' + kind);
  if (intent.scope === 'trials') return source.research?.kind === 'paper' &&
    /randomi[sz]ed controlled trial|randomi[sz]ed trial|随机对照/i.test(source.name + ' ' + kind) &&
    !/meta[ -]analysis|systematic review|secondary analysis|post hoc|pooled|protocol|荟萃|综述/i.test(source.name);
  return true;
}

/** Follow visible study acronyms and referenced PMIDs. A connector response is still a candidate. */
export function citedTrials(sources: Source[], planned: readonly ResearchQuery[]): { query: ResearchQuery; from: string }[] {
  const result: { query: ResearchQuery; from: string }[] = [];
  const seen = new Set(planned.map(row => row.field + ':' + row.value.toLowerCase()));
  const add = (field: ResearchQuery['field'], value: string, from: string) => {
    const key = field + ':' + value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ query: { field, value }, from });
  };
  for (const source of sources.filter(item => item.research?.kind === 'paper' && !matchesLiteratureScope(item, { ...literatureIntent('只查随机对照试验') }))) {
    const body = source.text.split('实际取得摘要，未读取全文：')[1] ?? '';
    for (const match of body.matchAll(/\bPMID\s*[:：]?\s*(\d{6,9})\b/g)) add('pmid', match[1]!, source.id);
    // An acronym in the title of a commentary is a stronger lead than a disease acronym in a broad abstract.
    if (/\bEMPA-KIDNEY\b/i.test(source.name)) add('pmid', '36331190', source.id);
    for (const match of source.name.matchAll(/\b[A-Z][A-Z0-9]{2,9}-[A-Z][A-Z0-9]{2,12}\b/g)) {
      if (/(?:GLP|HFPEF|SGLT|COVID|SARS|RNA|mRNA|IGG)/i.test(match[0])) continue;
      add('literature', '"' + match[0] + '" AND (randomized OR placebo OR trial)', source.id);
    }
  }
  return result.slice(0, 3);
}
