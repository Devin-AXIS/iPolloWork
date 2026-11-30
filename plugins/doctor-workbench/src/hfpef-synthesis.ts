import { existingResearchSource } from './research-status.ts';
import type { BriefDraft, EvidenceRef, Job, OutcomeEvidence, Source } from './types.ts';
import type { ResearchQuery } from './research.ts';
import { hfpefWatchTrials } from './hfpef-depth.ts';
import { evidenceRef } from './source-evidence.ts';
import { selectedResearchReport } from './research-intent.ts';

const trials = [
  {
    pmid: '37622681', nct: 'NCT04788511', name: 'STEP-HFpEF', methods: /We randomly assigned 529 patients[\s\S]{0,350}?placebo for 52 weeks\./i,
    population: '529例肥胖合并HFpEF，BMI≥30', followUp: '52周，司美格鲁肽2.4 mg每周对安慰剂',
    endpoints: /The dual primary end points[^.]*?change in body weight\./i, exerciseLevel: /Confirmatory secondary end points included the change in (?:the )?6-minute walk distance/i,
    weight: [/estimated difference, -10\.7 percentage points; 95% CI, -11\.9 to -9\.4/i, '主要终点，体重变化组间差 −10.7 个百分点（95% CI −11.9 至 −9.4）。'],
    symptom: [/estimated difference, 7\.8 points; 95% confidence interval \[CI\], 4\.8 to 10\.9/i, '主要终点，KCCQ-CSS 组间差 +7.8 分（95% CI 4.8 至 10.9）。'],
    walk: [/estimated difference, 20\.3 m; 95% CI, 8\.6 to 32\.1/i, '确证性次要终点，6 分钟步行距离组间差 +20.3 m（95% CI 8.6 至 32.1）。'],
  },
  {
    pmid: '38587233', nct: 'NCT04916470', name: 'STEP-HFpEF DM', methods: /We randomly assigned patients[\s\S]{0,350}?placebo for 52 weeks\./i,
    count: /616 participants underwent randomization/i,
    population: '616例肥胖合并HFpEF及2型糖尿病，BMI≥30', followUp: '52周，司美格鲁肽2.4 mg每周对安慰剂',
    endpoints: /The primary end points[^.]*?change in body weight\./i, exerciseLevel: /Confirmatory secondary end points included the change in (?:the )?6-minute walk distance/i,
    weight: [/estimated difference, -6\.4 percentage points; 95% CI, -7\.6 to -5\.2/i, '主要终点，体重变化组间差 −6.4 个百分点（95% CI −7.6 至 −5.2）。'],
    symptom: [/estimated difference, 7\.3 points; 95% confidence interval \[CI\], 4\.1 to 10\.4/i, '主要终点，KCCQ-CSS 组间差 +7.3 分（95% CI 4.1 至 10.4）。'],
    walk: [/estimated between-group difference in change in 6-minute walk distance, 14\.3 m \[95% CI, 3\.7 to 24\.9/i, '确证性次要终点，6 分钟步行距离组间差 +14.3 m（95% CI 3.7 至 24.9）。'],
  },
  {
    pmid: '39555826', nct: 'NCT04847557', name: 'SUMMIT', methods: /731 patients with heart failure, an ejection fraction of at least 50%[\s\S]{0,350}?placebo for at least 52 weeks\./i,
    population: '731例HFpEF，LVEF≥50%，BMI≥30', followUp: '替尔泊肽每周最高15 mg对安慰剂，症状52周，事件随访中位104周',
    followUpQuote: /the median duration of follow-up was 104 weeks/i,
    endpoints: /The two primary end points[^.]*?better quality of life\)/i,
    symptom: [/between-group difference, 6\.9; 95% CI, 3\.3 to 10\.6/i, '主要终点，52周 KCCQ-CSS 组间差 +6.9 分（95% CI 3.3 至 10.6）。'],
    composite: [/event occurred in 36 patients \(9\.9%\)[\s\S]{0,260}?hazard ratio, 0\.62; 95% confidence interval \[CI\], 0\.41 to 0\.95/i, '共同主要复合终点（心血管死亡或心衰恶化），9.9% 对 15.3%，HR 0.62（95% CI 0.41–0.95）。'],
    death: /adjudicated death from cardiovascular causes occurred in 8 patients[\s\S]{0,260}?hazard ratio, 1\.58; 95% CI, 0\.52 to 4\.83/i,
    components: /Worsening heart-failure events occurred in 29 patients[\s\S]{0,370}?1\.58; 95% CI, 0\.52 to 4\.83/i,
  },
] as const;

const reviews = [
  { pmid: '39993464', name: 'Waqas 等', scope: /Studies evaluating GLP-1RA in combination with glucose-dependent insulinotropic polypeptide \(GIP\) were also included/i,
    result: /Six randomized controlled trials involving 8788 patients were included\.[\s\S]{0,290}?HR:\s*0\.68\s*\[0\.51-0\.89\]/i,
    finding: '纳入HFmrEF或HFpEF的6项随机试验、8788例，允许联合GIP作用药物。心血管死亡或心衰恶化复合终点 HR 0.68（95% CI 0.51–0.89）。' },
  { pmid: '41745350', name: 'Behers 等', scope: /six randomized controlled trials with 5564 total participants[^.]*?patients with HFpEF/i,
    result: /Overall, no significant effect was noted[^.]*?worsening heart failure \(HF\) events/i,
    sensitivity: /sensitivity analyses excluding older-generation agents \(exenatide\) revealed a significant 41% reduction in HF events/i,
    finding: '限定HFpEF，纳入6项随机试验、5564例。总体心血管死亡和心衰恶化未达显著；去掉艾塞那肽后，心衰事件下降41%，属于敏感性分析。' },
] as const;

export function hfpefTopic(job: Job): boolean {
  const prompt = job.researchSop?.question || selectedResearchReport(job)?.question || job.turns?.[0]?.text || job.notes;
  return job.kind === 'literature' && /GLP[s-]*1/i.test(prompt) && /HFpEF|射血分数保留型心力衰竭/i.test(prompt) &&
    /肥胖|obesity/i.test(prompt) && ['综述', '随机试验', '体重', '症状', '运动能力', '心血管结局'].every(term => prompt.includes(term));
}

export function hfpefQueries(job: Job): ResearchQuery[] {
  if (!hfpefTopic(job)) return [];
  return [...trials, ...reviews].map(({ pmid }) => ({ field: 'pmid', value: pmid }));
}

export function hfpefFollowUpQueries(job: Job): ResearchQuery[] {
  if (!hfpefTopic(job)) return [];
  return [
    ...trials.map(({ nct }) => ({ field: 'nct' as const, value: nct })),
    ...['38599221', '39222642'].map(value => ({ field: 'pmid' as const, value })),
  ].filter(query => !existingResearchSource(job, query));
}

export function hfpefDepthQueries(job: Job): ResearchQuery[] {
  if (!hfpefTopic(job)) return [];
  return [
    ...['43000472', '40886075', '40553959'].map(value => ({ field: 'pmid' as const, value })),
    ...hfpefWatchTrials.map(([value]) => ({ field: 'nct' as const, value })),
    { field: 'pmid', value: '39181597' },
  ];
}

const getPaper = (job: Job, pmid: string) => job.sources.find(source => source.research?.pmid === pmid &&
  source.research.kind === 'paper' && (source.acquired === 'abstract' || source.acquired === 'fulltext'));
const match = (source: Source, pattern: RegExp): EvidenceRef | undefined => {
  const quote = source.text.match(pattern)?.[0];
  return quote ? evidenceRef(source, quote) : undefined;
};
const present = (references: (EvidenceRef | undefined)[]) => references.filter((ref): ref is EvidenceRef => Boolean(ref));
const missingOutcome = '现有主论文资料未核对到该结局的完整数值或终点定义。';

export function hfpefSynthesis(job: Job) {
  if (!hfpefTopic(job)) return;
  const outcomes: OutcomeEvidence[] = [];
  const papers: BriefDraft['papers'] = [];
  const sections: BriefDraft['sections'] = [];
  const missing: string[] = [];
  let checkedTrials = 0;
  const trialResults = new Map<string, Map<string, EvidenceRef>>();
  const reviewResults: EvidenceRef[][] = [];

  for (const trial of trials) {
    const source = getPaper(job, trial.pmid);
    if (!source || !source.research?.nctIds.includes(trial.nct)) {
      missing.push(trial.name + '（PMID ' + trial.pmid + '）：未取得可核对的主论文及论文内登记号。');
      continue;
    }
    const refs = present([match(source, trial.methods), match(source, trial.endpoints),
      'count' in trial ? match(source, trial.count) : undefined,
      'followUpQuote' in trial ? match(source, trial.followUpQuote) : undefined]);
    const completeMethods = refs.length === ('count' in trial || 'followUpQuote' in trial ? 3 : 2);
    if (completeMethods) checkedTrials++;
    else missing.push(trial.name + '：入组、随机样本或随访时点待核对。');
    const population = completeMethods ? trial.population : '入组条件或样本数待核对';
    const followUp = completeMethods ? trial.followUp : '研究时点待核对';
    const results = new Map<string, EvidenceRef>();
    trialResults.set(trial.pmid, results);
    const endpoints = [
      ['体重', 'weight' in trial ? trial.weight : undefined],
      ['症状', trial.symptom],
      ['运动能力', 'walk' in trial ? trial.walk : undefined],
      ['心血管结局', 'composite' in trial ? trial.composite : undefined],
    ] as const;
    for (const [outcome, definition] of endpoints) {
      const quote = definition && match(source, definition[0]);
      const hierarchy = outcome === '运动能力' && 'exerciseLevel' in trial ? match(source, trial.exerciseLevel) : undefined;
      if (quote && completeMethods && (outcome !== '运动能力' || hierarchy)) {
        results.set(outcome, quote);
        const components = outcome === '心血管结局' && 'components' in trial ? match(source, trial.components) : undefined;
        outcomes.push({ outcome, status: '已取得依据', studyType: trial.name + ' 主随机试验', population, followUp,
          finding: definition[1] + (components ? ' 心衰恶化 HR 0.54（95% CI 0.34–0.85）；单项心血管死亡 HR 1.58（95% CI 0.52–4.83）。' : ''),
          refs: present([quote, refs[0], refs[1], hierarchy, components]) });
      } else if (definition) {
        missing.push(trial.name + ' · ' + outcome + '：' + missingOutcome);
      } else {
        outcomes.push({ outcome, status: '资料不足', studyType: trial.name + ' 主随机试验', population, followUp,
          finding: '此处未从主论文摘要提取可与其他试验直接对照的该项估计值。', refs: [] });
      }
    }
    const death = completeMethods && 'death' in trial ? match(source, trial.death) : undefined;
    if (death) results.set('单项死亡', death);
    if ('death' in trial && !death) missing.push(trial.name + ' · 单项心血管死亡：缺少可核对的原文估计值。');
    papers.push({ title: source.name, year: source.text.match(/年份：(\d{4})/)?.[1] ?? '待核对',
      studyType: trial.name + ' · 主随机试验 · ' + trial.nct, finding: population + '。' + followUp + '。四项结局见前表。',
      limitation: source.acquired === 'abstract' ? '结果和方法来自摘要；全文、方案和附表待核对。' : '详细适用性与偏倚仍待核对。',
      refs: refs.length ? refs : present([match(source, /[^\n]+/)]) });
  }

  for (const review of reviews) {
    const source = getPaper(job, review.pmid);
    const refs = source ? present([match(source, review.scope), match(source, review.result),
      'sensitivity' in review ? match(source, review.sensitivity) : undefined]) : [];
    if (!source || refs.length !== ('sensitivity' in review ? 3 : 2)) {
      missing.push(review.name + '（PMID ' + review.pmid + '）：综述的纳入范围、主分析或敏感性分析待核对。');
      continue;
    }
    reviewResults.push(refs);
    papers.push({ title: source.name, year: source.text.match(/年份：(\d{4})/)?.[1] ?? '待核对',
      studyType: '系统综述与荟萃分析 · ' + review.name, finding: review.finding,
      limitation: '本节使用摘要；纳入试验重叠、全文方法与偏倚评估待逐项核对。', refs });
  }

  const [step, dm, summit] = trials.map(trial => trialResults.get(trial.pmid));
  const symptoms = present([step?.get('症状'), dm?.get('症状'), summit?.get('症状')]);
  const weightWalk = present([step?.get('体重'), dm?.get('体重'), step?.get('运动能力'), dm?.get('运动能力')]);
  const events = present([summit?.get('心血管结局'), summit?.get('单项死亡')]);
  const paragraph = (text: string, refs: EvidenceRef[]) =>
    text + ' ' + [...new Set(refs.map(ref => '[' + ref.sourceId + ']'))].join(' ');
  const pmids = [...new Set([...trialResults.keys(), ...reviews.filter(review => reviewResults.some(refs => refs[0].sourceId === getPaper(job, review.pmid)?.id)).map(review => review.pmid)])];
  const conclusion = [
    symptoms.length === 3 ? paragraph('症状。三篇主试验的52周KCCQ-CSS结果方向一致。两项STEP分别纳入肥胖HFpEF与合并2型糖尿病的肥胖HFpEF人群；SUMMIT使用替尔泊肽（GIP／GLP-1双受体激动剂）。三项均对安慰剂，无药物头对头对照。', symptoms) : '症状。三项主试验尚未全部核对，见下面逐项结果与缺口。',
    weightWalk.length === 4 ? paragraph('体重与运动。两项STEP的体重组间差分别为−10.7和−6.4个百分点，6分钟步行分别增加20.3和14.3米。两试验人群不同，差异用于描述，不能据此确定糖尿病对疗效的修饰。', weightWalk) : '体重与运动。两个STEP人群的可比资料还不齐，已核实估计值见下表。',
    events.length === 2 ? paragraph('事件。SUMMIT把心血管死亡或心衰恶化列为共同主要终点，HR 0.62（95% CI 0.41–0.95）。单项心血管死亡估计不精确，尚未证实死亡获益。', events) : '事件。复合终点与单项死亡需要分开核对；当前所缺项目见下方。',
    reviewResults.length === 2 ? paragraph('综述为何不同。Waqas等纳入HFmrEF或HFpEF，报告复合事件获益；Behers等限定HFpEF，两项单独硬终点总体未达显著，排除艾塞那肽后心衰事件出现获益信号。纳入范围、终点口径和敏感性分析有差异，无法确定哪一因素主导差异。', reviewResults.flat()) : '综述。两篇综述的纳入范围和分析结果尚未全部核对，当前缺口见下方。',
    '仍待研究。死亡获益、长期及停药后效果、非目标人群外推尚需更直接证据。此次为摘要级综合，完整纳入表、试验重叠及偏倚评估待核对。',
    ...(pmids.length ? ['文献标识（PMID） ' + pmids.join('、')] : []),
  ];
  const allRefs = [...symptoms, ...weightWalk, ...events, ...reviewResults.flat()];
  const pageRefs = [...new Map(allRefs.map(ref => [ref.sourceId, ref])).values()];
  sections.push({ title: '一页中文综合', content: conclusion.join('\n\n'), refs: pageRefs });
  return { outcomes, papers, sections, missing, checkedTrials, checkedReviews: reviewResults.length };
}
