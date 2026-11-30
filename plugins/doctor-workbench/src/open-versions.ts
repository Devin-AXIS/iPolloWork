import { openLicense } from './literature-jats.ts';
import { publicBytes } from './public-sources.ts';
import { verifiedPublicLink } from './research-intent.ts';
import type { NativeContext, OpenVersionCheck } from './types.ts';

type Candidate = OpenVersionCheck['locations'][number];
type Crossref = { message?: { DOI?: string; resource?: { primary?: { URL?: string } };
  link?: { URL?: string; 'content-version'?: string; 'intended-application'?: string }[];
  license?: { URL?: string; 'content-version'?: string; start?: { 'date-time'?: string } }[] } };
type Unpaywall = { doi?: string; oa_locations?: { url?: string; url_for_pdf?: string; url_for_landing_page?: string; license?: string; version?: string }[] };
const crossref = 'Crossref' as const;
const unpaywall = 'Unpaywall' as const;
const versions: Record<string, string> = { vor: '出版版', am: '录用稿', tdm: '文本挖掘版', acceptedVersion: '录用稿', publishedVersion: '出版版', submittedVersion: '投稿稿' };

function candidate(provider: Candidate['provider'], input?: string, rights?: string, version?: string): Candidate | undefined {
  const url = verifiedPublicLink(input);
  if (!url) return undefined;
  const host = new URL(url).hostname;
  if (!host.includes('.') || /^(?:\d+\.){3}\d+$|\.local$|\.internal$/i.test(host)) return undefined;
  const license = rights && (openLicense(rights) ?? (/^cc-(?:by(?:-nc)?(?:-sa|-nd)?|0)$/i.test(rights) ? rights.toUpperCase() + '（版本待核）' : undefined));
  return { provider, url, version: versions[version ?? ''] ?? '版本待核', ...(license ? { license } : {}) };
}

async function jsonAt<T>(url: string, signal: AbortSignal, fetcher: typeof fetch): Promise<T | undefined> {
  const result = await publicBytes(url, signal, fetcher, { approve: input => {
    const parsed = new URL(input);
    if (parsed.href !== url || parsed.username || parsed.password) throw Error('开放版本查询地址发生变化');
    return parsed;
  }, accept: 'application/json', timeoutMs: 7000 });
  if (result.status === 404) return undefined;
  if (result.status !== 200) throw Error('开放版本查询未完成');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)) as T;
}

export async function findOpenVersions(doi: string, signal: AbortSignal, fetcher: typeof fetch = fetch, email?: string): Promise<OpenVersionCheck> {
  if (!/^10\.\d{4,9}\/[\w./;():+-]+$/iu.test(doi)) throw Error('需要期刊论文的规范 DOI');
  const identity = doi.toLowerCase();
  const crossrefLookup = async (): Promise<Candidate[]> => {
    const data = await jsonAt<Crossref>('https://api.crossref.org/works/' + encodeURIComponent(doi), signal, fetcher);
    const row = data?.message;
    if (!row) return [];
    if (row.DOI?.toLowerCase() !== identity) throw Error('Crossref DOI 不符');
    const rights = (row.license ?? []).filter(license =>
      (!license.start?.['date-time'] || Date.parse(license.start['date-time']) <= Date.now()) && openLicense(license.URL ?? ''));
    const licensedLinks = (row.link ?? []).slice(0, 20).flatMap(link => {
      if (!link['content-version'] || link['intended-application'] === 'similarity-checking') return [];
      const right = rights.find(license => license['content-version'] === link['content-version']);
      // Crossref publisher links without an explicitly matched open licence are
      // often subscription links. The existing publisher DOI already covers them.
      const found = right && candidate(crossref, link.URL, right.URL, link['content-version']);
      return found ? [found] : [];
    });
    const primaryLicence = rights.find(license => license['content-version'] === 'vor') ??
      rights.find(license => license['content-version'] === 'unspecified');
    const primary = primaryLicence && candidate(crossref, row.resource?.primary?.URL, primaryLicence.URL, primaryLicence['content-version']);
    return primary ? [...licensedLinks, primary] : licensedLinks;
  };
  const unpaywallLookup = async (contact: string): Promise<Candidate[]> => {
    const url = new URL('https://api.unpaywall.org/v2/' + encodeURIComponent(doi));
    url.searchParams.set('email', contact);
    const row = await jsonAt<Unpaywall>(url.href, signal, fetcher);
    if (!row) return [];
    if (row.doi?.toLowerCase() !== identity) throw Error('Unpaywall DOI 不符');
    return (row.oa_locations ?? []).slice(0, 20).flatMap(location => {
      const result = candidate(unpaywall, location.url_for_pdf || location.url_for_landing_page || location.url, location.license, location.version);
      return result ? [result] : [];
    });
  };
  const usableEmail = email?.trim();
  const configured = Boolean(usableEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(usableEmail) && !/@example\.(?:com|org|net)$/i.test(usableEmail));
  const [cr, up] = await Promise.allSettled([crossrefLookup(), configured ? unpaywallLookup(usableEmail!) : Promise.resolve([])]);
  signal.throwIfAborted();
  const ok = (result: PromiseSettledResult<Candidate[]>) => result.status === 'fulfilled' ? result.value : [];
  const candidates = [...ok(cr), ...ok(up)].sort((a, b) => Number(Boolean(b.license)) - Number(Boolean(a.license)));
  const locations = candidates.filter((item, index) => candidates.findIndex(candidate => candidate.url === item.url) === index).slice(0, 5);
  return { locations, services: [
    { name: crossref, status: cr.status === 'fulfilled' ? '已查询' : '读取失败' },
    { name: unpaywall, status: !configured ? '未配置' : up.status === 'fulfilled' ? '已查询' : '读取失败' },
  ] };
}

export async function unpaywallEmail(ctx: Pick<NativeContext, 'get'>): Promise<string | undefined> {
  const credentials = ctx.get?.('credentials') as { resolve(ref: string): Promise<{ value: string } | undefined> } | undefined;
  try { return (await credentials?.resolve('UNPAYWALL_EMAIL'))?.value ?? process.env.UNPAYWALL_EMAIL; }
  catch { return undefined; }
}
