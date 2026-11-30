import { createHash } from 'node:crypto';
import { digest, readPdfText } from './materials.ts';
import { publicBytes } from './public-sources.ts';
import type { RetrievedSource } from './public-sources.ts';
import { numericProvenance } from './research-outcomes.ts';
import { blockText, evidenceRef } from './source-evidence.ts';
import type { EvidenceClaim, Source, SourceBlock } from './types.ts';

const publisher = 'European Medicines Agency (EMA)';
const rights = 'https://www.ema.europa.eu/en/about-us/about-website/legal-notice';

export const ckdRegulatoryReports = {
  dapa: {
    href: 'https://www.ema.europa.eu/en/documents/variation-report/forxiga-h-c-ws-1941-epar-assessment-report-variation_en.pdf',
    title: 'EMA Forxiga · DAPA-CKD 延伸适应证审评', edition: 'EMA/431093/2021 · WS1941', reportId: 'EMA/431093/2021',
    nctId: 'NCT03036150', paperPmids: ['33338413', '32970396'], pages: 116, publishedAt: '2021-09-02',
    sha256: 'ad6783988e615724338c6df24a8dfb871df445f305264b0e78a195b2873a4659',
  },
  empa: {
    href: 'https://www.ema.europa.eu/en/documents/variation-report/jardiance-h-c-002677-0074-epar-assessment-report-variation_en.pdf',
    title: 'EMA Jardiance · EMPA-KIDNEY 延伸适应证审评', edition: 'EMA/304328/2023 · 0074', reportId: 'EMA/304328/2023',
    nctId: 'NCT03594110', paperPmids: ['36331190'], pages: 85, publishedAt: '2023-09-04',
    sha256: '752c07e628886de1e7f5c6696c7b239c1ac2c32427be6b254b9e09453a0d1cf4',
  },
} as const;

type ReportKey = keyof typeof ckdRegulatoryReports;
type Finding = 'dapaPrimary' | 'dapaKidney' | 'empaPrimary' | 'empaInteraction';
const dapaPrimary = /The reduction on the incidence of the primary endpoint was consistent in subgroups of patients with T2DM \(HR 0\.64 \[95% CI 0\.52, 0\.79\]\) and without diabetes \(HR (0\.50) \[95% CI (0\.35), (0\.72)\]\)/iu;
const dapaKidney = /The benefit of dapagliflozin on the secondary endpoint renal composite without CV death was consistent between subgroups of patients with T2DM \(HR 0\.57 \[95% CI 0\.45, 0\.73\]\) and without diabetes \(HR (0\.51) \[95% CI (0\.34), (0\.75)\]\)/iu;
const empaPrimary = /Further, although the primary results did appear to be consistent across the key subgroup of baseline eGFR, this appeared less consistent for diabetes status and albuminuria level\. In non-diabetic patients, the effect was slightly less apparent \(HR (0\.82) \((0\.68), (0\.99)\) vs diabetic \(HR 0\.64 \(0\.54, 0\.77\), although the p-value for interaction did not reach significance \((0\.0598)\)\./iu;
const passages = {
  dapa: [{ page: 48, heading: '主要复合终点 · 糖尿病状态亚组', pattern: dapaPrimary }, { page: 51, heading: '肾脏特异性复合终点 · 糖尿病状态亚组', pattern: dapaKidney }],
  empa: [{ page: 47, heading: '临床疗效讨论 · 主要复合终点糖尿病状态亚组', pattern: empaPrimary }],
} as const;

/** Only the two versioned reports and the specified authored passages are in scope.
 * Report bytes are read in memory. Figure artwork and unrelated pages are not saved. */
export async function readCkdRegulatoryReport(key: ReportKey, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<RetrievedSource> {
  const entry = ckdRegulatoryReports[key];
  const response = await publicBytes(entry.href, signal, fetcher, { accept: 'application/pdf', approve(input) {
    if (input !== entry.href) throw Error('仅可读取已核对版本的 EMA 公开审评报告地址');
    return new URL(entry.href);
  } });
  if (response.status !== 200) throw Error('本次未取得 EMA 审评报告');
  const originalSha256 = createHash('sha256').update(response.bytes).digest('hex');
  if (originalSha256 !== entry.sha256) throw Error('EMA 审评原件版本已经变化，需要重新核对页码及使用范围');

  const blocks = await readPdfText(response.bytes, async (pageCount, pageText) => {
    if (pageCount !== entry.pages) throw Error('EMA 审评原件页数与已核版本不符');
    const selected: SourceBlock[] = [];
    for (const { page, heading, pattern } of passages[key]) {
      const original = (await pageText(page)).replace(/\s+/gu, ' ').trim();
      signal.throwIfAborted();
      const quote = original.match(pattern)?.[0];
      if (!original.includes(entry.reportId) || !quote) throw Error('未在已核 EMA 审评原页定位到所需亚组段落');
      selected.push({ id: `b${selected.length + 1}`, page, paragraph: 1, heading, text: quote });
    }
    return selected;
  });
  const text = `出处：${publisher} · ${entry.edition} · 关联试验 ${entry.nctId}\n复用条款：${rights}\n\n${blockText(blocks)}`;
  return {
    name: entry.title, url: entry.href, acquired: 'fulltext', pages: entry.pages, retrievedAt: new Date().toISOString(),
    text, sha256: digest(text),
    evidence: { publisher, region: '欧盟', edition: entry.edition, publishedAt: entry.publishedAt, currentness: 'unconfirmed', originalSha256, selection: 'excerpts', focus: entry.nctId, blocks },
  };
}

function regulatoryReportKey(source: Pick<Source, 'acquired' | 'url' | 'evidence'>): ReportKey | undefined {
  const { evidence } = source;
  if (source.acquired !== 'fulltext' || evidence?.publisher !== publisher || evidence.selection !== 'excerpts') return;
  return (Object.keys(ckdRegulatoryReports) as ReportKey[]).find(key => {
    const entry = ckdRegulatoryReports[key];
    return source.url === entry.href && evidence.edition === entry.edition && evidence.originalSha256 === entry.sha256;
  });
}

export function isCkdRegulatorySource(source: Pick<Source, 'acquired' | 'url' | 'evidence'>): boolean { return regulatoryReportKey(source) !== undefined; }

export function ckdRegulatoryEvidence(source: Source): Partial<Record<Finding, EvidenceClaim>> {
  const key = regulatoryReportKey(source);
  const { evidence } = source;
  if (!key || !evidence) return {};
  const supported = (page: number, pattern: RegExp, make: (match: RegExpMatchArray) => string): EvidenceClaim | undefined => {
    const match = evidence.blocks.find(block => block.page === page && pattern.test(block.text))?.text.match(pattern);
    if (!match) return;
    const ref = evidenceRef(source, match[0]);
    const claim = make(match);
    if (ref?.location?.page === page && numericProvenance(claim, [ref])) return { claim, refs: [ref] };
  };
  if (key === 'dapa') return {
    dapaPrimary: supported(48, dapaPrimary, m => `DAPA-CKD 无糖尿病亚组，达格列净较安慰剂的主要复合终点 HR 为 ${m[1]}（95% CI ${m[2]} 至 ${m[3]}）。`),
    dapaKidney: supported(51, dapaKidney, m => `DAPA-CKD 无糖尿病亚组中，排除心血管死亡的肾脏特异性复合终点 HR 为 ${m[1]}（95% CI ${m[2]} 至 ${m[3]}），比较达格列净与安慰剂。`),
  };
  return {
    empaPrimary: supported(47, empaPrimary, m => `EMPA-KIDNEY 无糖尿病亚组中，恩格列净较安慰剂的主要复合终点 HR 为 ${m[1]}（区间 ${m[2]} 至 ${m[3]}）。`),
    empaInteraction: supported(47, empaPrimary, m => `EMPA-KIDNEY 主要复合终点按基线糖尿病状态的交互检验 P = ${m[4]}。`),
  };
}
