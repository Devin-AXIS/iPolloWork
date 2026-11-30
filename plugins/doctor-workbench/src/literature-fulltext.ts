import { createHash } from 'node:crypto';
import { basename, extname } from 'node:path';
import { unzipSync } from 'fflate';
import { digest, extractMaterial } from './materials.ts';
import { openLicense, readJats } from './literature-jats.ts';
import type { JatsDocument } from './literature-jats.ts';
import { publicBytes } from './public-sources.ts';
import { blockText, textBlocks } from './source-evidence.ts';
import type { NcbiSettings } from './ncbi-settings.ts';
import type { WorkbenchStore } from './store.ts';
import type { FullTextAttempt, Job, LiteratureDocument, OpenVersionCheck, Source, SourceBlock } from './types.ts';

const pmc = 'https://pmc.ncbi.nlm.nih.gov';
const europe = 'https://www.ebi.ac.uk/EuropePMC/webservices/rest';
const cloud = 'https://pmc-oa-opendata.s3.amazonaws.com';
const timeout = 6500;
const decoder = new TextDecoder('utf-8', { fatal: true });
const pmcidPattern = /^PMC\d+$/i;
const filePattern = /^[A-Z0-9][A-Z0-9._()+ -]{0,159}$/i;
const fileTypes = new Set(['.pdf', '.docx', '.csv', '.tsv', '.txt', '.md']);
const maxSupplementBytes = 8 * 1024 * 1024;
const hash = (bytes: Uint8Array, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');

type NewSource = Omit<Source, 'id'>;
type FetchResult = { status: FullTextAttempt['status']; detail: string; document?: NewSource; supplements?: { name: string; detail: string; documents: NewSource[] }[] };
export type LiteratureAcquisitionSelection = { part: 'article' } | { part: 'supplement'; name: string };
export type FullTextAcquisition = (job: Job, paperIds: string[], signal: AbortSignal, retry?: boolean, selection?: LiteratureAcquisitionSelection) => Promise<Job>;
const wantedSupplement = (name: string, selection?: LiteratureAcquisitionSelection) =>
  !selection || selection.part === 'supplement' && selection.name === name;

function endpoint(input: string, expected: string): URL {
  const url = new URL(input);
  if (url.origin !== new URL(expected).origin || url.pathname !== new URL(expected).pathname ||
    url.username || url.password || url.port || url.search !== new URL(expected).search) throw Error('全文来源返回了未核准的地址');
  url.hash = '';
  return url;
}

function get(input: string, signal: AbortSignal, fetcher: typeof fetch, accept: string) {
  return publicBytes(input, signal, fetcher, { approve: url => endpoint(url, input), accept, timeoutMs: timeout, missingStatuses: [401, 403, 410] });
}

// The PMC OAI service requests one in-flight call and at most three calls in any second.
let nextOai = Promise.resolve();
let earliestOai = 0;
export async function pmcRecord(pmcid: string, signal: AbortSignal, fetcher: typeof fetch) {
  const query = new URLSearchParams({ verb: 'GetRecord', identifier: 'oai:pubmedcentral.nih.gov:' + pmcid.slice(3), metadataPrefix: 'pmc' });
  const pending = nextOai.then(async () => {
    signal.throwIfAborted();
    const wait = earliestOai - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    signal.throwIfAborted();
    earliestOai = Date.now() + 350;
    return get(pmc + '/api/oai/v1/mh/?' + query, signal, fetcher, 'application/xml,text/xml');
  });
  nextOai = pending.then(() => {}, () => {});
  return pending;
}

function matchesIdentity(paper: Source, pmcid: string, ids: Record<string, string>) {
  const seenPmc = (ids.pmcid || ids.pmc || '').replace(/^(?:PMC)?(\d+)$/i, 'PMC$1').toUpperCase();
  if (seenPmc && seenPmc !== pmcid) return false;
  const original = paper.research!;
  if (original.pmid && ids.pmid && ids.pmid !== original.pmid) return false;
  if (original.doi && ids.doi && ids.doi.toLowerCase() !== original.doi.toLowerCase()) return false;
  return Boolean(seenPmc || (original.pmid && ids.pmid === original.pmid) || (original.doi && ids.doi?.toLowerCase() === original.doi.toLowerCase()));
}

async function resolvePmcid(paper: Source, signal: AbortSignal, fetcher: typeof fetch, settings: () => Promise<NcbiSettings>) {
  const { pmcid, pmid, doi } = paper.research!;
  if (pmcid && pmcidPattern.test(pmcid)) return pmcid.toUpperCase();
  const exactPmid = pmid && /^\d{5,9}$/.test(pmid);
  if (!exactPmid && !/^10\.\d{4,9}\/[\w./;():+-]+$/i.test(doi ?? '')) return undefined;
  const query = new URLSearchParams({ ids: exactPmid ? pmid : doi!, idtype: exactPmid ? 'pmid' : 'doi', format: 'json', tool: 'doctor-workbench' });
  const { email } = await settings();
  if (email) query.set('email', email);
  const result = await get(pmc + '/tools/idconv/api/v1/articles/?' + query, signal, fetcher, 'application/json');
  if (result.status !== 200) throw Error('PMC 标识转换未完成（HTTP ' + result.status + '）');
  const data = JSON.parse(decoder.decode(result.bytes)) as { records?: { pmcid?: string; pmid?: number | string; doi?: string }[] };
  const row = data.records?.[0];
  if (!row?.pmcid) return undefined;
  if (!pmcidPattern.test(row.pmcid) || (row.pmid && pmid && String(row.pmid) !== pmid) ||
      (row.doi && doi && row.doi.toLowerCase() !== doi.toLowerCase())) throw Error('PMC 标识与原文献不符，保留已有摘要');
  return row.pmcid.toUpperCase();
}

function snapshot(paper: Source, blocks: SourceBlock[], document: Omit<LiteratureDocument, 'paperSourceId'>, bytes: Uint8Array,
  selection: 'complete' | 'excerpts', url?: string, pages?: number): NewSource {
  const text = blockText(blocks);
  return {
    name: document.part === 'article' ? paper.name : (document.file ?? '附录') + '｜' + paper.name,
    text, sha256: digest(text), url, pages, acquired: 'fulltext', retrievedAt: new Date().toISOString(), research: paper.research,
    literatureDocument: { ...document, paperSourceId: paper.id },
    evidence: { publisher: document.provider, region: '国际', edition: document.version, currentness: 'unconfirmed', originalSha256: hash(bytes), selection, blocks },
  };
}

interface CloudIndex {
  pmcid?: string; pmid?: string | number; doi?: string; version?: number; mid?: string;
  is_pmc_openaccess?: boolean; is_manuscript?: boolean; is_retracted?: boolean;
  license_code?: string; media_urls?: string[];
}
async function cloudIndex(pmcid: string, version: string, signal: AbortSignal, fetcher: typeof fetch) {
  if (!new RegExp('^' + pmcid + '\\.[1-9]\\d*$').test(version)) return undefined;
  const result = await get(cloud + '/metadata/' + version + '.json', signal, fetcher, 'application/json');
  if (result.status !== 200) return undefined;
  const index = JSON.parse(decoder.decode(result.bytes)) as CloudIndex;
  if (index.pmcid !== pmcid || version !== pmcid + '.' + index.version) throw Error('PMC 补充材料版本与正文不符');
  return index;
}

function archivedFiles(bytes: Uint8Array) {
  const files: { name: string; bytes: Uint8Array }[] = [];
  let size = 0; let count = 0;
  const entries = unzipSync(bytes, { filter(entry) {
    if (++count > 30) throw Error('补充压缩包文件过多');
    if (!filePattern.test(entry.name) || !fileTypes.has(extname(entry.name).toLowerCase())) return false;
    size += entry.originalSize;
    if (size > maxSupplementBytes) throw Error('解压后的补充材料超过 8 MB');
    return true;
  } });
  for (const [name, bytes] of Object.entries(entries)) files.push({ name, bytes });
  if (!files.length || files.length > 3) throw Error('补充压缩包缺少可读文档或超过 3 个可读文件');
  return { files, omitted: count > files.length };
}

async function fileSupplement(paper: Source, meta: Omit<LiteratureDocument, 'paperSourceId' | 'part' | 'file'>, file: string,
  index: CloudIndex, version: string, signal: AbortSignal, fetcher: typeof fetch) {
  if (!filePattern.test(file)) throw Error('补充材料使用了无法核对的文件地址');
  const key = '/' + version + '/' + file;
  const asset = (index.media_urls ?? []).map(url => new URL(url)).find(url =>
    url.protocol === 's3:' && url.hostname === 'pmc-oa-opendata' && !url.username && !url.password && !url.port && decodeURIComponent(url.pathname) === key);
  const md5 = asset?.searchParams.get('md5');
  if (!md5 || !/^[a-f\d]{32}$/i.test(md5)) throw Error('PMC 同版本清单中未找到该文件及校验值');
  const ext = extname(file).toLowerCase();
  if (ext !== '.zip' && !fileTypes.has(ext)) throw Error('补充文件格式暂不支持自动提取');
  const result = await get(cloud + '/' + version + '/' + encodeURIComponent(file), signal, fetcher, 'application/octet-stream,application/pdf');
  if (result.status !== 200 || hash(result.bytes, 'md5') !== md5.toLowerCase()) throw Error('补充文件未通过下载或完整性校验');
  const extracted = ext === '.zip' ? archivedFiles(result.bytes) : { files: [{ name: file, bytes: result.bytes }], omitted: false };
  const documents: NewSource[] = [];
  const issues: string[] = [];
  for (const item of extracted.files) {
    signal.throwIfAborted();
    try {
      const material = await extractMaterial({ name: item.name, base64: Buffer.from(item.bytes).toString('base64') }, 'S0');
      documents.push(materialSnapshot(paper, material, { ...meta, part: 'supplement', file: item.name }, item.bytes, result.url));
    } catch (problem) {
      signal.throwIfAborted();
      issues.push(item.name + '未能提取');
    }
  }
  return { documents, detail: [documents.length ? '已核对同版本文件与完整性' : '未取得可引用的补充正文', ...(extracted.omitted ? ['压缩包另有未读取项'] : []), ...issues].join('；') };
}

function materialSnapshot(paper: Source, material: Source, meta: Omit<LiteratureDocument, 'paperSourceId'>, bytes: Uint8Array, url?: string) {
  const blocks = textBlocks(meta.part === 'article' ? paper.name + '\n\n' + material.text : material.text);
  if (/\.(?:tsv|csv)$/i.test(material.name)) {
    blocks.forEach((block, index) => { block.table = material.name; block.tableRow = index + 1; });
  }
  return snapshot(paper, blocks, meta, bytes, 'complete', url, material.pages);
}

export function authorizedLiteratureFile(paper: Source, material: Source, part: LiteratureDocument['part'], bytes: Uint8Array) {
  const front = material.text.replace(/\s+/gu, ' ').slice(0, 18_000);
  const normalized = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const design = paper.research!;
  const doi = design.doi?.toLowerCase();
  const named = normalized(front).includes(normalized(paper.name));
  const identified = named || Boolean(doi && front.toLowerCase().match(/\b10\.\d{4,9}\/[\w./;():+-]+/g)?.some(item => item.replace(/[.)]+$/, '') === doi)) ||
    Boolean(design.pmid && front.match(/\bPMID\s*[:：]?\s*(\d+)\b/gi)?.some(item => item.endsWith(design.pmid!)));
  if (part === 'article' && (!identified || material.text.length < 1500)) throw Error('未能在文件开头核对论文标识或题名，或文件没有足够正文');
  const snapshot = materialSnapshot(paper, material, { part, provider: '授权文件', license: identified ? '用户确认获准分析，已核对身份' : '用户确认获准分析并指定关联，文件内身份未自动核对', file: basename(material.name) }, bytes);
  if (part === 'supplement' && !identified) snapshot.evidence!.selection = 'excerpts';
  return snapshot;
}

export function publisherEntry(source: Pick<Source, 'research'>): string | undefined {
  const doi = source.research?.kind === 'paper' ? source.research.doi?.trim() : undefined;
  return doi && /^10\.\d{4,9}\/[\w./;():+-]+$/i.test(doi) ? 'https://doi.org/' + doi : undefined;
}

/** PLOS exposes per-article JATS through this public text-mining endpoint. */
async function plosVersion(paper: Source, signal: AbortSignal, fetcher: typeof fetch, selection?: LiteratureAcquisitionSelection): Promise<FetchResult | undefined> {
  const doi = paper.research?.doi?.toLowerCase();
  const match = doi?.match(/^10\.1371\/journal\.(pone|pmed|pbio|pcbi|pgen|ppat|pntd|pgph|pdig|pwat|pclm|pstr)\.\d+$/u);
  if (!match) return undefined;
  const journal: Record<string, string> = {
    pone: 'plosone', pmed: 'plosmedicine', pbio: 'plosbiology', pcbi: 'ploscompbiol', pgen: 'plosgenetics', ppat: 'plospathogens',
    pntd: 'plosntds', pgph: 'globalpublichealth', pdig: 'digitalhealth', pwat: 'water', pclm: 'climate', pstr: 'sustainabilitytransformation',
  };
  const url = 'https://journals.plos.org/' + journal[match[1]!] + '/article';
  const endpointUrl = url + '/file?' + new URLSearchParams({ id: doi!, type: 'manuscript' });
  try {
    const suffix = doi!.slice(doi!.lastIndexOf('.') + 1);
    const approve = (input: string) => {
      const candidate = new URL(input);
      if (candidate.href === endpointUrl) return candidate;
      const parts = candidate.pathname.split('/');
      if (candidate.protocol !== 'https:' || candidate.username || candidate.password || candidate.port ||
        candidate.hostname !== 'corpus-prod.f505aadad1e46610c8f8563037eb3c4b.r2.cloudflarestorage.com' ||
        parts.length !== 5 || parts[1] + '/' + parts[2] !== doi || !/^[1-9]\d*$/.test(parts[3] ?? '') ||
        parts[4] !== match[1] + '.' + suffix + '.xml') throw Error('出版商全文跳转未通过地址核对');
      return candidate;
    };
    const result = await publicBytes(endpointUrl, signal, fetcher, { approve, accept: 'application/xml,text/xml', timeoutMs: timeout, missingStatuses: [401, 403, 410] });
    if (result.status === 404 || result.status === 410) return undefined;
    if (result.status !== 200) return { status: '未确认自动读取许可', detail: 'PLOS 原文接口本次未开放' };
    const parsed = readJats(decoder.decode(result.bytes));
    if (parsed.ids.doi?.toLowerCase() !== doi || parsed.retracted || !parsed.blocks.length) throw Error('出版商全文身份或版本未通过核验');
    if (!parsed.license) return { status: '未确认自动读取许可', detail: '出版商全文未声明可自动分析的许可' };
    const meta = { provider: 'PLOS' as const, license: parsed.license };
    return {
      status: '取得正文', detail: '已核对 PLOS 出版商开放正文及许可',
      document: snapshot(paper, parsed.blocks, { ...meta, part: 'article', ...(parsed.references?.length ? { references: parsed.references } : {}) },
        result.bytes, parsed.selection, url + '?id=' + encodeURIComponent(doi!)),
      supplements: parsed.supplements.filter(item => wantedSupplement(item.name, selection)).slice(0, 3).map(item => ({ name: item.name, detail: item.blocks.length ? '已提取出版商正文所附的内嵌附录' : '出版商原文中有附件目录，待导入获准文件',
        documents: item.blocks.length ? [snapshot(paper, item.blocks, { ...meta, part: 'supplement', file: item.name }, result.bytes, item.selection, url + '?id=' + encodeURIComponent(doi!))] : [] })),
    };
  } catch (error) {
    signal.throwIfAborted();
    return { status: '读取失败', detail: error instanceof Error ? error.message : '出版商开放接口未完成' };
  }
}

async function retrieve(paper: Source, signal: AbortSignal, fetcher: typeof fetch, settings: () => Promise<NcbiSettings>, selection?: LiteratureAcquisitionSelection): Promise<FetchResult> {
  let pmcid: string | undefined;
  try { pmcid = await resolvePmcid(paper, signal, fetcher, settings); }
  catch (error) {
    signal.throwIfAborted();
    const publisher = await plosVersion(paper, signal, fetcher, selection);
    if (publisher) return publisher;
    throw error;
  }
  if (!pmcid) return await plosVersion(paper, signal, fetcher, selection) ??
    { status: '未查到公开全文', detail: 'PMC 未返回全文标识，保留题录或摘要及出版商入口' };
  let parsed: JatsDocument | undefined;
  let original: Uint8Array | undefined;
  let provider: 'PMC' | 'Europe PMC' = 'PMC';
  let failure = '';
  let restricted = false;
  for (const kind of ['PMC', 'Europe PMC'] as const) {
    try {
      const result = kind === 'PMC' ? await pmcRecord(pmcid, signal, fetcher)
        : await get(europe + '/' + pmcid + '/fullTextXML', signal, fetcher, 'application/xml,text/xml');
      if (result.status !== 200) { restricted ||= [401, 403].includes(result.status); continue; }
      const candidate = readJats(decoder.decode(result.bytes));
      if (candidate.retracted) return { status: '读取失败', detail: '全文版本有撤稿标记，待复核' };
      if (!candidate.blocks.length) { restricted ||= candidate.availability === 'cannotDisseminateFormat'; continue; }
      if (!matchesIdentity(paper, pmcid, candidate.ids)) throw Error('全文文档身份与已入库论文不符');
      if (!candidate.license) { restricted = true; continue; }
      parsed = candidate; original = result.bytes; provider = kind; break;
    } catch (problem) {
      signal.throwIfAborted();
      failure = problem instanceof Error ? problem.message : '官方全文服务未响应';
    }
  }
  if (!parsed || !original) {
    const publisher = await plosVersion(paper, signal, fetcher, selection);
    if (publisher) return publisher;
    if (restricted) return { status: '未确认自动读取许可', detail: '接口未开放正文或未返回可自动分析的许可，保留摘要' };
    return failure ? { status: '读取失败', detail: failure } : { status: '未查到公开全文', detail: 'PMC 与 Europe PMC 暂无可交付的正文，保留题录或摘要' };
  }
  const articleUrl = pmc + '/articles/' + pmcid + '/';
  const version = parsed.ids['pmcid-ver'] || undefined;
  const manuscript = parsed.ids['manuscript-id'];
  const meta = { provider, license: parsed.license!, version };
  const supplements: NonNullable<FetchResult['supplements']> = [];
  let index: CloudIndex | undefined; let indexRead = false;
  const seen = new Set<string>();
  for (const item of parsed.supplements) {
    if (!wantedSupplement(item.name, selection)) continue;
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    if (supplements.length === 3) { supplements.push({ name: '其余补充材料', detail: '本轮最多检查每篇 3 项，剩余项待补取', documents: [] }); break; }
    try {
      if (item.blocks.length) {
        supplements.push({ name: item.name, detail: '已提取正文所附的内嵌附录', documents: [snapshot(paper, item.blocks,
          { ...meta, part: 'supplement', file: item.name }, original, item.selection, articleUrl)] });
        continue;
      }
      if (!indexRead && version) { indexRead = true; index = await cloudIndex(pmcid, version, signal, fetcher); }
      const cloudLicense = openLicense(index?.license_code ?? '');
      // PMC versioned OA files can also belong to a CC-licensed author manuscript.
      const sameOpenManuscript = index?.is_manuscript === true && index.is_pmc_openaccess === true && manuscript && index.mid === manuscript &&
        cloudLicense?.replace(/ \d+\.\d+$/u, '') === parsed.license?.replace(/ \d+\.\d+$/u, '');
      if (!index || !version || !cloudLicense || index.is_retracted || ((index.is_manuscript || manuscript) && !sameOpenManuscript) ||
          !matchesIdentity(paper, pmcid, { pmcid: index.pmcid ?? '', pmid: String(index.pmid ?? ''), doi: index.doi ?? '' })) throw Error('未能核对补充文件的版本、身份和许可');
      supplements.push({ name: item.name, ...await fileSupplement(paper, meta, item.name, index, version, signal, fetcher) });
    } catch (problem) {
      signal.throwIfAborted();
      supplements.push({ name: item.name, detail: problem instanceof Error ? problem.message : '补充材料读取失败', documents: [] });
    }
  }
  return { status: '取得正文', detail: parsed.selection === 'complete' ? '已提取正文及可读表格；表格为结构化文本' : '正文超过单篇上限，已保存可核对选段',
    document: snapshot(paper, parsed.blocks, { ...meta, part: 'article', ...(parsed.references?.length ? { references: parsed.references } : {}) },
      original, parsed.selection, articleUrl), supplements };
}

export function literatureAcquisition(store: WorkbenchStore, settings: () => Promise<NcbiSettings>, fetcher: typeof fetch = fetch,
  openVersions?: (doi: string, signal: AbortSignal) => Promise<OpenVersionCheck>): FullTextAcquisition {
  return (original, paperIds, signal, retry = false, selection) => store.exclusive('fulltext:' + original.id, async () => {
    let job = await store.get(original.workspaceId, original.id);
    const session = original.sessionId;
    const assertCurrent = (current: Job) => {
      signal.throwIfAborted();
      if (!session || current.sessionId !== session || current.cancelled || current.activeNative === false || current.nativeTurn !== original.nativeTurn ||
          current.kind !== 'literature' || current.materialScope !== 'public') throw Error('只可在当前公开医学文献任务中补取全文');
    };
    assertCurrent(job);
    if (paperIds.length > 6 || paperIds.some(id => !job.sources.some(s => s.id === id && s.research?.kind === 'paper' && !s.literatureDocument))) throw Error('请提供当前任务内最多 6 篇论文的题录或摘要编号');
    for (const id of new Set(paperIds)) {
      assertCurrent(job);
      const previous = job.fullTextAttempts?.find(attempt => attempt.paperSourceId === id);
      const storedArticle = job.sources.find(s => s.literatureDocument?.paperSourceId === id && s.literatureDocument.part === 'article');
      if (selection?.part === 'article' && storedArticle ||
          selection?.part === 'supplement' && (!storedArticle || !previous?.supplements?.some(item => item.name === selection.name && item.status === '未取得'))) continue;
      if ((!retry && (storedArticle || previous)) || (storedArticle && !previous?.supplements?.some(item => item.status === '未取得'))) continue;
      const paper = job.sources.find(s => s.id === id)!;
      let result: FetchResult;
      try { result = await retrieve(paper, signal, fetcher, settings, selection); }
      catch (problem) {
        signal.throwIfAborted();
        result = { status: '读取失败', detail: problem instanceof Error ? problem.message : '官方全文服务未响应' };
      }
      let candidates: OpenVersionCheck | undefined;
      if (!result.document && paper.research?.doi && openVersions) {
        try { candidates = await openVersions(paper.research.doi, signal); }
        catch { signal.throwIfAborted(); }
      }
      job = await store.get(job.workspaceId, job.id);
      assertCurrent(job);
      if (storedArticle && (!result.document || result.document.sha256 !== storedArticle.sha256 ||
          result.document.literatureDocument?.version !== storedArticle.literatureDocument?.version ||
          result.document.literatureDocument?.license !== storedArticle.literatureDocument?.license)) continue;
      const supplements = storedArticle ? previous?.supplements?.map(item => {
        const saved = job.sources.filter(source => item.sourceIds?.includes(source.id));
        if (saved.length) return { name: item.name, detail: item.detail, documents: saved };
        return result.supplements?.find(next => next.name === item.name) ??
          { name: item.name, detail: item.detail, documents: [] };
      }) : result.supplements;
      const attempt: FullTextAttempt = { paperSourceId: id, checkedAt: new Date().toISOString(), status: result.status, publisherUrl: publisherEntry(paper),
        detail: result.detail.slice(0, 300), sourceIds: [], ...(candidates ? { openVersions: candidates } : {}) };
      const article = storedArticle ?? result.document;
      const material = article ? [article, ...(supplements ?? []).flatMap(item => item.documents)] : [];
      await store.addSources(job.workspaceId, job.id, material, session!, true, undefined, false, { attempt, supplements, turn: original.nativeTurn });
      job = await store.get(job.workspaceId, job.id);
    }
    return job;
  });
}

export function paperSnapshots(job: Job): Map<string, Source> {
  const result = new Map<string, Source>();
  for (const source of job.sources) {
    const document = source.literatureDocument;
    if (document?.part !== 'article') continue;
    const previous = result.get(document.paperSourceId);
    if (!previous || (previous.evidence?.selection === 'excerpts' && source.evidence?.selection === 'complete') ||
        (previous.evidence?.selection === source.evidence?.selection && document.provider !== '授权文件')) result.set(document.paperSourceId, source);
  }
  return result;
}

export function literaturePassages(source: Source, limit: number): SourceBlock[] {
  const all = source.evidence?.blocks ?? [];
  const prioritized = /abstract|methods?|materials|results?|findings?|limitation|discussion|conclusions?|受试|方法|结果|局限/i;
  const selected = new Set<SourceBlock>();
  let size = 0;
  function add(block: SourceBlock) {
    if (selected.has(block) || size + block.text.length + 120 > limit) return;
    size += block.text.length + 120;
    selected.add(block);
  }
  for (const group of [/abstract/i, /methods?|materials|方法/i, /results?|findings?|结果/i, /discussion|limitation|局限/i]) {
    all.filter(block => group.test(block.heading ?? '')).slice(0, 3).forEach(add);
  }
  all.filter(block => block.table).slice(0, 18).forEach(add);
  all.filter(block => prioritized.test(block.heading ?? '') || block.page).forEach(add);
  all.forEach(add);
  return all.filter(block => selected.has(block));
}
