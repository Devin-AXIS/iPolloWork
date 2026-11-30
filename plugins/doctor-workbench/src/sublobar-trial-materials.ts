import { createHash } from 'node:crypto';
import { digest } from './materials.ts';
import { publicBytes, readableHtml, type RetrievedSource } from './public-sources.ts';
import { blockText, evidenceRef } from './source-evidence.ts';
import type { ClinicalEstimate, EvidenceClaim, Source, SourceBlock, TrialComparison } from './types.ts';

type Fact = {
  key: string;
  value: string;
  label?: string;
  interval?: string;
  page?: number;
  table?: string;
  anchor?: string;
  proof?: string;
  aliases?: readonly string[];
};
type Document = {
  href: string;
  name: string;
  publisher: string;
  region: string;
  edition: string;
  dated: string;
  parentPmid: string;
  facts: Fact[];
} & ({ pdfHash: string; pages: number } | { pmid: string });

export const calgbAppendix = 'https://www.nejm.org/doi/suppl/10.1056/NEJMoa2212083/suppl_file/nejmoa2212083_appendix.pdf';
const calgbAppendixOpen = 'https://pmc.ncbi.nlm.nih.gov/articles/instance/10036605/bin/NIHMS1877105-supplement-supplement.pdf';

// These rows transcribe numerical facts from the displayed source. A changed PDF
// needs a new page/arm audit before its rows can enter a report.
export const sublobarTrialDocuments: Document[] = [
  {
    href: 'https://jcog.jp/document/s_0802.pdf', name: 'JCOG0802/WJOG4607L 研究组公开报告 · 主分析原表、附表及长期随访',
    publisher: 'Japan Clinical Oncology Group', region: '日本', edition: '研究组 2026-03-17 报告', dated: '2026-03-17',
    parentPmid: '35461558', pdfHash: '072dc1e74e023967ef6df893b5f3c85611afb2a942da06ddac6b10dff4395b2e', pages: 15,
    facts: [
      { key: 'jpPopulation', page: 2, table: '研究对象', value: '临床 IA 期周围型非小细胞肺癌，最大肿瘤径≤2 cm，CTR＞0.5。比较解剖性肺段切除与肺叶切除。' },
      { key: 'jpOs', page: 7, table: '主论文 Figure 2A', label: '总生存，主要终点', value: '肺段 94.3%，肺叶 91.1%', interval: 'HR 0.663，95% CI 0.474–0.927' },
      { key: 'jpRfs', page: 7, table: '主论文 Figure 2B', label: '无复发生存（RFS）', value: '肺段 88.0%，肺叶 87.9%' },
      { key: 'jpLocal', page: 9, table: 'Supplementary Table S1', label: '主分析的局部复发比例，包含同时出现远处复发者',
        value: '肺段 58/552（10.5%），肺叶 30/554（5.4%）' },
      { key: 'jpDistant', page: 9, table: 'Supplementary Table S1', label: '主分析的单纯远处复发',
        value: '肺段 7/552（1.3%），肺叶 14/554（2.5%）' },
      { key: 'jpFvcSix', page: 8, table: 'Supplementary Table S4', label: '相对术前的 FVC 中位百分比变化',
        value: '肺段 −9.9%（n=492），肺叶 −13.5%（n=454）' },
      { key: 'jpFevSix', page: 8, table: 'Supplementary Table S4', label: '相对术前的 FEV1 中位百分比变化',
        value: '肺段 −10.4%（n=492），肺叶 −13.1%（n=454）' },
      { key: 'jpFevYear', page: 8, table: 'Supplementary Table S4', label: '相对术前的 FEV1 中位百分比变化',
        value: '肺段 −8.5%（n=528），肺叶 −12.0%（n=526）' },
      { key: 'jpEarlySevere', page: 6, table: '安全性论文 Table 4', label: '早期并发症，CTCAE v3.0，依等级列计数',
        value: '肺段 3级 23例、4级 2例（n=552）；肺叶 3级 24例、4级 3例（n=554）' },
      { key: 'jpLeak', page: 6, table: '安全性论文 Table 4', label: '肺瘘，CTCAE 2／3级列，按本研究分级',
        value: '肺段 35／1例（n=552），肺叶 18／3例（n=554）' },
      { key: 'jpMortality', page: 5, table: '安全性结果', label: '按末次方案治疗起算',
        value: '方案治疗期间和末次方案治疗后 30 天均为 0 例死亡' },
      { key: 'jpLongOs', page: 10, table: '长期随访 Figure 1A', label: 'AATS 2025 随访，中位 10.5 年，非主论文初次分析',
        value: '肺段 83.6%，肺叶 79.8%', interval: 'HR 0.864，95% CI 0.668–1.119' },
      { key: 'jpLongRfs', page: 10, table: '长期随访 Figure 1B', label: '长期随访的无复发生存（RFS）',
        value: '肺段 76.8%，肺叶 78.0%', interval: 'HR 1.050，95% CI 0.828–1.333' },
      { key: 'jpLongLocal', page: 11, table: '长期随访 Supplemental Table S2', label: '中位随访 10.5 年，局部区域复发可伴远处复发',
        value: '肺段 62/552（11.2%），肺叶 32/554（5.8%）' },
    ],
  },
  {
    href: 'https://mediacenteratypon.nejmgroup-production.org/NEJMoa2212083.pdf',
    name: 'CALGB 140503 主论文 · NEJM 公开 PDF 原图表与结果段',
    publisher: 'New England Journal of Medicine', region: '美国', edition: 'NEJM 388:489–498 · 10.1056/NEJMoa2212083', dated: '2023-02-09',
    parentPmid: '36780674', pdfHash: 'e4ac9fc251e6259b64a666f75b68d41e04282c932d8ec539ec2a4ac1382d6b48', pages: 10,
    facts: [
      { key: 'usPopulation', page: 2, table: '纳入条件', value: '外周肿瘤的 CT 实性成分≤2 cm，术中病理确认肺门和纵隔淋巴结阴性后随机。亚肺叶组允许楔形或肺段切除。' },
      { key: 'usOs', page: 6, table: 'Figure 1B', label: '总生存，关键次要终点', value: '亚肺叶 80.3%，肺叶 78.9%', interval: 'HR 0.95，95% CI 0.72–1.26' },
      { key: 'usDfs', page: 6, table: 'Figure 1A', label: '无病生存（DFS），非劣效主要终点',
        value: '亚肺叶 63.6%，肺叶 64.1%', interval: 'HR 1.01，90% CI 0.83–1.24' },
      { key: 'usLocal', page: 8, table: 'Table 2', label: '局部区域复发，复发分析集',
        value: '亚肺叶 45/336（13.4%），肺叶 35/351（10.0%）' },
      { key: 'usDistant', page: 8, table: 'Table 2', label: '任何远处复发，复发分析集',
        value: '亚肺叶 51/336（15.2%），肺叶 59/351（16.8%）' },
      { key: 'usFevSix', page: 6, table: 'Pulmonary Function', label: 'FEV1 占预计值的基线变化，中位数，百分点', value: '亚肺叶 −4.0，肺叶 −6.0' },
      { key: 'usFvcSix', page: 6, table: 'Pulmonary Function', label: 'FVC 占预计值的基线变化，中位数，百分点', value: '亚肺叶 −3.0，肺叶 −5.0' },
      { key: 'usFollowup', page: 5, table: 'Survival', label: '主分析中位随访', value: '7 年' },
    ],
  },
  {
    href: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC6396275/', name: 'CALGB 140503 围术期事后分析 · PMC 公开作者稿',
    publisher: 'PubMed Central · 作者稿', region: '美国', edition: '30442588 · 公开作者稿', dated: '2018-11-01',
    parentPmid: '36780674', pmid: '30442588',
    facts: [
      { key: 'usMortality', anchor: 'T4', table: 'Table IV', label: '事后分析，术后全因死亡，随机组分母',
        value: '30天：亚肺叶 2/340（0.6%），肺叶 4/357（1.1%）。90天：亚肺叶 4/340（1.2%），肺叶 6/357（1.7%）。',
        proof: 'Thirty and 90-day mortality were 1.1% (n=4) and 1.7% (n=6) after LR and 0.6% (n=2) and 1.2% (n=4) after SLR' },
      { key: 'usEarlySevere', anchor: 'T5', table: 'Table V', label: '术后30天不良事件，CTCAE v4.0，可评价人群',
        value: '3–5级：亚肺叶 14.2%（n=337），肺叶 15.2%（n=355）',
        proof: 'Grade 3/4/5 AEs occurred in 15.2% in Arm A and 14.2% in Arm B',
        aliases: ['Lobar resection (n=355)', 'Sublobar resection (n=337)'] },
      { key: 'usLeak', anchor: 'P5', table: 'Results', label: '持续漏气，围术期事后分析',
        value: '亚肺叶 2例（0.6%），肺叶 9例（2.5%）',
        proof: 'Prolonged air leak occurred in 9 patients (2.5%) in Arm A and 2 patients (0.6%) in Arm B' },
    ],
  },
  {
    href: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10794519/', name: 'CALGB 140503 肺段与楔形切除事后分析 · PMC 公开作者稿',
    publisher: 'PubMed Central · 作者稿', region: '美国', edition: '37473998 · 公开作者稿', dated: '2023-07-22',
    parentPmid: '36780674', pmid: '37473998',
    facts: [
      { key: 'usPosthoc', anchor: 'P3', table: 'Results', label: '同试验按实际术式再分组；肺段与楔形之间无单独随机比较',
        value: '5年 DFS：肺段 63.8%，楔形 62.5%，肺叶 64.7%',
        proof: 'Five-year DFS was 64.7% after LR', aliases: ['63.8% after SR', '62.5% after WR', '131 had SR and 204 had WR'] },
    ],
  },
];

export const isSublobarOriginal = (source: Pick<Source, 'url' | 'evidence'>): boolean =>
  source.evidence?.focus === '肺切除随机试验原件核对' && sublobarTrialDocuments.some(document => document.href === source.url);

function factText(fact: Fact): string {
  return [fact.label, fact.value, fact.interval].filter(Boolean).join(' · ');
}

export async function readSublobarOriginal(document: Document, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<RetrievedSource> {
  const pdf = 'pdfHash' in document;
  const response = await publicBytes(document.href, signal, fetcher, { accept: pdf ? 'application/pdf' : 'text/html', timeoutMs: 18_000, approve(input) {
    if (input !== document.href) throw Error('原件地址变化，待复核');
    return new URL(input);
  } });
  if (response.status !== 200) throw Error('原件尚未取得');
  const originalSha256 = createHash('sha256').update(response.bytes).digest('hex');
  if (pdf && (originalSha256 !== document.pdfHash || new TextDecoder().decode(response.bytes.subarray(0, 5)) !== '%PDF-')) {
    throw Error('公开 PDF 的版本已变化，待重新核对页码、组别和表格');
  }
  const html = pdf ? '' : new TextDecoder().decode(response.bytes);
  if (!pdf && !new RegExp('name="citation_pmid"\\s+content="' + document.pmid + '"', 'iu').test(html)) throw Error('未取得对应的 PMC 作者稿');
  const excerpt = readableHtml(html).replace(/\s+/gu, ' ');
  const facts = document.facts.filter(fact => pdf || Boolean(fact.proof && excerpt.includes(fact.proof) &&
    (fact.aliases ?? []).every(value => excerpt.includes(value)) && (!fact.anchor || html.includes('id="' + fact.anchor + '"'))));
  if (!facts.length) throw Error('原稿中未定位到对应组别和结果');
  const blocks: SourceBlock[] = facts.map((fact, index) => ({
    id: fact.key, paragraph: index + 1, text: factText(fact),
    table: fact.table, ...(fact.page ? { page: fact.page } : {}), ...(fact.anchor ? { anchor: fact.anchor } : {}),
    heading: '原件核对转录',
  }));
  const text = document.name + '\n\n' + blockText(blocks);
  return {
    name: document.name, text, url: document.href, sha256: digest(text),
    ...(pdf ? { pages: document.pages } : {}), acquired: 'fulltext', retrievedAt: new Date().toISOString(),
    evidence: { publisher: document.publisher, region: document.region, edition: document.edition, publishedAt: document.dated,
      currentness: 'unconfirmed', originalSha256, selection: 'excerpts', focus: '肺切除随机试验原件核对', blocks },
  };
}

export async function checkCalgbAppendix(signal: AbortSignal): Promise<string> {
  // The publisher and PMC provide an appendix entry. A verification or access
  // page is not the article appendix and cannot contribute outcome values.
  const urls = [calgbAppendix, calgbAppendixOpen];
  const checked = await Promise.allSettled(urls.map(href =>
    publicBytes(href, signal, undefined, { accept: 'application/pdf', timeoutMs: 9_000, approve(input) {
      if (!urls.includes(input)) throw Error('附录入口发生变化，待复核');
      return new URL(input);
    } })));
  signal.throwIfAborted();
  const pdf = checked.some(item => item.status === 'fulfilled' &&
    new TextDecoder().decode(item.value.bytes.subarray(0, 5)) === '%PDF-');
  return pdf ? '公开入口返回 PDF，当前尚未核对同版附录及表 S1，保留原件入口。'
    : '目前仅有出版社和 PMC 的附录入口，尚未取得可核对的 PDF。保留主论文对应结果，附录字段待补。';
}

const comparisons = [
  ['五年总生存（OS）', '分别按各自的随机组估计', 'jpOs', 'usOs'],
  ['五年无复发／无病生存', '两项试验对事件的定义和主要终点不同', 'jpRfs', 'usDfs'],
  ['主分析局部／局部区域复发', '按各自的复发定义和分析集', 'jpLocal', 'usLocal'],
  ['主分析远处复发', '单纯远处复发与任何远处复发的口径不同', 'jpDistant', 'usDistant'],
  ['术后六个月 FEV1', '各自以术前为基线，两边统计口径不同', 'jpFevSix', 'usFevSix'],
  ['术后六个月 FVC', '各自以术前为基线，两边统计口径不同', 'jpFvcSix', 'usFvcSix'],
  ['术后一年 FEV1', '相对术前的中位变化', 'jpFevYear', ''],
  ['早期分级并发症', '各试验的分级版本和分析集各自保留', 'jpEarlySevere', 'usEarlySevere'],
  ['肺瘘／持续漏气', '各自采用原文定义', 'jpLeak', 'usLeak'],
  ['围术期短期死亡', '按来源报告的起算点和时间窗', 'jpMortality', 'usMortality'],
  ['更长期的总生存或随访时长', 'JCOG 后续报告与 CALGB 主分析分别呈现', 'jpLongOs', 'usFollowup'],
  ['后续复发与分术式分析', '分别是 JCOG 长期指标及 CALGB 按实际术式的事后分析', 'jpLongLocal', 'usPosthoc'],
  ['十年无复发生存', 'JCOG 长期随访报告', 'jpLongRfs', ''],
] as const;

export function buildSublobarComparison(sources: Source[]): TrialComparison | undefined {
  const facts = new Map<string, { fact: Fact; ref: NonNullable<ReturnType<typeof evidenceRef>> }>();
  for (const document of sublobarTrialDocuments) {
    const source = sources.find(item => item.url === document.href && isSublobarOriginal(item));
    if (!source || 'pdfHash' in document && source.evidence?.originalSha256 !== document.pdfHash) continue;
    for (const fact of document.facts) {
      const ref = evidenceRef(source, factText(fact));
      if (ref?.location?.blockId === fact.key && ref.location.page === fact.page && ref.location.anchor === fact.anchor) facts.set(fact.key, { fact, ref });
    }
  }
  const population = (key: string): EvidenceClaim | undefined => {
    const row = facts.get(key);
    return row ? { claim: row.fact.value, refs: [row.ref] } : undefined;
  };
  const estimate = (key: string): ClinicalEstimate | null => {
    const row = facts.get(key);
    return row ? { label: row.fact.label ?? '', value: row.fact.value, interval: row.fact.interval ?? '', refs: [row.ref] } : null;
  };
  const rows = comparisons.flatMap(([outcome, measure, japan, usa]) => {
    const cells = [estimate(japan), estimate(usa)];
    return cells.some(Boolean) ? [{ outcome, measure, cells }] : [];
  });
  return rows.length ? { kind: 'sublobar-resection', columns: [
    { name: 'JCOG0802 / WJOG4607L', population: population('jpPopulation') },
    { name: 'CALGB 140503', population: population('usPopulation') },
  ], rows } : undefined;
}
