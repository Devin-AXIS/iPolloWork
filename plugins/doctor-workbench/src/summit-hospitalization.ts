import { createHash } from 'node:crypto';
import { digest, readPdfText } from './materials.ts';
import { publicBytes } from './public-sources.ts';
import type { RetrievedSource } from './public-sources.ts';
import { numericProvenance } from './research-outcomes.ts';
import { blockText, evidenceRef } from './source-evidence.ts';
import type { EvidenceClaim, Source, SourceBlock } from './types.ts';

const publisher = 'European Medicines Agency (EMA)';
const rights = 'https://www.ema.europa.eu/en/about-us/about-website/legal-notice';
const journal = 'https://mediacenteratypon.nejmgroup-production.org/NEJMoa2410027.pdf#page=7';
const table = 'Table 11';
const page = 38;
export const summitAssessment = {
  href: 'https://www.ema.europa.eu/en/documents/variation-report/mounjaro-h-c-005620-ii-0038-epar-assessment-report-variation_en.pdf',
  edition: 'EMA/39652/2026 · II/0038', publishedAt: '2026-08-18', pmid: '39555826', nctId: 'NCT04847557',
  sha256: '0c59b298e51cc8a78a7a4c7595b594a8ac4cdbdbfbb771568d78b7a0eb999eee',
} as const;

const title = /^Table 11\. Summary and analysis of first HF outcomes confirmed by clinical endpoint committee \(includes CV\/undetermined death and HF events\); randomized population$/u;
const armHeader = /Tirzepatide \(N = (\d+)\) n \(%\), n\/100 Patient Years Placebo \(N = (\d+)\) n \(%\), n\/100 Patient Years HR \(95% CI\)a p-Valuea/u;
const originalRow = /^Hospitalization for HF (\d+) \((\d+\.\d+)\), \d+\.\d+ (\d+) \((\d+\.\d+)\), \d+\.\d+ (\d+\.\d+) \((\d+\.\d+), (\d+\.\d+)\) \d+\.\d+$/u;
const transcribed = /^Hospitalization for HF \| Tirzepatide (\d+\/\d+) \((\d+\.\d+%)\) \| Placebo (\d+\/\d+) \((\d+\.\d+%)\) \| HR (\d+\.\d+) \(95% CI (\d+\.\d+), (\d+\.\d+)\)$/u;

/** Extract one regulator-authored row on first hospitalization from the verified assessment. */
export async function readSummitAssessment(signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<RetrievedSource> {
  const { href, sha256, edition, nctId, publishedAt } = summitAssessment;
  const response = await publicBytes(href, signal, fetcher, { accept: 'application/pdf', approve(input) {
    if (input !== href) throw Error('仅可读取已核对版本的 EMA 审评原表');
    return new URL(href);
  } });
  if (response.status !== 200) throw Error('本次未取得 EMA 审评原件');
  const originalSha256 = createHash('sha256').update(response.bytes).digest('hex');
  if (originalSha256 !== sha256) throw Error('EMA 审评原件版本已变化，需重新核对实际页码及表列');
  const blocks = await readPdfText(response.bytes, async (pages, pageText): Promise<SourceBlock[]> => {
    if (pages !== 107) throw Error('EMA 审评原件页数与已核版本不符');
    const content = await pageText(page);
    signal.throwIfAborted();
    const start = content.indexOf('Table 11. Summary');
    const end = content.indexOf('Abbreviations:', start);
    if (start < 0 || end <= start) throw Error('未能定位首次心衰事件原表');
    const lines = content.slice(start, end).split('\n').map(line => line.replace(/\s+/gu, ' ').trim()).filter(Boolean);
    const caption = lines.slice(0, 2).join(' ');
    const header = lines.join(' ').match(armHeader);
    const matches = lines.flatMap(line => {
      const row = line.match(originalRow);
      return row ? [row] : [];
    });
    if (!title.test(caption) || !header || matches.length !== 1) throw Error('EMA 原表的住院行或随机组表头无法逐列核对');
    const [raw, active, activePct, placebo, placeboPct, hr, low, high] = matches[0]!;
    return [
      { id: 'b1', page, table, paragraph: 1, heading: '表题与组别表头', text: caption + '\n' + header[0] },
      { id: 'b2', page, table, tableRow: 4, paragraph: 2, heading: '首次心衰住院 · 原表行', text: raw },
      { id: 'b3', page, table, tableRow: 4, paragraph: 3, heading: '首次心衰住院 · 单元格转录，分母来自表头',
        text: `Hospitalization for HF | Tirzepatide ${active}/${header[1]} (${activePct}%) | Placebo ${placebo}/${header[2]} (${placeboPct}%) | HR ${hr} (95% CI ${low}, ${high})` },
    ];
  });
  const text = `出处：${publisher} · ${edition} · SUMMIT ${nctId}\n复用条款：${rights}\n期刊主论文表 2 对照入口：${journal}\n\n${blockText(blocks)}`;
  return {
    name: 'EMA Mounjaro 审评报告 · SUMMIT 首次心衰住院原表', text, sha256: digest(text),
    url: href, pages: 107, acquired: 'fulltext', retrievedAt: new Date().toISOString(),
    evidence: { publisher, region: '欧盟', edition, publishedAt, currentness: 'unconfirmed', originalSha256, selection: 'excerpts', focus: nctId, blocks },
  };
}

export function isSummitAssessment(source: Pick<Source, 'url' | 'acquired' | 'evidence'>): boolean {
  return source.url === summitAssessment.href && source.acquired === 'fulltext' &&
    source.evidence?.publisher === publisher && source.evidence.edition === summitAssessment.edition &&
    source.evidence.originalSha256 === summitAssessment.sha256 && source.evidence.selection === 'excerpts';
}

export function summitHospitalization(sources: Source[]): EvidenceClaim | undefined {
  const source = sources.find(isSummitAssessment);
  const row = source?.evidence?.blocks.find(block => block.page === page && block.table === table && block.tableRow === 4 && transcribed.test(block.text));
  const data = row?.text.match(transcribed);
  if (!source || !row || !data) return;
  const ref = evidenceRef(source, row.text);
  const claim = `SUMMIT 首次心衰住院在替尔泊肽组为 ${data[1]}（${data[2]}），安慰剂组为 ${data[3]}（${data[4]}），HR ${data[5]}（95% CI ${data[6]} 至 ${data[7]}）。`;
  if (ref?.location?.blockId === row.id && numericProvenance(claim, [ref])) return { claim, refs: [ref] };
}
