import { digest, cleanText, extractMaterial } from './materials.ts';
import type { Source } from './types.ts';
import { licensedGuidelineEntry, officialSites, siteFor } from './official-search.ts';
import { textBlocks, selectedBlocks, blockText } from './source-evidence.ts';
import { bibliographicEntry } from './source-access.ts';
import { PublicReadCache } from './public-cache.ts';
import { createHash } from 'node:crypto';
// @ts-expect-error Shared legacy Host module; one gate is used by every lookup path.
import { reserveHost } from '../legacy/lib/http.js';

export type RetrievedSource = Omit<Source, 'id'>;
const HOSTS = new Set([
  'pubmed.ncbi.nlm.nih.gov', 'pmc.ncbi.nlm.nih.gov', 'www.ncbi.nlm.nih.gov',
  'www.ebi.ac.uk', 'europepmc.org', 'www.europepmc.org', 'api.fda.gov', 'dailymed.nlm.nih.gov',
  'www.nice.org.uk', 'www.who.int', 'iris.who.int', 'www.niddk.nih.gov',
  'www.cdc.gov', 'www.nhs.uk', 'www.nhc.gov.cn', 'nhc.gov.cn', 'kdigo.org',
  'www.consort-spirit.org',
  ...officialSites.flatMap(s => [s.host, ...s.aliases]),
]);
export interface PublicDocument { bytes: Uint8Array; url: string; contentType: string; status: number; }
export interface ImportOptions { focus?: string; refresh?: boolean; cache?: PublicReadCache<PublicDocument>; ncbiEmail?: string; }
export function approvedPublicUrl(input: string): URL {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !HOSTS.has(url.hostname)) throw Error('仅支持白名单中的官方HTTPS资料地址');
  url.hash = ''; return url;
}
const decode = (s: string): string => s.replace(/&#x([\da-f]+);/gi, (_, n: string) => String.fromCodePoint(Math.min(0x10ffff, parseInt(n, 16))))
  .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Math.min(0x10ffff, Number(n))))
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');
export function readableHtml(html: string): string {
  return cleanText(decode(html.replace(/<(script|style|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(?:p|div|li|section|h[1-6]|tr|article)>|<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n/g, '\n\n')));
}
export interface PublicReadOptions { approve?: (input: string) => URL; accept?: string; timeoutMs?: number; missingStatuses?: number[] }
export async function publicBytes(input: string, signal: AbortSignal, fetcher: typeof fetch = fetch, options: PublicReadOptions = {}): Promise<PublicDocument> {
  try { return await publicBytesOnce(input, signal, fetcher, options); }
  catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && (error.name === 'TimeoutError' || /timeout|timed out/i.test(error.message))) throw Error(options.timeoutMs ? '官方资料读取超时，本次尚未取得该依据。' : '官方资料读取超时（25秒），本次尚未取得该依据。优先复用已取得资料，或换一个官方来源；不要反复重试相同查询');
    throw error;
  }
}
async function publicBytesOnce(input: string, signal: AbortSignal, fetcher: typeof fetch, options: PublicReadOptions): Promise<PublicDocument> {
  const approve = options.approve ?? approvedPublicUrl;
  let url = approve(input);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? 25_000)]);
  for (let redirects = 0; redirects < 4; redirects++) {
    if (['www.ebi.ac.uk', 'api.crossref.org', 'api.unpaywall.org'].includes(url.hostname)) await reserveHost(url.hostname, deadline);
    const response = await fetcher(url, { redirect: 'manual', signal: deadline, headers: { Accept: options.accept ?? 'application/json,text/html,application/pdf,text/plain', 'User-Agent': 'iPolloWork-Medical-Workbench' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location'); await response.body?.cancel();
      if (!location) throw Error('官方来源重定向无效');
      url = approve(new URL(location, url).href); continue;
    }
    if (!response.ok && response.status !== 404 && !options.missingStatuses?.includes(response.status)) { await response.body?.cancel(); throw Error(response.status === 429 ? '官方资料服务触发限流（HTTP 429），本次未取得依据，请稍后重试' : `官方资料服务返回HTTP ${response.status}，尚未取得依据`); }
    if (Number(response.headers.get('content-length') ?? 0) > 8 * 1024 * 1024) { await response.body?.cancel(); throw Error('公开资料超过8 MB，请另行导入获准的文件'); }
    const reader = response.body?.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    if (!reader) throw Error('官方来源没有可读内容');
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        size += value.length; if (size > 8 * 1024 * 1024) throw Error('公开资料超过8 MB'); chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return { bytes, url: url.href, contentType: response.headers.get('content-type') ?? '', status: response.status };
  }
  throw Error('官方来源重定向过多，尚未取得资料');
}
const row = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
const valueText = (value: unknown): string => typeof value === 'string' ? value : '';

export function publicArticleDoi(input: string): string | undefined {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  const path = decodeURIComponent(url.pathname);
  const doi = url.hostname === 'doi.org' ? path.slice(1) : url.hostname === 'www.nejm.org' || url.hostname === 'nejm.org'
    ? /^\/doi\/(?:(?:full|abs|pdf|pdfplus)\/)?(10\.1056\/.+)$/iu.exec(path)?.[1] : undefined;
  return doi && /^10\.\d{4,9}\/[\w().;:\/-]{1,150}$/u.test(doi) ? doi.toLowerCase() : undefined;
}

async function pmcLocation(doi: string, signal: AbortSignal, fetcher: typeof fetch | undefined, options: ImportOptions) {
  const converter = new URL('https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/');
  converter.search = new URLSearchParams({ ids: doi, idtype: 'doi', format: 'json', tool: 'doctor-workbench' }).toString();
  if (options.ncbiEmail) converter.searchParams.set('email', options.ncbiEmail);
  const response = await publicBytes(converter.href, signal, fetcher);
  let records: unknown;
  try { records = row(JSON.parse(new TextDecoder().decode(response.bytes))).records; }
  catch { throw Error('PMC 未返回可核对的文献标识，全文尚未取得'); }
  const match = (Array.isArray(records) ? records : []).map(row).find(item => valueText(item.doi).toLowerCase() === doi && /^PMC\d+$/u.test(valueText(item.pmcid)) && item.live !== false);
  if (!match) throw Error('PMC 未返回此 DOI 的可公开阅读正文。可用 DOI 或 PMID 检索摘要，或导入获准使用的全文');
  return { url: new URL(`https://pmc.ncbi.nlm.nih.gov/articles/${match.pmcid}/`), pmid: /^\d{1,9}$/u.test(String(match.pmid ?? '')) ? String(match.pmid) : undefined };
}
function source(name: string, text: string, url: string, acquired: Source['acquired']): RetrievedSource {
  const full = cleanText(text);
  const body = full.length > 40_000 ? full.slice(0, 39_900) + '\n\n【本次资料已截断，不能视为完整原文。】' : full;
  return { name: name.slice(0, 200), text: body, sha256: digest(body), url, acquired, retrievedAt: new Date().toISOString() };
}

function pageMeta(html: string, name: string): string | undefined {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (tag.match(/\bname\s*=\s*["']([^"']+)["']/iu)?.[1]?.toLowerCase() !== name) continue;
    const value = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/iu);
    return value ? decode(value[1] ?? value[2] ?? '').trim() : undefined;
  }
}

async function readPubmedPage(pmid: string, signal: AbortSignal, fetcher?: typeof fetch): Promise<RetrievedSource> {
  const url = `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
  try {
    const response = await publicBytes(url, signal, fetcher);
    const html = new TextDecoder().decode(response.bytes);
    const title = pageMeta(html, 'citation_title');
    if (response.status !== 200 || approvedPublicUrl(response.url).href !== url ||
      pageMeta(html, 'citation_pmid') !== pmid || !title) throw Error('PubMed 未返回该 PMID 的文章页');
    const section = html.match(/<div\b[^>]*\bid=["']eng-abstract["'][^>]*>([\s\S]*?)<\/div>/iu)?.[1];
    const abstract = section ? readableHtml(section) : '';
    const doi = pageMeta(html, 'citation_doi');
    const text = [title, `PMID：${pmid}${doi ? '；DOI：' + doi : ''}`, '来源：PubMed 单篇文章',
      abstract ? '实际取得摘要，未读取全文：\n' + abstract : '仅取得题录，未读摘要或全文，不能推断具体研究结果。'].join('\n');
    return { ...source(title, text, url, abstract ? 'abstract' : 'metadata'),
      research: { kind: 'paper', pmid, ...(doi ? { doi } : {}), nctIds: [...new Set(abstract.match(/\bNCT\d{8}\b/gu) ?? [])] } };
  } catch (error) {
    signal.throwIfAborted();
    const rows = await searchPublicSources('literature', `EXT_ID:${pmid} AND SRC:MED`, 1, signal, fetcher).catch(() => { signal.throwIfAborted(); return []; });
    const match = rows.find(row => row.research?.pmid === pmid);
    if (match) return match;
    throw error;
  }
}

/** Calls public source APIs only; query must be general medical terms, never internal case text. */
export async function searchPublicSources(kind: 'literature' | 'drug-labels', query: string, limit: number, signal: AbortSignal, fetcher?: typeof fetch): Promise<RetrievedSource[]> {
  if (!query.trim() || query.length > 350) throw Error('请使用简短的通用医学检索词');
  const count = Math.min(kind === 'drug-labels' ? 2 : 5, Math.max(1, limit));
  if (kind === 'literature') {
    const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
    url.searchParams.set('query', query); url.searchParams.set('format', 'json'); url.searchParams.set('resultType', 'core'); url.searchParams.set('pageSize', String(count));
    const response = await publicBytes(url.href, signal, fetcher);
    if (response.status !== 200) throw Error('文献服务暂时未取得结果，请调整查询或稍后重试');
    const data = row(JSON.parse(new TextDecoder().decode(response.bytes)));
    const records = row(data.resultList).result;
    if (!Array.isArray(records)) throw Error('文献服务响应不完整');
    return records.slice(0, count).map(value => {
      const r = row(value); const title = readableHtml(valueText(r.title));
      const abstract = readableHtml(valueText(r.abstractText)); const pmid = valueText(r.pmid);
      const index = valueText(r.source), id = valueText(r.id), doi = valueText(r.doi);
      const url = index && id ? `https://europepmc.org/article/${encodeURIComponent(index)}/${encodeURIComponent(id)}`
        : /^\d+$/u.test(pmid) ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : '';
      const design = strings(row(r.pubTypeList).pubType).join('；');
      return { ...source(title || '医学文献记录', `来源：Europe PMC / ${index}${index === 'PPR' ? '（预印本，尚未同行评审）' : ''}\n标题：${title}\n作者：${valueText(r.authorString)}\n发表时间：${valueText(r.firstPublicationDate) || valueText(r.pubYear)}\n期刊：${valueText(row(row(r.journalInfo).journal).title)}\nPMID：${pmid}\nDOI：${doi}\n文献类型：${design || '未索引'}\n${abstract ? '实际取得摘要，未读取全文：\n' + abstract : '仅取得题录，未读摘要或全文，不能推断具体研究结果。'}`, url, abstract ? 'abstract' : 'metadata'),
        research: { kind: 'paper' as const, ...(pmid ? { pmid } : {}), ...(doi ? { doi } : {}), ...(design ? { design } : {}), nctIds: [...new Set(abstract.match(/\bNCT\d{8}\b/gu) ?? [])] } };
    });
  }
  if (!/^[\w\s-]{2,120}$/.test(query)) throw Error('药品查询请使用英文通用名，例如warfarin或ibuprofen');
  const url = new URL('https://api.fda.gov/drug/label.json');
  url.searchParams.set('search', `openfda.generic_name:"${query.trim()}"`); url.searchParams.set('limit', String(count));
  const response = await publicBytes(url.href, signal, fetcher);
  const data = row(JSON.parse(new TextDecoder().decode(response.bytes)));
  if (response.status === 404 && row(data.error).code === 'NOT_FOUND') return [];
  if (!Array.isArray(data.results)) throw Error('药品说明书服务响应不完整');
  return data.results.slice(0, count).map(value => {
    const r = row(value); const fda = row(r.openfda);
    const title = strings(fda.generic_name).join(' / ') || query;
    const fields = [['boxed_warning', '黑框警告'], ['drug_interactions', '药物相互作用'], ['contraindications', '禁忌'], ['warnings_and_cautions', '警告与注意事项'], ['warnings', '警告'], ['indications_and_usage', '适应证']] as const;
    const sections = fields.map(([key, label]) => `【${label}】\n${strings(r[key]).join('\n') || '本条记录未提供该字段；不代表无相关风险。'}`).join('\n\n');
    const setId = valueText(r.set_id); const canonical = /^[\da-f-]{36}$/i.test(setId) ? `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${setId}` : url.href;
    return source(`美国说明书：${title}`, `资料来源：openFDA Drug Labeling，美国药品说明书；不是中国本地审方规则。\n通用名：${title}\n商品名：${strings(fda.brand_name).join(' / ')}\n说明书生效日期：${valueText(r.effective_time)}\n${sections}\n\n仅供资料核查，需要结合本地说明书、院内规则与医生或药师判断。`, canonical, 'label');
  });
}

export async function importPublicSource(input: string, signal: AbortSignal, fetcher?: typeof fetch, options: ImportOptions = {}): Promise<RetrievedSource> {
  signal.throwIfAborted();
  if (options.focus !== undefined && (typeof options.focus !== 'string' || options.focus.length > 180)) throw Error('资料定位词不能超过180字');
  const doi = publicArticleDoi(input);
  const article = doi ? await pmcLocation(doi, signal, fetcher, options) : undefined;
  let url = article?.url ?? approvedPublicUrl(input);
  if (bibliographicEntry(url.href)) throw Error('这是检索入口或结果列表，仅供定位。请选择单篇文献的 PMID、DOI 或文章链接。');
  if (licensedGuidelineEntry(url)) throw Error('已定位官方指南入口。自动处理条文需要出版方许可，可导入获准用于分析的文件。');
  const regulator = /^(?:www\.)?(?:nmpa\.gov\.cn|cde\.org\.cn)$/u.test(url.hostname);
  if (regulator && url.pathname === '/') throw Error('请导入具体药品公告、审评报告或附件的网址');
  if (url.hostname === 'pubmed.ncbi.nlm.nih.gov') return readPubmedPage(url.pathname.split('/')[1]!, signal, fetcher);
  if (url.hostname === 'europepmc.org' || url.hostname === 'www.europepmc.org') {
    const [, , index, identifier] = url.pathname.split('/');
    if (index?.toUpperCase() === 'MED' && /^\d+$/u.test(identifier ?? '')) return readPubmedPage(identifier!, signal, fetcher);
    if (index?.toUpperCase() === 'PMC' && /^PMC\d+$/iu.test(identifier ?? '')) url = new URL(`https://pmc.ncbi.nlm.nih.gov/articles/${identifier!.toUpperCase()}/`);
    else throw Error('该索引页面仅供定位。请按 PMID 或 DOI 检索摘要，或导入获准使用的论文原件。');
  }
  const cached = !options.refresh ? options.cache?.get(url.href) : undefined;
  const response = cached?.value ?? await publicBytes(url.href, signal, fetcher).catch(error => {
    if (regulator && error instanceof Error && /HTTP 412\b/u.test(error.message)) {
      throw Error('该官方页只保留入口（HTTP 412）。请打开官网，取得原件后导入。');
    }
    throw error;
  });
  if (response.status !== 200) throw Error('官方资料页面不存在或不可读取');
  if (bibliographicEntry(response.url)) throw Error('文章地址转至检索入口，本次没有取得文章资料。');
  const retrievedAt = new Date(cached?.at ?? options.cache?.set(url.href, response) ?? Date.now()).toISOString();
  const originalSha256 = createHash('sha256').update(response.bytes).digest('hex');
  const make = (name: string, body: string, pages?: number, acquired: 'fulltext' | 'abstract' = 'fulltext'): RetrievedSource => {
    const all = textBlocks(body); const blocks = selectedBlocks(all, options.focus);
    const selection = acquired === 'fulltext' && blocks.length === all.length ? 'complete' : 'excerpts';
    const site = siteFor(new URL(response.url));
    const edition = (name + '\n' + body.slice(0, 1200)).match(/(?:19|20)\d{2}\s*年版|\b(?:19|20)\d{2}\s+(?:guideline|edition)/i)?.[0];
    const snapshot = blockText(blocks);
    return {
      name: name.slice(0, 200), text: snapshot, sha256: digest(snapshot), url: response.url, retrievedAt, acquired, ...(pages ? { pages } : {}),
      ...(article && doi ? { research: { kind: 'paper' as const, doi, pmid: article.pmid, nctIds: [] } } : {}),
      evidence: { publisher: site?.publisher ?? new URL(response.url).hostname, region: site?.region ?? '待核对', ...(edition ? { edition } : {}), currentness: 'unconfirmed', originalSha256, selection, ...(options.focus ? { focus: options.focus } : {}), blocks },
    };
  };
  if (response.contentType.includes('pdf') || new TextDecoder().decode(response.bytes.subarray(0, 5)) === '%PDF-') {
    const parsed = await extractMaterial({ name: '官方公开资料.pdf', base64: Buffer.from(response.bytes).toString('base64') }, 'pending');
    signal.throwIfAborted();
    const title = parsed.text.replace(/【PDF 第\d+页】/g, '').trim().split('\n').filter(Boolean).slice(0, 3).join(' ').slice(0, 150);
    return make(title || '官方公开PDF资料', parsed.text, parsed.pages);
  }
  if (/application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/i.test(response.contentType) ||
      response.bytes[0] === 0x50 && response.bytes[1] === 0x4b && /\.docx$/i.test(new URL(response.url).pathname)) {
    const filename = decodeURIComponent(new URL(response.url).pathname.split('/').at(-1) ?? '').replace(/[^\p{L}\p{N}_.()（） -]/gu, '');
    const parsed = await extractMaterial({ name: '官方公开资料.docx', base64: Buffer.from(response.bytes).toString('base64') }, 'pending');
    signal.throwIfAborted();
    return make(filename || '官方公开 Word 资料', parsed.text);
  }
  const html = new TextDecoder().decode(response.bytes);
  const title = readableHtml(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? url.hostname);
  const articleBody = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/iu)?.[1];
  const finalUrl = new URL(response.url);
  const pmc = /^(?:pmc|www)\.ncbi\.nlm\.nih\.gov$/u.test(finalUrl.hostname) && /^\/(?:pmc\/)?articles\//u.test(finalUrl.pathname);
  const text = readableHtml(pmc ? (articleBody ?? html) : html);
  if (new URL(response.url).hostname === 'rs.yiigle.com' && /试读结束[\s\S]{0,100}全文阅读权限/u.test(text)) {
    const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].find(match => /\bname\s*=\s*["']eprints\.abstract["']/i.test(match[0]));
    const content = meta?.[0].match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const abstract = readableHtml(content?.[1] ?? content?.[2] ?? '').replace(/^null\s+/u, '').trim();
    if (abstract.length < 30) throw Error('期刊页提示需要全文权限，本次未取得可核对的摘要。');
    return make(title, '实际取得摘要，未读取全文：\n' + abstract, undefined, 'abstract');
  }
  if (text.length < 150 || /^(?:enable javascript|you need to enable javascript)/i.test(text) ||
    (pmc && (!articleBody || !/\b(?:methods|materials and methods)\b/i.test(text) || !/\b(?:results|discussion|conclusions?)\b/i.test(text)))) {
    throw Error(regulator ? '已定位官方入口，页面未返回可核对的正文。请打开官网，取得原件后导入。'
      : '官方页面未返回可核对的正文，可改查摘要或导入获准的资料');
  }
  return make(title, text);
}
