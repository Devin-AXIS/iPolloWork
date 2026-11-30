import { createHash } from 'node:crypto';
import { cleanText, digest, readPdfText } from './materials.ts';
import { publicBytes } from './public-sources.ts';
import { numericProvenance } from './research-outcomes.ts';
import { blockText, evidenceRef } from './source-evidence.ts';
import type { EvidenceClaim, EvidenceRef, Source, SourceBlock } from './types.ts';

export const summitLabelListing = 'https://www.lillymedical.cn/zh-cn/publication/diabetes/mounjaro';
const issuer = '礼来医学网 · 中国说明书';
const originalUrl = (input: string) => {
  const url = new URL(input, summitLabelListing);
  if (url.origin !== new URL(summitLabelListing).origin || url.username || url.password || url.search || url.hash ||
    (url.href !== summitLabelListing && !/^\/file\/raw\/[a-f0-9-]{36}\/[^/]+\.pdf$/iu.test(url.pathname))) {
    throw Error('说明书链接超出原发布页面范围');
  }
  return url;
};

export function summitLabelDocument(html: string) {
  const data = /<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  const records: unknown = data && JSON.parse(data)?.props?.pageProps?.medicalBooks;
  if (!Array.isArray(records)) throw Error('已定位礼来医学网，页面未返回可核对的说明书目录');
  const record = records.filter(item => item?.Status === true && typeof item.Name === 'string' &&
    /产品说明书[（(]多剂量预装笔式注射器/u.test(item.Name) && typeof item.OriginalBookLink === 'string' &&
    /^20\d{2}-\d{2}-\d{2}$/u.test(item.ApprovalDate ?? '')).sort((a, b) => b.ApprovalDate.localeCompare(a.ApprovalDate))[0];
  if (!record) throw Error('已定位说明书目录，未找到多剂量预装笔式注射器当前发布原件');
  return { date: String(record.ApprovalDate), url: originalUrl(record.OriginalBookLink).href };
}

const sectionName = { date: '修订日期', indication: '适应症', trial: '临床试验 · SUMMIT', events: '表20 · 心血管死亡',
  table: '表21 · 分析人群与时点', symptom: '表21 · KCCQ-CSS', walk: '表21 · 6MWD', weight: '表21 · 体重' } as const;

export async function readSummitChinaLabel(signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<Omit<Source, 'id'>> {
  const options = { approve: originalUrl, timeoutMs: 25_000 };
  const index = await publicBytes(summitLabelListing, signal, fetcher, { ...options, accept: 'text/html' });
  if (index.status !== 200) throw Error('已定位礼来医学网，目录暂未打开');
  const link = summitLabelDocument(new TextDecoder().decode(index.bytes));
  const pdf = await publicBytes(link.url, signal, fetcher, { ...options, accept: 'application/pdf' });
  if (pdf.status !== 200 || pdf.url === summitLabelListing) throw Error('已定位说明书版本，PDF暂未打开');
  const blocks = await readPdfText(pdf.bytes, async (count, pageText) => {
    const selected: SourceBlock[] = [];
    const add = (heading: string, page: number, text?: string, table?: string) => {
      if (text) selected.push({ id: 'b' + (selected.length + 1), paragraph: selected.length + 1, heading, text: cleanText(text), page, table });
    };
    const [front, second, third] = await Promise.all([pageText(1), pageText(2), pageText(3)]);
    const date = /修订日期[：:][\s\S]{0,600}?(?=替尔泊肽注射液说明书)/u.exec(front)?.[0];
    const [yyyy, mm, dd] = link.date.split('-');
    if (!date?.replace(/\s/gu, '').includes(`${yyyy}年${mm}月${dd}日`) || !front.includes('替尔泊肽注射液说明书')) {
      throw Error('说明书首页修订日期与发布目录不符');
    }
    add(sectionName.date, 1, date);
    add(sectionName.indication, 2, /【适应症】[\s\S]{1,850}?(?=【(?:规格|用法用量)】|$)/u.exec(second)?.[0]);
    add(sectionName.indication, 3, /^[\s\S]{1,550}?(?=【(?:规格|用法用量)】)/u.exec(third)?.[0]);
    // Search the end of the clinical trials section and keep only the located rows.
    for (let page = Math.max(4, count - 11); page <= count; page++) {
      signal.throwIfAborted();
      const text = await pageText(page);
      add(sectionName.trial, page, /射血分数保留的心力衰竭\s+一项随机[\s\S]{1,610}?(?=患者的平均年龄)/u.exec(text)?.[0]);
      if (/表\s*20[.．]\s*SUMMIT/u.test(text)) {
        add(sectionName.events, page, /心血管死亡，\s*n\s*（\s*%\s*）[^\n]*\n[^\n]*风险比[^\n]+/u.exec(text)?.[0], '表20');
      }
      const result = /表\s*21[.．]\s*SUMMIT[\s\S]*$/u.exec(text)?.[0];
      if (result) {
        add(sectionName.table, page, result.slice(0, result.indexOf('KCCQ-CSS')), '表21');
        add(sectionName.symptom, page, /KCCQ-CSS[\s\S]{1,430}?(?=发生有意义)/u.exec(result)?.[0], '表21');
        add(sectionName.walk, page, /6MWD\s*（米）[\s\S]{1,430}?(?=发生有意义)/u.exec(result)?.[0], '表21');
        add(sectionName.weight, page, /体重\s*（\s*kg\s*）[\s\S]{1,430}?(?=hsCRP)/u.exec(result)?.[0], '表21');
      }
    }
    if (!Object.values(sectionName).every(heading => selected.some(block => block.heading === heading && block.text))) {
      throw Error('说明书已定位，但适应症或 SUMMIT 表格未能逐项对齐');
    }
    return selected;
  });
  const text = blockText(blocks);
  return { name: '穆峰达｜中国替尔泊肽注射液说明书（多剂量预装笔式注射器）', url: pdf.url, text, sha256: digest(text),
    acquired: 'label', retrievedAt: new Date().toISOString(), evidence: { publisher: issuer, region: '中国', edition: link.date,
      currentness: 'unconfirmed', selection: 'excerpts', originalSha256: createHash('sha256').update(pdf.bytes).digest('hex'), blocks } };
}

export const isSummitChinaLabel = (source: Pick<Source, 'acquired' | 'evidence'>) => source.acquired === 'label' && source.evidence?.publisher === issuer;

export function summitChinaLabelClaims(sources: Source[]): EvidenceClaim[] {
  const source = sources.find(isSummitChinaLabel);
  const main = sources.find(row => row.research?.pmid === '39555826' && !row.literatureDocument);
  if (!source) return [];
  const refs = (heading: string) => (source.evidence?.blocks ?? []).filter(item => item.heading === heading)
    .flatMap(block => evidenceRef(source, block.text) ?? []);
  const claims: EvidenceClaim[] = [];
  const add = (claim: string, evidence: EvidenceRef[]) => {
    if (evidence.length && evidence.every(ref => ref.location) && numericProvenance(claim, evidence)) claims.push({ claim, refs: evidence });
  };
  const indication = refs(sectionName.indication);
  if (indication.length === 2 && indication[0]!.quote.includes('长期体重管理') && /中度至重度/u.test(indication[1]!.quote)) {
    add(`中国替尔泊肽说明书（修订 ${source.evidence?.edition}）把 SUMMIT 列于临床试验部分。适应症栏列成人 2 型糖尿病、长期体重管理及肥胖成人中重度阻塞性睡眠呼吸暂停。`,
      [...refs(sectionName.date), ...indication, ...refs(sectionName.trial)]);
  }
  const title = refs(sectionName.table);
  const numbers = (heading: string) => {
    const evidence = refs(heading);
    const result = evidence[0]?.quote.match(/\[\s*95%\s*CI\s*\]\s*(-?\d+\.\d+)\s*\*{0,3}\s*\[(-?\d+\.\d+),\s*(-?\d+\.\d+)\]/iu);
    return result && { ref: evidence[0]!, result: `${result[1]}（95% CI ${result[2]} 至 ${result[3]}）` };
  };
  const symptom = numbers(sectionName.symptom), walk = numbers(sectionName.walk), weight = numbers(sectionName.weight);
  if (title.length && symptom && walk && weight) {
    add(`说明书表 21 的第 52 周 ITT 人群表中，KCCQ-CSS 组间差为 ${symptom.result}，量表单位为分。`, [...title, symptom.ref]);
    add(`同表以 LS 均值给出步行变化，6MWD 的组间差为 ${walk.result}，表内单位为米。体重百分比变化的组间差为 ${weight.result}，结果按百分点解读。`,
      [walk.ref, weight.ref]);
  }
  const death = refs(sectionName.events);
  const labelDeath = death[0]?.quote.match(/风险比\s*（\s*95%\s*CI\s*）\s*(\d+\.\d+)\s*\((\d+\.\d+),\s*(\d+\.\d+)\)/u);
  const primaryQuote = main?.text.match(/adjudicated death from cardiovascular causes occurred in [\s\S]{1,240}?hazard ratio, 1\.58; 95% CI, 0\.52 to 4\.83\)/iu)?.[0];
  const published = main && primaryQuote ? evidenceRef(main, primaryQuote) : undefined;
  if (labelDeath && published?.location) {
    add(`说明书表 20 的心血管死亡风险比为 ${labelDeath[1]}（95% CI ${labelDeath[2]} 至 ${labelDeath[3]}）。主论文报告 HR 1.58（95% CI 0.52 至 4.83）。两处估计均不精确，单项死亡的计数差异待核对应分析。`, [...death, published]);
  }
  return claims;
}
