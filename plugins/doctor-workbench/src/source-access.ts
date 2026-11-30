import { trialMaterialLabels, type Source } from './types.ts';
import { verifiedPublicLink } from './research-intent.ts';

/** Bibliographic queries, API responses and collections are discovery only. */
export function bibliographicEntry(value?: string): boolean {
  if (!value) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname;
  const path = url.pathname;
  if (host === 'pubmed.ncbi.nlm.nih.gov') return !/^\/\d{1,9}\/?$/u.test(path);
  if (host === 'europepmc.org' || host === 'www.europepmc.org') {
    return !/^\/article\/[a-z]+\/[a-z\d._-]+\/?$/iu.test(path);
  }
  if (host === 'www.ebi.ac.uk') return /^\/europepmc(?:\/|$)/u.test(path);
  if (host === 'pmc.ncbi.nlm.nih.gov' || host === 'www.ncbi.nlm.nih.gov' && /^\/pmc(?:\/|$)/u.test(path)) {
    return !/^\/(?:pmc\/)?articles\/PMC\d+(?:\/|$)/iu.test(path);
  }
  return host === 'eutils.ncbi.nlm.nih.gov';
}

export function sourceReadingLevel(source?: Source): string {
  if (bibliographicEntry(source?.url)) return '检索入口，仅供定位';
  if (source?.trialMaterial) {
    const material = source.trialMaterial;
    return trialMaterialLabels[material.part] + (material.part === 'results' ? ' · 官方结果表'
      : (material.archived ? '历史版' : '') + '选段 · 原 PDF 页码');
  }
  const document = source?.literatureDocument;
  if (document) return (document.part === 'article' ? '论文正文' : '补充材料') + (source?.evidence?.selection === 'excerpts' ? '选段' : '') +
    ' · ' + document.provider + ' · ' + document.license;
  if (source?.acquired === 'label') return source.evidence?.selection === 'excerpts' ? '说明书选段 · 原 PDF 页码' : '说明书';
  if (source?.acquired === 'results') return '试验已发布结果';
  if (source?.research?.kind === 'trial') return '试验登记';
  if (source?.acquired === 'abstract') return '摘要';
  if (source?.acquired === 'fulltext') return (source.research?.kind === 'paper' ? '论文正文' : '官方原文') + (source.evidence?.selection === 'excerpts' ? '选段' : '');
  if (source?.acquired === 'metadata') return '题录';
  return '资料层级待核对';
}

export function sourceEvidenceLink(source?: Source, page?: number, anchor?: string): string | undefined {
  if (bibliographicEntry(source?.url)) return;
  const href = verifiedPublicLink(source?.url);
  if (href && page) return href.split('#')[0] + '#page=' + page;
  if (href && anchor && /^[a-z][\w.-]{0,70}$/iu.test(anchor)) return href.split('#')[0] + '#' + anchor;
  return href;
}
