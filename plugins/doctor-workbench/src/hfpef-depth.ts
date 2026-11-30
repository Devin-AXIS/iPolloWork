import { digest } from './materials.ts';
import { evidenceRef } from './source-evidence.ts';
import type { EvidenceRef, Job, OutcomeEvidence, Source } from './types.ts';

const weight = 'At 52 weeks, the mean percent change in body weight was −13.9% in the tirzepatide group and −2.2% in the placebo group (between-group difference, −11.6 percentage points; 95% CI, −12.9 to −10.4; P<0.001).';
const walk = 'The mean increase in the 6-minute walk distance was 26.0 m in the tirzepatide group and 10.1 m in the placebo group (between-group median difference, 18.3; 95% CI, 9.9 to 26.7; P<0.001)';
const admission = '0.44 (95% CI, 0.22 to 0.87)';
const summit = {
  name: 'SUMMIT 主论文 · 表2及结果段',
  origin: 'Packer 等 · N Engl J Med 2025;392:427–437 · DOI 10.1056/NEJMoa2410027 · NCT04847557 · 第432–433页',
  url: 'https://doi.org/10.1056/NEJMoa2410027',
  excerpt: [weight, walk, admission, 'intensification of oral diuretic therapy'],
  acquired: 'fulltext',
} as const;
const acc = {
  name: 'Management of Heart Failure With Preserved Ejection Fraction: 2026 ACC Expert Consensus Decision Pathway',
  origin: 'Kittleson 等 · JACC 2026 · 2026-07-23 在线发表 · DOI 10.1016/j.jacc.2026.06.018 · 肥胖与肠促胰素疗法段',
  url: 'https://www.jacc.org/doi/full/10.1016/j.jacc.2026.06.018',
  excerpt: ['Semaglutide and tirzepatide have been evaluated in individuals with symptomatic HFpEF'],
  acquired: 'metadata',
} as const;
const hfa = {
  name: 'Pharmacological treatment for patients with obesity and heart failure: Focus on glucagon-like peptide-1 receptor agonists',
  origin: 'Monzo 等 · Eur J Heart Fail 2025;27:2465–2479 · DOI 10.1002/ejhf.70082 · Practical considerations',
  url: 'https://onlinelibrary.wiley.com/doi/10.1002/ejhf.70082',
  excerpt: ['Close monitoring of blood pressure, renal function, and volume status is strongly advised', 'Nutritional status and risk of sarcopenia and cachexia'],
  acquired: 'metadata',
} as const;
const snapshot = (row: typeof summit | typeof acc | typeof hfa) => [row.name, row.origin, ...row.excerpt].join('\n');

export function hfpefDepthSources(job: Job): Omit<Source, 'id'>[] {
  return [summit, acc, hfa].flatMap(row => {
    const text = snapshot(row);
    const sha256 = digest(text);
    return job.sources.some(s => s.sha256 === sha256 && s.url === row.url)
      ? [] : [{ name: row.name, url: row.url, text, sha256, acquired: row.acquired }];
  });
}

export function summitCorrection(job: Job, source: Omit<Source, 'id'>): boolean {
  return source.url === summit.url && source.sha256 === digest(snapshot(summit)) &&
    job.sources.some(entry => entry.name === summit.name && entry.url === 'https://doi.org/10.1056/NEJMoa2400277');
}

export const hfpefWatchTrials = [
  ['NCT07037459', 'MARITIME-HF'],
  ['NCT07567001', 'HF-POLARIS'],
  ['NCT06678841', 'ELEVATE-HFpEF'],
] as const;

const textRef = (source: Source | undefined, pattern: RegExp) => {
  const quote = source?.text.match(pattern)?.[0];
  return source && quote ? evidenceRef(source, quote) : undefined;
};
const cite = (ref: EvidenceRef) => ' [' + ref.sourceId + ']';
const paragraph = (content: string, ref: EvidenceRef | undefined) => ref ? [{ content: content + cite(ref), ref }] : [];

export function hfpefDepth(job: Job, outcomes: OutcomeEvidence[]) {
  const clinicalTrial = outcomes.find(row => row.studyType === 'SUMMIT 主随机试验' && row.status === '已取得依据');
  const paper = (pmid: string) => job.sources.find(s => s.research?.pmid === pmid && (s.acquired === 'abstract' || s.acquired === 'fulltext'));
  const source = (row: typeof summit | typeof acc | typeof hfa) =>
    job.sources.find(s => s.url === row.url && s.sha256 === digest(snapshot(row)));
  const full = source(summit);
  const strengthened = [
    { outcome: '体重', anchor: weight, finding: '关键次要终点，体重变化组间差 −11.6 个百分点（95% CI −12.9 至 −10.4）。' },
    { outcome: '运动能力', anchor: walk, finding: '关键次要终点，6 分钟步行距离组间中位差为 18.3 米，方向有利于替尔泊肽（95% CI 9.9 至 26.7）。' },
  ] as const;
  const evidence = outcomes.map(row => {
    const result = strengthened.find(entry => entry.outcome === row.outcome);
    const ref = full && clinicalTrial && row.studyType === 'SUMMIT 主随机试验' && result ? evidenceRef(full, result.anchor) : undefined;
    return ref && result ? { ...row, status: '已取得依据' as const, finding: result.finding, refs: [ref] } : row;
  });

  const safety = [
    ...paragraph('安全性口径应分开。STEP-HFpEF 中严重不良事件比例为 13.3% 对 26.7%。', textRef(paper('37622681'), /13\.3%[\s\S]{0,95}?26\.7%/i)),
    ...paragraph('STEP-HFpEF DM 中严重不良事件为 17.7% 对 28.8%。', textRef(paper('38587233'), /17\.7%[\s\S]{0,95}?28\.8%/i)),
    ...paragraph('SUMMIT 因不良事件停药为 6.3% 对 1.4%，主要为胃肠道反应。此项与 STEP 的严重不良事件属于不同指标，不能横向比较安全性。', textRef(paper('39555826'), /mainly gastrointestinal[\s\S]{0,155}?1\.4%/i)),
  ];
  const events = [
    ...paragraph('SUMMIT 心衰恶化 29/364 对 52/367，HR 0.54（95% CI 0.34–0.85）。心血管死亡 8/364 对 5/367，HR 1.58（95% CI 0.52–4.83）。死亡样本少，区间同时包含可能获益和可能伤害。',
      textRef(paper('39555826'), /Worsening heart-failure events occurred in 29 patients[\s\S]{0,370}?0\.52 to 4\.83/i)),
    ...paragraph('SUMMIT 的心衰恶化包括住院、紧急静脉治疗和口服利尿剂强化。住院成分 HR 0.44（95% CI 0.22–0.87），应按组成项解读。', full && evidenceRef(full, admission)),
  ];
  const pooled = [
    ...paragraph('STEP 预设合并分析将两项 STEP 受试者重新分析。52 周 KCCQ-CSS 组间差 +7.5 分（95% CI 5.3–9.8），体重 −8.4 个百分点（95% CI −9.2 至 −7.5）。合并提高估计精度，参与者仍来自原来的两项随机试验。',
      textRef(paper('38599221'), /7[·.]5\s*points[\s\S]{0,255}?7[·.]5\s*\]/i)),
    ...paragraph('SELECT、FLOW 与两项 STEP 的事后合并分析有 3743 人，部分仅有研究者报告的 HFpEF 病史。复合终点 HR 0.69（95% CI 0.53–0.89），心衰恶化 HR 0.59（95% CI 0.41–0.82），单项心血管死亡 HR 0.82（95% CI 0.57–1.16）。该复合结局的心衰恶化定义与 SUMMIT 不完全一致。',
      textRef(paper('39222642'), /0[·.]69\s*\[95% CI 0[·.]53[–-]0[·.]89\][\s\S]{0,400}?0[·.]57[–-]1[·.]16/i)),
  ];
  const scope = paragraph('试验人群不同。两项 STEP 的 LVEF 门槛为 45%，BMI 至少 30，NYHA Ⅱ–Ⅳ 级。SUMMIT 的 LVEF 门槛为 50%。证据主要适用于肥胖表型；较低 BMI、失代偿期或较低 LVEF 人群需另找直接证据。',
    textRef(paper('38599221'), /left ventricular ejection fraction of at least 45%[\s\S]{0,105}?class II-IV symptoms/i));
  const related = [
    ...paragraph('SELECT 的预设心衰亚组纳入有动脉粥样硬化性心血管疾病且超重或肥胖的人群。HFpEF 亚组 MACE HR 0.69（95% CI 0.51–0.91），心衰复合结局 HR 0.75（95% CI 0.52–1.07）。后者估计不精确；与四项事后合并分析共享 SELECT 受试者。',
      textRef(paper('39181597'), /0[·.]69[\s\S]{0,115}?0[·.]75[\s\S]{0,55}?1[·.]07/i)),

    ...paragraph('CAMEO-SEMA。81 人的机制随机试验，52 周低强度运动的肺动脉楔压组间差 −10.6 mmHg（95% CI −13.3 至 −8.0）。这是侵入性血流动力学终点，为充盈压改善提供直接依据。样本量和终点设计无法回答住院或死亡。',
      textRef(paper('43000472'), /estimated difference, [-−]10\.6 mmHg; 95% CI: [-−]13\.3 to [-−]8\.0/i)),
    ...paragraph('JAMA 理赔数据库队列。替尔泊肽对司美格鲁肽的心衰住院或全因死亡复合结局 HR 0.86（95% CI 0.70–1.06）。倾向评分加权后仍可能有残余混杂，区间跨越 1，不能确立优效或等效，也不能把代理对照当随机安慰剂。',
      textRef(paper('40886075'), /0\.86\s*\[95% CI, 0\.70[–-]1\.06\]/i)),
  ];
  const networkPaper = paper('40553959');
  const network = paragraph('网络 Meta 分析补充间接比较。结局口径、药物及人群会影响网络可交换性，间接排名无法证明某药在肥胖 HFpEF 中优于另一药。',
    textRef(networkPaper, /network meta-analysis \(NMA\)/i));
  const recommendations = [
    ...paragraph('ACC 2026 HFpEF 专家决策路径（2026 年 7 月 23 日）。以症状性 HFpEF 合并肥胖的三项试验为依据，把肠促胰素类疗法放在合并症和表型管理中讨论，保留专家路径的属性及正式 DOI。', source(acc) && evidenceRef(source(acc)!, acc.excerpt[0])),
    ...paragraph('EJHF 2025 专家共识强调血压、肾功能和容量状态监测。它用于指导复核和随访讨论，证据分级沿用各发布机构自己的体系。', source(hfa) && evidenceRef(source(hfa)!, hfa.excerpt[0])),
  ];
  const monitoring = paragraph('耐受性与容量复核。由心衰团队、营养团队和医师或药师共同核对胃肠道症状、摄入、体重变化、血压、肾功能和容量状态。衰弱或营养储备不足时，记录肌力和功能变化，区分体重下降与体能改善。',
    source(hfa) && evidenceRef(source(hfa)!, hfa.excerpt[0]));

  const watch = hfpefWatchTrials.flatMap(([nct, name]) => {
    const entry = job.sources.find(s => s.research?.kind === 'trial' && s.research.nctIds.includes(nct));
    const ref = entry && evidenceRef(entry, nct);
    return paragraph(name + '（' + nct + '）已核对登记。登记用于追踪研究，未据此推断疗效或后续推荐。', ref);
  });
  return { evidence, scope, safety, events, pooled, related, network, recommendations, monitoring, watch };
}
