import type { NativeContext, Source } from './types.ts';

/** A small source registry, not a downloaded medical corpus. Exact hosts also gate imports. */
export const officialSites = [
  { host: 'www.nhc.gov.cn', aliases: ['nhc.gov.cn'], publisher: '国家卫生健康委', region: '中国' },
  { host: 'www.chinacdc.cn', aliases: ['chinacdc.cn'], publisher: '中国疾病预防控制中心', region: '中国' },
  { host: 'www.chinanutri.cn', aliases: ['chinanutri.cn'], publisher: '中国疾控中心营养与健康所', region: '中国' },
  { host: 'www.cnsoc.org', aliases: ['cnsoc.org'], publisher: '中国营养学会', region: '中国' },
  { host: 'www.shanghai.gov.cn', aliases: [], publisher: '上海市人民政府', region: '中国' },
  { host: 'wjw.hubei.gov.cn', aliases: [], publisher: '湖北省卫生健康委', region: '中国' },
  { host: 'www.niddk.nih.gov', aliases: [], publisher: '美国 NIDDK', region: '美国' },
  { host: 'medlineplus.gov', aliases: [], publisher: '美国国家医学图书馆 MedlinePlus', region: '美国' },
  { host: 'www.who.int', aliases: ['iris.who.int'], publisher: 'WHO', region: '国际' },
  { host: 'www.nice.org.uk', aliases: [], publisher: 'NICE', region: '英国' },
  { host: 'kdigo.org', aliases: [], publisher: 'KDIGO', region: '国际' },
  { host: 'www.escardio.org', aliases: ['escardio.org'], publisher: '欧洲心脏病学会', region: '国际' },
  { host: 'www.cjn.org.cn', aliases: [], publisher: '中华肾脏病杂志', region: '中国' },
  { host: 'csc.cma.org.cn', aliases: [], publisher: '中华医学会心血管病学分会', region: '中国' },
  { host: 'rs.yiigle.com', aliases: [], publisher: '中华医学期刊平台', region: '中国' },
  { host: 'www.nmpa.gov.cn', aliases: ['nmpa.gov.cn'], publisher: '国家药品监督管理局', region: '中国' },
  { host: 'www.cde.org.cn', aliases: ['cde.org.cn'], publisher: '国家药品监督管理局药品审评中心', region: '中国' },
] as const;

export const siteFor = (url: URL) => officialSites.find(s => s.host === url.hostname || (s.aliases as readonly string[]).includes(url.hostname));
/** The publishing organisations require permission for automated reuse of guideline text. */
export const licensedGuidelineEntry = (url: URL) =>
  (siteFor(url)?.host === 'www.escardio.org' && /^\/guidelines(?:\/|$)/i.test(url.pathname)) ||
  (url.hostname === 'www.nice.org.uk' && /^\/guidance(?:\/|$)/i.test(url.pathname));
export function publicQuery(input: string): string {
  const query = input.trim();
  if (!query || /https?:\/\/|@|\b\d{11,18}\b|(?:姓名|身份证|病历号|住院号|手机号|电话|住址)\s*[:：]/i.test(query)) throw Error('请只填写简短的通用医学主题词，不包含患者信息或网址');
  if (query.length > 180) throw Error('检索主题词超过180字符，请缩短单条检索式或将日期放到独立字段');
  return query;
}

export async function searchOfficial(web: NativeContext['web'], query: string, region: 'china' | 'international', limit: number, llmProvider: string | undefined, signal: AbortSignal) {
  query = publicQuery(query);
  if (!web || typeof web.search !== 'function') throw Error('官方资料搜索暂未连接，请在服务连接中检查原生网页搜索，或导入已知官方链接');
  if (web.searchReady && !await web.searchReady(llmProvider)) throw Error('原生网页搜索尚未取得可用授权，请检查服务连接');
  const sites = officialSites.filter(s => region === 'china' ? s.region === '中国' : s.region !== '中国');
  let result: Awaited<ReturnType<NonNullable<NativeContext['web']>['search']>>;
  try { result = await web.search({ query: `${query} (${sites.map(s => `site:${s.host}`).join(' OR ')})`, maxResults: Math.min(20, limit * 3), llmProvider }, signal); }
  catch { signal.throwIfAborted(); throw Error('官方资料搜索未完成，请检查原生搜索服务或稍后重试；本次尚未取得候选资料'); }
  signal.throwIfAborted();
  const seen = new Set<string>();
  const candidates = result.sources.flatMap(s => {
    try {
      const url = new URL(s.url); const site = siteFor(url);
      if (!site || !sites.includes(site) || url.protocol !== 'https:' || url.username || url.password || url.port) return [];
      url.hash = ''; if (seen.has(url.href)) return []; seen.add(url.href);
      return [{ title: (s.title ?? site.publisher).slice(0, 300), url: url.href, publisher: site.publisher, region: site.region, snippet: (s.snippet ?? s.summary ?? '').slice(0, 900), ...(s.publishedAt ? { searchDateHint: s.publishedAt.slice(0, 80) } : {}), readingLevel: '候选结果，尚未读取原文' }];
    } catch { return []; }
  }).slice(0, limit);
  return { candidates, searchedAt: new Date().toISOString(), message: '候选摘要不是已取得的医学依据。使用medical_source_import打开具体文件后再引用；搜索日期提示不能自动当作指南版本或发布日期。未找到结果不代表没有指南。' };
}

export async function readOfficialCandidates(candidates: { url: string }[], plannedLinks: readonly string[], region: 'china' | 'international',
  read: (url: string, signal: AbortSignal) => Promise<Omit<Source, 'id'>>, signal: AbortSignal) {
  const entries = [];
  const failures = [];
  for (const { url } of candidates) {
    signal.throwIfAborted();
    if (plannedLinks.includes(url) || licensedGuidelineEntry(new URL(url))) {
      entries.push(url);
      continue;
    }
    try {
      const source = await read(url, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
      if (source.acquired !== 'fulltext' || !source.evidence?.originalSha256 || !source.evidence.region ||
        (region === 'china' ? source.evidence.region !== '中国' : ['中国', '待核对'].includes(source.evidence.region))) {
        failures.push('未取得符合地区要求的原文 ' + url);
        continue;
      }
      return { source, entries, failures };
    } catch (error) {
      signal.throwIfAborted();
      failures.push(url + ' ' + (error instanceof Error ? error.message.slice(0, 110) : '未能读取'));
    }
  }
  return { entries, failures };
}
