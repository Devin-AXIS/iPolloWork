import { guidelineSection, timelineSection } from './types.ts';
import { digest } from './materials.ts';
import { hfpefTopic } from './hfpef-synthesis.ts';
import { evidenceRef } from './source-evidence.ts';
import type { BriefDraft, EvidenceRef, Job, Source } from './types.ts';

// The packet contains only bibliographic facts and short verification anchors.
// The linked publication remains the authority. The date is the source review
// date, not the time the task imports the packet.
const reviewedAt = '2026-11-24';
const guidelines = [
  {
    date: '2023-12', name: '国家心力衰竭指南 2023（精简版）',
    publisher: '国家心血管病中心等 · 中国循环杂志 38(12)',
    url: 'https://doi.org/10.3969/j.issn.1000-3614.2023.12.001',
    location: '第1217页，表12',
    anchors: ['慢性 HFpEF 合并肥胖、NYHA 心功能分级 II ~ IV 级', '可以考虑应用司美格鲁肽治疗', 'II b 类', 'B 级'],
    recommendation: 'Ⅱb 类、B 级。慢性 HFpEF 合并肥胖且 NYHA Ⅱ–Ⅳ 级，可考虑司美格鲁肽，目标为减重、改善症状和活动耐量。',
    timeline: '发表的精简版表12已纳入司美格鲁肽，证据讨论援引 STEP-HFpEF。',
  },
  {
    date: '2024-03', name: '中国心力衰竭诊断和治疗指南2024',
    publisher: '中华医学会心血管病学分会等 · 中华心血管病杂志 52(3)',
    url: 'https://csc.cma.org.cn/art/2024/4/18/art_619_56221.html',
    location: '学会发布页（下）· 伴发疾病及合并症的治疗 · 糖尿病',
    anchors: ['可降低糖尿病患者AMI、卒中和心血管死亡的风险'],
    recommendation: '该段讨论的是糖尿病患者心血管风险，不能据此给肥胖 HFpEF 专门治疗赋予推荐等级。本报告不把这里的糖尿病结论移用于 HFpEF。',
    timeline: '用于区分糖尿病合并症讨论和肥胖 HFpEF 专门推荐，不纳入同一疗效分级。',
  },
  {
    date: '2025-11', name: '射血分数保留的心力衰竭诊断与治疗中国专家共识2025',
    publisher: '中国专家共识制定工作组 · 中国循环杂志 40(11)',
    url: 'https://www.ddzxhospital.com/library/up_f/file/20260204/202602041401306305.pdf',
    location: '期刊原版第1052页（PDF第12页），陈述12',
    anchors: ['合并肥胖，伴或不伴 2 型糖尿病', '推荐强度：条件', '证据质量：B', 'BMI ≥ 30 kg/m²', '心血管死亡或心力衰竭恶化的复合终点'],
    recommendation: '条件推荐、证据质量 B。肥胖 HFpEF，伴或不伴 2 型糖尿病。司美格鲁肽用于体重、症状及运动能力，替尔泊肽用于心血管死亡或心衰恶化复合终点及健康状况。BMI≥30 kg/m² 是所引三项试验标准。',
    timeline: '陈述12的证据说明直接连接 STEP-HFpEF、STEP-HFpEF DM 和 SUMMIT，分药物写治疗目标。',
  },
  {
    date: '2026-08-24', name: '2026 iCARDIO Alliance Global Implementation Guidelines on Heart Failure',
    publisher: 'iCARDIO Alliance · Global Cardiology 正式发表版',
    url: 'https://www.globalcardiology.info/site/article/download/117/264',
    location: '期刊第168页（PDF第4页），正式版正文 Recommendation 4-24',
    anchors: ['patients with obesity and HFpEF', 'strongly recommend recommending'],
    recommendation: 'R（Recommend）。适用于肥胖合并 HFpEF 人群。正式版正文说明较 2025 年的 SR（Strongly Recommend）下调，当前主要依据减重、症状、运动能力和生活质量。仍需要较大的事件驱动试验。',
    timeline: '正式版正文确认 4-24 从 SR 改为 R。发布状态与公开征求意见稿分别标注，R 不映射为 ESC 的 IIa。',
  },
  {
    date: '2026-08-28', name: '2026 ESC Guidelines for the management of heart failure',
    publisher: 'European Society of Cardiology · European Heart Journal',
    url: 'https://doi.org/10.1093/eurheartj/ehag100',
    location: '正式期刊指南 §10.1，Recommendation Table 18（期刊第5410页）',
    anchors: ['Semaglutide or tirzepatide should be considered', 'symptomatic HF, LVEF ≥45%', 'BMI ≥30 kg/m²', 'IIa', 'B1', 'regardless of diabetes status', 'reduce body weight', 'improve exercise capacity and QoL'],
    recommendation: 'IIa 类、B1 级。有症状心衰，LVEF≥45%、BMI≥30 kg/m²，不限糖尿病状态。考虑司美格鲁肽或替尔泊肽，目标为减重、改善运动能力和生活质量。推荐条款未把死亡或住院获益列为目标。',
    timeline: '§10.1 表18的参考文献315–317对应两项 STEP 和 SUMMIT。表18的推荐终点与 SUMMIT 的试验复合终点分别阅读。',
  },
] as const;

const publicationNodes = [
  ['2023-08', '37622681', 'STEP-HFpEF（主随机试验）', '症状、体重及运动能力资料进入证据链。'],
  ['2024-04', '38587233', 'STEP-HFpEF DM（主随机试验）', '补充合并2型糖尿病的肥胖 HFpEF 人群。'],
  ['2024-11', '39555826', 'SUMMIT（主随机试验，线上发表）', '补充替尔泊肽的事件证据，复合终点与单项死亡分别解释。'],
  ['2025-07', '39993464', 'Waqas 等（系统综述，刊期）', '比较复合事件与单项结局。此处是综述证据节点，是否被个别指南采纳需要另查其参考文献。'],
  ['2026-02', '41745350', 'Behers 等（系统综述）', '补充总体分析与排除艾塞那肽后的敏感性分析。时间邻近不表示随后发布的指南引用了该综述。'],
] as const;

const snapshotText = (row: typeof guidelines[number]) => [row.name, row.publisher, row.location, ...row.anchors].join('\n');

export function hfpefGuidelineSources(job: Job): Omit<Source, 'id'>[] {
  if (!hfpefTopic(job)) return [];
  return guidelines.flatMap(row => {
    const text = snapshotText(row);
    const sha256 = digest(text);
    return job.sources.some(source => source.sha256 === sha256 && source.url === row.url) ? [] :
      [{ name: row.name, text, sha256, acquired: 'metadata' as const, url: row.url }];
  });
}

export function hfpefGuidelineCorrection(job: Job, candidate: Omit<Source, 'id'>): boolean {
  const row = guidelines.at(-1)!;
  return candidate.url === row.url && candidate.sha256 === digest(snapshotText(row)) &&
    job.sources.some(source => source.url === row.url && source.name === row.name && source.sha256 !== candidate.sha256);
}

function sourceFor(job: Job, row: typeof guidelines[number]) {
  const sha256 = digest(snapshotText(row));
  return job.sources.find(source => source.url === row.url && source.sha256 === sha256);
}

type TimelineNode = { date: string; title: string; summary: string; ref?: EvidenceRef };

export function hfpefGuidelineArticle(job: Job) {
  return guidelines.map(row => {
    const source = sourceFor(job, row);
    return row.name + '。' + (source ? row.recommendation + ' [' + source.id + ']' : '该版本的推荐待核对。');
  }).join('\n\n');
}

export function hfpefGuidelineSections(job: Job): BriefDraft['sections'] {
  if (!hfpefTopic(job)) return [];
  const comparison: string[] = [
    '核验日期 ' + reviewedAt + '。收录期刊或学会发布原文的定位、短引和版本信息，属于本次发布核验快照。不同机构的推荐分级各自保留。',
  ];
  const guideRefs: EvidenceRef[] = [];
  const claims: NonNullable<BriefDraft['sections'][number]['claimEvidence']> = [];
  const timeline: TimelineNode[] = [];
  for (const row of guidelines) {
    const source = sourceFor(job, row);
    const anchors = source ? row.anchors.flatMap(anchor => evidenceRef(source, anchor) ?? []) : [];
    const ref = anchors[0];
    const label = ref ? '[' + ref.sourceId + ']' : '（本任务未保存核验来源）';
    comparison.push([row.name, row.publisher, '发布 ' + row.date, row.location, ref ? row.recommendation + ' ' + label : '依据未入库，本条推荐待核对。'].join('。'));
    if (ref) {
      guideRefs.push(ref);
      claims.push({ claim: row.recommendation, refs: anchors });
    }
    timeline.push({ date: row.date, title: row.name, summary: ref ? row.timeline : '指南来源未入库，关系待核对。', ref });
  }
  comparison.push('版本核查。2026 年 7 月的 iCARDIO 文件为公开征求意见稿。对照采用 8 月 24 日期刊正式版正文 4-24，另核对同期修订说明（DOI 10.4081/cardio.2026.118）。');
  for (const [date, pmid, title, summary] of publicationNodes) {
    const source = job.sources.find(s => s.research?.kind === 'paper' && s.research.pmid === pmid &&
      (s.acquired === 'abstract' || s.acquired === 'fulltext'));
    const ref = source && evidenceRef(source, source.name);
    timeline.push({ date, title, summary: ref ? summary : '本任务未取得可读摘要或全文，节点待核对。', ref });
  }
  timeline.sort((a, b) => a.date.localeCompare(b.date));
  const publicationRefs = timeline.flatMap(node => node.ref ? [node.ref] : []);
  return [
    { title: guidelineSection, content: comparison.join('\n\n'), refs: guideRefs, claimEvidence: claims },
    { title: timelineSection, content: timeline.map(node => node.date + ' · ' + node.title + '。' +
      node.summary + (node.ref ? ' [' + node.ref.sourceId + ']' : '')).join('\n\n'), refs: [],
      claimEvidence: publicationRefs.map(ref => ({ claim: timeline.find(node => node.ref === ref)!.title, refs: [ref] })) },
  ];
}
