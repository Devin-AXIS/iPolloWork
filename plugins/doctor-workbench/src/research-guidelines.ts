import { createHash } from 'node:crypto';
import { digest, extractMaterial, readPdfText } from './materials.ts';
import { publicBytes } from './public-sources.ts';
import { pmcRecord } from './literature-fulltext.ts';
import { readJats } from './literature-jats.ts';
import { blockText, evidenceRef } from './source-evidence.ts';
import type { EvidenceRef, Source, SourceBlock } from './types.ts';

export interface GuidelineComparison {
  name: string; publisher: string; date: string; status: '已核对相关原文' | '原文入口' | '读取失败';
  population: string; recommendation: string; grade: string; location: string; url: string; refs: EvidenceRef[]; documentType?: string;
}

const china = {
  key: 'china', name: '射血分数保留的心力衰竭诊断与治疗中国专家共识2025',
  publisher: '中国循环杂志 · 共识制定工作组', date: '2025-11',
  url: 'https://www.ddzxhospital.com/library/up_f/file/20260204/202602041401306305.pdf',
  index: 'https://www.sinomed.ac.cn/article.do?ui=2026127688',
  doi: '10.3969/j.issn.1000-3614.2025.11.001', region: '中国', location: '陈述 12 · 期刊第 1052 页',
} as const;
const hfa = {
  key: 'hfa', name: 'European Journal of Heart Failure 肥胖与心衰用药专家共识',
  publisher: 'European Journal of Heart Failure', date: '2025-11',
  url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12765371/',
  doi: '10.1002/ejhf.70082', region: '国际', location: 'Expert advice / Patient selection',
} as const;
const esc = {
  key: 'esc', name: '2026 ESC 心力衰竭管理指南',
  publisher: '欧洲心脏病学会 · European Heart Journal', date: '2026-08-28',
  url: 'https://www.escardio.org/guidelines/clinical-practice-guidelines/all-esc-practice-guidelines/heart-failure/',
  doi: '10.1093/eurheartj/ehag100', region: '国际', location: '§10.1 · Recommendation Table 18',
} as const;

const acc = {
  key: 'acc', name: '2026 ACC 射血分数保留型心衰专家决策路径 · 官方要点',
  publisher: '美国心脏病学会', date: '2026-07-23',
  url: 'https://www.acc.org/-/media/Non-Clinical/Files-PDFs-Excel-MS-Word-etc/Tools-and-Practice-Support/Clinical-Solutions/2026/B26070-HFpEF-Management-ECDP-Key-Takeaways.pdf',
  doi: '10.1016/j.jacc.2026.06.018', region: '国际', location: 'PDF 第 1 页 · Personalize therapy based on phenotype',
} as const;
const kdigo = {
  key: 'kdigo', name: 'KDIGO 2024 慢性肾病指南 · 执行摘要',
  publisher: 'KDIGO · Kidney International', date: '2024',
  url: 'https://kdigo.org/wp-content/uploads/2017/02/KDIGO-2024-CKD-Guideline-Executive-Summary.pdf',
  doi: '10.1016/j.kint.2023.10.016', region: '国际', location: 'PDF 第 11 页 · 表 4',
} as const;
const hfpefPlan = [china, hfa, acc, esc] as const;
type Plan = typeof hfpefPlan[number] | typeof kdigo;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const chinaSourceHash = 'a97609411670984a83b0c6a26bcaf29086d6fce1e489a25b41bd97530bb8b59f';

export function guidelineTargets(question: string, hfpef: boolean, regions: readonly ('china' | 'international')[]): Plan[] {
  const kidneyQuery = /慢性肾(?:脏)?病|\bCKD\b|chronic kidney disease/iu.test(question) && /SGLT\s*[-‑–]?\s*2|格列净/iu.test(question);
  const plan = hfpef ? hfpefPlan : kidneyQuery ? [kdigo] : [];
  return plan.filter(item => regions.includes(item.region === '中国' ? 'china' : 'international'));
}

function snapshot(item: Plan, bytes: Uint8Array, body: SourceBlock[], publisher: string): Omit<Source, 'id'> {
  const blocks = [{ id: 'b1', paragraph: 1, text: item.name + '\n' + (item.key === 'acc' ? '对应期刊决策路径 DOI ' : 'DOI ') + item.doi }, ...body.map((b, index) => ({ ...b, id: 'b' + (index + 2), paragraph: index + 2 }))];
  const text = blockText(blocks);
  return { name: item.name, url: item.url, text, sha256: digest(text), retrievedAt: new Date().toISOString(), acquired: 'fulltext',
    evidence: { publisher, region: item.region, publishedAt: item.date, edition: item.date, currentness: 'unconfirmed', originalSha256: hash(bytes), selection: 'excerpts', blocks } };
}

async function chinaConsensusSnapshot(bytes: Uint8Array, signal: AbortSignal) {
  const blocks = await readPdfText(bytes, async (count, pageText) => {
    if (count < 12 || !(await pageText(1)).replace(/\s+/gu, '').includes(china.doi)) throw Error('期刊正文 DOI 或页数不符');
    const page = await pageText(12);
    const excerpt = page.match(/陈述\s*12\s*[:：]\s*合并肥胖[\s\S]{1,620}?(?=证\s*据\s*概\s*述)/u)?.[0]?.trim();
    if (!/\b1052\b/u.test(page) || !excerpt || !/推荐强度\s*[:：]\s*条件\s*证据质量\s*[:：]\s*B\b/u.test(excerpt) ||
      !/司\s*美\s*格\s*鲁\s*肽[\s\S]*替\s*尔\s*泊\s*肽/u.test(excerpt)) throw Error('陈述 12 或本条的推荐强度与证据质量尚未核对');
    const selected: SourceBlock[] = [{ id: '', paragraph: 0, page: 12, heading: '陈述 12', text: excerpt }];
    if (count < 19) return selected;
    const bibliography = await pageText(19);
    const context = page.slice(page.indexOf(excerpt) + excerpt.length);
    const anchors = [
      /STEP-HFpEF\s*研\s*究\s*纳\s*入[\s\S]{1,360}?\[102\]/u,
      /2024\s*年发表的\s*STEP-HFpEF DM\s*研究[\s\S]{1,360}?\[103\]/u,
      /近期发表的\s*SUMMIT\s*试验[\s\S]{1,590}?\[104\]/u,
    ];
    for (const [index, anchor] of anchors.entries()) {
      const number = index + 102;
      const citation = new RegExp(`^\\[${number}\\]\\s*[\\s\\S]{15,360}?(?=^\\[${number + 1}\\])`, 'mu').exec(bibliography)?.[0]?.trim();
      const mention = anchor.exec(context)?.[0]?.trim();
      if (!citation || !mention) continue;
      selected.push({ id: '', paragraph: 0, page: 12, heading: `陈述 12 · 证据 ${number}`, text: mention },
        { id: '', paragraph: 0, page: 19, heading: `参考文献 ${number}`, text: citation });
    }
    return selected;
  });
  signal.throwIfAborted();
  return snapshot(china, bytes, blocks, china.publisher);
}

/** A locally supplied copy can stand in for this already verified public PDF. */
export function importKnownConsensus(bytes: Uint8Array, signal: AbortSignal) {
  return hash(bytes) === chinaSourceHash ? chinaConsensusSnapshot(bytes, signal) : undefined;
}

export const isChinaConsensus = (source: Pick<Source, 'url' | 'acquired' | 'evidence'>) => source.url === china.url &&
  source.acquired === 'fulltext' && source.evidence?.blocks.some(block => block.page === 12 && block.heading === '陈述 12');

async function chinaSource(signal: AbortSignal, fetcher: typeof fetch) {
  const doc = await publicBytes(china.url, signal, fetcher, { approve: input => {
    const url = new URL(input);
    if (url.href !== china.url || url.username || url.password) throw Error('共识文件地址发生变化');
    return url;
  }, accept: 'application/pdf', timeoutMs: 45_000 });
  if (doc.status !== 200) throw Error('中国共识文件未能打开');
  return chinaConsensusSnapshot(doc.bytes, signal);
}

async function hfaSource(signal: AbortSignal, fetcher: typeof fetch) {
  const pmcid = 'PMC12765371';
  const locate = (response: Awaited<ReturnType<typeof pmcRecord>>) => {
    const parsed = readJats(new TextDecoder().decode(response.bytes));
    const blocks = parsed.blocks.filter(block => /Heart failure phenotype|Conclusions$|Heart failure staging/.test(block.heading ?? '') &&
      /primarily in individuals with HFpEF and obesity|Stage C \(symptomatic HF\)|Recent trials have demonstrated benefits/i.test(block.text));
    if (response.status !== 200 || parsed.ids.doi !== hfa.doi || !parsed.license || parsed.retracted || !blocks.length) throw Error('国际专家共识的版本、许可或相关段落未通过核验');
    return snapshot(hfa, response.bytes, blocks.slice(0, 3), hfa.publisher + ' · ' + parsed.license);
  };
  try {
    return locate(await pmcRecord(pmcid, signal, fetcher));
  } catch {
    signal.throwIfAborted();
    const alternative = `https://www.ebi.ac.uk/EuropePMC/webservices/rest/${pmcid}/fullTextXML`;
    const response = await publicBytes(alternative, signal, fetcher, { approve: input => {
      const url = new URL(input);
      if (url.href !== alternative || url.username || url.password) throw Error('欧洲共识的公开副本地址发生变化');
      return url;
    }, accept: 'application/xml,text/xml', timeoutMs: 10_000 });
    return locate(response);
  }
}

async function officialExcerpt(item: typeof acc | typeof kdigo, signal: AbortSignal, fetcher: typeof fetch) {
  const doc = await publicBytes(item.url, signal, fetcher, { approve: input => {
    const url = new URL(input);
    if (url.href !== item.url || url.username || url.password) throw Error('官方文件地址发生变化');
    return url;
  }, accept: 'application/pdf', timeoutMs: 35_000 });
  if (doc.status !== 200) throw Error('官方 PDF 未能打开');
  const source = await extractMaterial({ name: `${item.key}.pdf`, base64: Buffer.from(doc.bytes).toString('base64') }, 'S0');
  const pages = source.text.split(/【PDF 第\d+页】/u).slice(1);
  const block = (text: string, page: number, heading: string): SourceBlock => ({ text, page, heading, id: '', paragraph: 0 });
  signal.throwIfAborted();
  if (item.key === 'acc') {
    const page = pages[0] ?? '';
    const excerpt = /add incretin-based\s+therapy in obesity to improve weight and\s+functional status/u.exec(page)?.[0];
    if (!/2026 ACC Expert Consensus\s+Decision Pathway/u.test(page) || !page.includes('Personalize therapy based on phenotype') || !excerpt) {
      throw Error('ACC 官方要点的版本或肥胖表型段落未通过定位');
    }
    return snapshot(item, doc.bytes, [block(excerpt, 1, 'Personalize therapy based on phenotype')], item.publisher);
  }
  const index = pages.findIndex(page => page.includes('Recommendation 3.7.2:'));
  const page = pages[index] ?? '';
  const first = /Recommendation 3\.7\.2:[\s\S]{1,500}?(?=Practice Point 3\.7\.3)/u.exec(page)?.[0].trim();
  const second = /Recommendation 3\.7\.3:[\s\S]{1,420}?(?=3\.8 Mineralocorticoid)/u.exec(page)?.[0].trim();
  if (!pages.slice(0, 2).join('').replace(/\s+/gu, '').includes(item.doi) ||
      !first || !/\(1A\)[\s\S]*eGFR\s*[≥‡]\s*20[\s\S]*ACR\s*[≥‡]\s*200\s+mg\/g[\s\S]*heart failure, irrespective of level of albuminuria/u.test(first) ||
      !second || !/eGFR\s+20 to 45[\s\S]*ACR\s*<\s*200\s+mg\/g[\s\S]*\(2B\)/u.test(second)) {
    throw Error('KDIGO 2024 执行摘要的版本、适用阈值或推荐等级未通过定位');
  }
  return snapshot(item, doc.bytes, [block(first, index + 1, 'Recommendation 3.7.2'), block(second, index + 1, 'Recommendation 3.7.3')], item.publisher);
}

export async function readResearchGuideline(item: Plan, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  if (item.key === 'china') return chinaSource(signal, fetcher);
  if (item.key === 'hfa') return hfaSource(signal, fetcher);
  if (item.key === 'acc' || item.key === 'kdigo') return officialExcerpt(item, signal, fetcher);
  // The ESC publisher requires a licence for automated processing. Retain the
  // publication entry and locator so the reader can browse the official table.
  return undefined;
}

export function compareResearchGuidelines(plan: Plan[], sources: Source[], attempted: { value: string; message?: string }[]): GuidelineComparison[] {
  return plan.flatMap((item): GuidelineComparison[] => {
    const source = sources.find(row => row.url === item.url && row.acquired === 'fulltext');
    const refs = source?.evidence?.blocks.slice(1).filter(block => item.key !== 'china' || block.heading === '陈述 12')
      .flatMap(block => evidenceRef(source, block.text.slice(0, 650)) ?? []) ?? [];
    const documentType = item.key === 'acc' ? '官方路径要点' : item.key === 'kdigo' ? '指南执行摘要' : item.key === 'esc' ? '正式指南' : '专家共识';
    const common = { name: item.name, publisher: item.publisher, date: item.date, location: item.location, url: item.url, refs, documentType };
    if (item.key === 'esc') return [{ ...common, status: '原文入口', population: '见原表', grade: '授权后核对',
      recommendation: '已定位正式发布版本。当前保留学会入口与条文位置，待取得允许自动分析的授权。' }];
    if (!refs.length || item.key === 'kdigo' && refs.length !== 2) return [{ ...common, refs: [], status: '读取失败', population: '待核对', grade: '待核对',
      ...(item.key === 'china' ? { url: item.index } : {}),
      recommendation: (attempted.find(log => log.value === item.url)?.message ?? '本轮未取得可核对的条文或正文。') +
        (item.key === 'china' ? ' 链接可核对期刊题录，取得原件后复核陈述 12。' : '') }];
    const read = { ...common, status: '已核对相关原文' as const };
    if (item.key === 'china') return [{ ...read, population: '肥胖合并 HFpEF，伴或不伴 2 型糖尿病',
      grade: '条件推荐 · 证据质量 B', recommendation: '司美格鲁肽的目标是减重、改善心衰症状与运动能力。替尔泊肽的目标包括心血管死亡或心衰恶化复合终点及健康状态。' }];
    if (item.key === 'acc') return [{ ...read, population: '肥胖表型 HFpEF', grade: '所引官方要点未列正式分级',
      recommendation: '文件把肠促胰素类治疗放在肥胖表型管理，目标是改善体重与功能状态。' }];
    if (item.key === 'kdigo') return [
      { ...read, location: item.location + ' · 3.7.2', refs: [refs[0]!], grade: '1A',
        population: '成人 CKD，eGFR ≥20 mL/min/1.73 m² 且尿 ACR ≥200 mg/g，或合并心衰',
        recommendation: '推荐使用 SGLT2 抑制剂。合并心衰时条文无白蛋白尿水平限制。' },
      { ...read, location: item.location + ' · 3.7.3', refs: [refs[1]!], grade: '2B',
        population: '成人 CKD，eGFR 20–45 mL/min/1.73 m² 且尿 ACR <200 mg/g', recommendation: '建议使用 SGLT2 抑制剂。' },
    ];
    return [{ ...read, population: '主要为肥胖合并 HFpEF 人群',
      grade: '专家共识 · 所引段落未赋正式推荐等级', recommendation: '以体重、活动耐量和生活质量为重点，按心衰阶段与表型选取人群。硬结局仍需更直接的试验证据。' }];
  });
}
