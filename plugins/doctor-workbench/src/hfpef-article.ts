import { hfpefGuidelineArticle, hfpefGuidelineSections } from './hfpef-guidelines.ts';
import { attemptStatus } from './research-status.ts';
import type { hfpefDepth } from './hfpef-depth.ts';
import type { hfpefSynthesis } from './hfpef-synthesis.ts';
import { evidenceRef } from './source-evidence.ts';
import type { BriefDraft, EvidenceRef, Job, Source } from './types.ts';

import { articleOpening } from './types.ts';
type Synthesis = NonNullable<ReturnType<typeof hfpefSynthesis>>;
type Section = BriefDraft['sections'][number];

function citations(refs: EvidenceRef[]) {
  return [...new Set(refs.map(ref => '[' + ref.sourceId + ']'))].join(' ');
}

function bibliography(source: Source) {
  const r = source.research;
  const counts = r?.authors?.length && r.authorCount && r.authorCount > r.authors.length
    ? ' 等（已保存前 ' + r.authors.length + ' 条；来源返回 ' + r.authorCount + ' 条作者条目，可能包含团体作者或不完整）' : '';
  const authors = r?.authors?.join(', ');
  const acquisition = source.acquired === 'abstract' ? '已读摘要' : source.acquired === 'fulltext' ? '已核对所引正文段落或表格' :
    r?.kind === 'trial' ? '试验登记，用于身份核验' : r ? '题录' : '已存发布版本及短引';
  return '- [' + source.id + '] ' + [
    authors && authors + counts, source.name, r?.journal, r?.year, !r && source.text.split('\n')[1],
    r?.doi && 'DOI ' + r.doi, r?.pmid && 'PMID ' + r.pmid, r?.nctIds.join('、'),
    acquisition, source.url,
  ].filter(Boolean).join(' · ');
}

const paragraphs = (chunks: { content: string; ref: EvidenceRef }[]) => chunks.map(chunk => chunk.content);
const references = (chunks: { content: string; ref: EvidenceRef }[]) => chunks.map(chunk => chunk.ref);

export function hfpefArticle(job: Job, evidence: Synthesis, depth: ReturnType<typeof hfpefDepth>): Section[] {
  const [overview] = evidence.sections;
  const [guides, timeline] = hfpefGuidelineSections(job);
  const available = depth.evidence.filter(row => row.status === '已取得依据');
  const events = available.find(row => row.outcome === '心血管结局');
  const [symptoms, functionAndWeight, composite, reviewComparison] = overview.content.split('\n\n');
  const paperChapters = evidence.papers.map(paper => {
    const [category, label] = paper.studyType.split(' · ');
    const name = category === '系统综述与荟萃分析' ? label : category;
    const results = available.filter(row => row.studyType === name + ' 主随机试验');
    const findings = results.map(row => row.finding).join('');
    return name + '。' + paper.finding.replace('四项结局见前表。', findings || '可比较的终点数值仍待核对。') + ' ' + citations(paper.refs);
  });
  const direct = available.filter(row => row.studyType === 'SUMMIT 主随机试验' && ['体重', '运动能力'].includes(row.outcome));
  const directText = direct.length === 2 ? 'SUMMIT 的两个关键次要终点同样有改善。' + direct.map(row => row.finding).join('') + ' ' + citations(direct.flatMap(row => row.refs)) : '';
  const directClaims = direct.length === 2 ? direct.map(row => ({ claim: row.finding, refs: row.refs })) : [];
  const related = [
    { pmid: '38599221', anchor: /prespecified pooled analysis of the STEP-HFpEF and STEP-HFpEF DM trials/i,
      text: '两项 STEP 的预设合并分析。用原试验参与者再估计症状、体重和步行能力，帮助检查结果的一致性。与两项主试验共用参与者，纳入证据统计时应去重。' },
    { pmid: '39222642', anchor: /post-hoc pooled, participant-level analysis of four randomised, placebo-controlled trials/i,
      text: 'SELECT、FLOW 和两项 STEP 的事后合并分析。它补充司美格鲁肽的心衰事件线索，但涉及不同原始入组条件和用药剂量。应与面向肥胖 HFpEF 的直接随机试验证据分开解读，也要避免和 STEP 重复计数。' },
  ];
  const relatedRefs: EvidenceRef[] = [];
  const relatedParagraphs = related.map(row => {
    const source = job.sources.find(s => s.research?.pmid === row.pmid && (s.acquired === 'abstract' || s.acquired === 'fulltext'));
    const match = source?.text.match(row.anchor);
    const ref = source && match ? evidenceRef(source, match[0]) : undefined;
    if (!ref) return 'PMID ' + row.pmid + ' 的合并分析尚未核对到可读方法原文，暂不纳入综合。';
    relatedRefs.push(ref);
    return row.text + ' ' + citations([ref]);
  });
  const extraRefs = references([...depth.scope, ...depth.events, ...depth.safety, ...depth.pooled, ...depth.related, ...depth.network,
    ...depth.recommendations, ...depth.monitoring, ...depth.watch]);
  const cited = new Set([...extraRefs, ...direct.flatMap(row => row.refs), ...overview.refs, ...evidence.papers.flatMap(paper => paper.refs), ...guides.refs, ...relatedRefs].map(ref => ref.sourceId));
  const trialNcts = new Set(evidence.papers.flatMap(paper => paper.studyType.match(/NCT\d+/g) ?? []));
  const sources = job.sources.filter(source => cited.has(source.id) ||
    (source.research?.kind === 'trial' && source.research.nctIds.some(nct => trialNcts.has(nct))));
  const bibliographyText = sources.map(bibliography).join('\n');
  const executed = (job.researchAttempts ?? []).filter(attempt => ['found', 'duplicate', 'empty', 'partial'].includes(attemptStatus(attempt)));
  const services = [...new Set(executed.flatMap(attempt => attempt.searchTrace?.services.filter(service => service.status === 'ok').map(service => service.name) ?? []))];
  const dates = [...new Set(executed.map(attempt => attempt.at.slice(0, 10)))].sort();
  return [
    { title: articleOpening, content: [
      symptoms.replace('的52周KCCQ-CSS结果方向一致', '在 52 周时都显示堪萨斯城心肌病问卷临床摘要评分（KCCQ-CSS）较安慰剂改善'),
      functionAndWeight + (directText ? '\n\n' + directText : ''),
      composite,
      ...paragraphs(depth.scope),
    ].join('\n\n'), refs: [...overview.refs, ...direct.flatMap(row => row.refs), ...references(depth.scope)], claimEvidence: directClaims },
    { title: '证据脉络与研究联系', content: [
      evidence.checkedTrials === 3
        ? '研究先回答患者能否感觉更好、活动更多。2023 年 STEP-HFpEF 提供症状、体重和运动能力的随机证据。2024 年糖尿病专门试验补上合并 2 型糖尿病的适用范围。同年公布的 SUMMIT 把证据推进到预设心衰事件复合终点。 ' + citations(available.flatMap(row => row.refs))
        : '当前主试验资料尚未核齐。症状、体重、运动能力和事件证据按各试验已取得的实际结果解读。',
      guides.refs.length === 5 && evidence.checkedTrials === 3
        ? '指南吸收的目标并不完全一致。2025 年中国共识分药物描述结局。2026 年 ESC 表 18 直接引用三项主试验，其推荐目标列的是体重、运动能力和生活质量。综述在时间线上的位置只表示发表先后。某份指南是否直接采纳这些综述，仍需核对其参考文献。 ' + citations(guides.refs.slice(-3))
        : '具体指南是否援引试验、采用哪些结局以及如何定级，按附录已核对的发布条文确认。',
    ].join('\n\n'), refs: [] },
    { title: '指南与专家共识', content: [hfpefGuidelineArticle(job), ...paragraphs(depth.recommendations)].join('\n\n'),
      refs: [...guides.refs, ...references(depth.recommendations)] },
    { title: '系统综述与关键试验', content: [...paperChapters,
      ...paragraphs(depth.events),
      ...paragraphs(depth.safety),
      ...paragraphs(depth.network),
      '两篇综述的结果针对不同问题。除了药物差异，还应核对研究重叠、HFpEF定义及合并终点与单项终点的差异。' + '\n\n' +
      '综合解读。' + reviewComparison.replace(/^综述为何不同。|^综述。/u, ''),
      '跨试验时需要并列人群、时间和终点层级。' +
        (events ? ' SUMMIT 的心衰恶化复合终点与单项死亡、单项住院应分别解读。 ' + citations(events.refs) : ''),
    ].join('\n\n'), refs: [...references([...depth.events, ...depth.safety, ...depth.network]), ...overview.refs].slice(0, 8) },
    { title: '其他相关研究', content: [...relatedParagraphs, ...paragraphs([...depth.pooled, ...depth.related]), ...(depth.related.length < 3 ? ['SELECT 亚组、机制试验或真实世界研究中仍有待核对条目，以实际返回摘要为准。'] : [])].join('\n\n'),
      refs: [...relatedRefs, ...references([...depth.pooled, ...depth.related])] },
    { title: '证据空白与研究方向', content: [
      '临床事件。需要更长随访和事件驱动试验，分别报告心血管死亡、心衰住院和紧急就诊，评估停药后的持续效果。',
      '人群和比较。现有直接证据主要来自肥胖表型。值得预设按糖尿病状态、LVEF、BMI 及衰弱状态分层的分析，评估中国人群的外部适用性，并通过直接比较研究评估不同药物。',
      '研究设计。事件驱动试验应按预期事件率、目标效应和失访率计算样本量。停药后可用随机撤药或延伸队列区分体重反弹和症状回落。体成分研究可同时记录双能 X 线吸收测定、握力与步速。联合策略可预设背景 SGLT2 抑制剂分层或析因设计。',
      ...paragraphs(depth.watch),
      ...(depth.watch.length < 3 ? ['三项后续试验的登记尚未全部核对。'] : []),
      '综述缺口。当前未逐篇完成综述全文和补充材料筛选、原始试验重叠及偏倚评估。全文缺口。方法、各项不良事件、缺失数据和预设分析仍需核对。有关每条证据的具体限制见附录。',
    ].join('\n\n'), refs: [...overview.refs, ...references(depth.watch)] },
    { title: '临床落地与科研协作建议', content: [
      '病例讨论。先核对肥胖表型、症状、LVEF、糖尿病状态和合并治疗，再明确讨论目标是减重、症状和活动能力，还是减少心衰事件。针对具体病例，由临床团队核对现行指南、当地说明书和适用条件。',
      ...paragraphs(depth.monitoring),
      '科研协作。可由心衰与内分泌团队共拟方案，基线和随访记录体重、KCCQ-CSS、6 分钟步行距离、合并用药及停药原因。将心衰住院、紧急就诊与死亡分别定义和核查。上述做法可作为质量改进或研究方案草案，需经本地评审。',
    ].join('\n\n'), refs: references(depth.monitoring) },
    { title: '检索策略与证据范围', content: [
      (dates.length ? '已完成检索日期 ' + dates.join('、') + '。' : '当前没有可核验的完成检索日期。') +
        (services.length ? '记录到的论文检索服务包括 ' + services.join('、') + '。' : '') +
        '本报告以 GLP-1 类疗法、肥胖 HFpEF 和原题四项结局为范围，优先定位近五年主试验和系统综述的 PMID，再核对相关合并分析、试验登记及指南发布版本。',
      '纳入可核对的成人肥胖 HFpEF 直接对照试验及相关合并、队列与机制资料。直接疗效、间接证据及登记分开。排除动物研究和缺乏原始出处的宣传数据。近五年为目标范围，主要按已知标识定向核对。',
      '实际核对 ' + evidence.checkedTrials + ' 篇主试验及 ' + evidence.checkedReviews + ' 篇综述的可用资料。' +
        '综述范围受实际取得的索引、摘要和版本快照约束，检索日志不代表穷尽式筛查。登记用于试验身份核对，原始查询和取得范围见附录。',
    ].join('\n\n'), refs: [] },
    { title: '完整参考文献', content: bibliographyText || '本任务尚无已核对并用于正文的参考文献。', refs: [] },
    { title: '免责声明', content: '本报告用于医学循证研读、科室讨论与研究设计。全文核对、正式偏倚评估、统计分析及研究伦理须另行完成。文献结论、指南条款和适用范围应由医务人员结合原文及患者情况复核。本稿不作为个体用药或诊疗决定。', refs: [] },
    guides, timeline,
  ];
}
