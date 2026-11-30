import { SaxesParser } from 'saxes';
import type { LiteratureReference, SourceBlock } from './types.ts';

interface Element { name: string; attributes: Record<string, string>; children: (Element | string)[] }
const name = (value: string) => value.split(':').at(-1)!;
const child = (element: Element | undefined, tag: string) => children(element, tag)[0];
const children = (element: Element | undefined, tag?: string): Element[] =>
  (element?.children ?? []).filter((node): node is Element => typeof node !== 'string' && (!tag || node.name === tag));
const rawText = (element: Element | undefined): string => (element?.children ?? [])
  .map(node => typeof node === 'string' ? node : node.name === 'break' ? ' ' : rawText(node)).join('');
const text = (element: Element | undefined) => rawText(element).replace(/\s+/gu, ' ').trim();
function descendants(element: Element, tag: string, exclude?: string): Element[] {
  return children(element).flatMap(node => node.name === tag ? [node] : node.name === exclude ? [] : descendants(node, tag, exclude));
}

function parse(xml: string): Element {
  const root: Element = { name: '', attributes: {}, children: [] };
  const stack = [root];
  const parser = new SaxesParser();
  let nodes = 0;
  parser.on('doctype', value => { if (/\[\s*<|<!ENTITY/iu.test(value)) throw Error('XML 含不支持的实体声明'); });
  parser.on('opentag', tag => {
    if (++nodes > 120_000 || stack.length > 70) throw Error('全文 XML 超出可读范围');
    const element: Element = { name: name(tag.name), attributes: tag.attributes, children: [] };
    stack.at(-1)!.children.push(element);
    stack.push(element);
  });
  const append = (value: string) => stack.at(-1)!.children.push(value);
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => stack.pop());
  parser.write(xml).close();
  return root;
}

export function openLicense(value: string): string | undefined {
  const label = value.trim().toUpperCase();
  if (['CC BY', 'CC BY-SA', 'CC0', 'PUBLIC DOMAIN'].includes(label)) return label;
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== 'creativecommons.org' || url.username || url.password || url.port) return undefined;
    const by = /^\/licenses\/(by|by-sa)\/([1-4]\.[05])\/?$/i.exec(url.pathname);
    if (by) return 'CC ' + by[1]!.toUpperCase() + ' ' + by[2];
    if (/^\/publicdomain\/zero\/1\.0\/?$/i.test(url.pathname)) return 'CC0';
  } catch { /* Unknown terms require individual authorization. */ }
}

export interface JatsDocument {
  ids: Record<string, string>; license?: string; licenseUrl?: string; retracted: boolean; availability?: string;
  blocks: SourceBlock[]; selection: 'complete' | 'excerpts';
  references?: LiteratureReference[];
  supplements: { name: string; blocks: SourceBlock[]; selection: 'complete' | 'excerpts' }[];
}

function bibliography(back?: Element): LiteratureReference[] {
  return children(back, 'ref-list').flatMap(list => descendants(list, 'ref')).flatMap(ref => {
    const title = text(descendants(ref, 'article-title')[0]);
    if (title.length < 8 || title.length > 500) return [];
    const ids = Object.fromEntries(descendants(ref, 'pub-id').map(id => [id.attributes['pub-id-type']?.toLowerCase(), text(id)]));
    const pmid = /^\d{6,9}$/u.test(ids.pmid ?? '') ? ids.pmid : undefined;
    const doi = /^10\.\d{4,9}\/[\w().;:/-]{1,150}$/iu.test(ids.doi ?? '') ? ids.doi.toLowerCase() : undefined;
    return pmid || doi ? [{ title, ...(pmid ? { pmid } : {}), ...(doi ? { doi } : {}) }] : [];
  }).slice(0, 120);
}

function makeBlocks() {
  const blocks: SourceBlock[] = [];
  let length = 0;
  let limited = false;
  function add(value: string, context: Pick<SourceBlock, 'heading' | 'table' | 'tableRow'> = {}) {
    for (let offset = 0; offset < value.length; offset += 3000) {
      const part = value.slice(offset, offset + 3000).trim();
      if (!part) continue;
      if (blocks.length >= 900 || length + part.length > 150_000) { limited = true; break; }
      length += part.length;
      blocks.push({ id: 'b' + (blocks.length + 1), paragraph: blocks.length + 1, text: part, ...context });
    }
  }
  return { add, blocks, selection: () => limited ? 'excerpts' as const : 'complete' as const };
}

export function readJats(xml: string): JatsDocument {
  const root = parse(xml);
  const articles = descendants(root, 'article');
  const article = articles.length === 1 ? articles[0] : undefined;
  const meta = child(child(article, 'front'), 'article-meta');
  const ids = Object.fromEntries(children(meta, 'article-id').map(node => [node.attributes['pub-id-type'] || '', text(node)]));
  const licenses = meta ? descendants(child(meta, 'permissions') ?? meta, 'license') : [];
  const urls = licenses.flatMap(node => [
    node.attributes['xlink:href'],
    ...descendants(node, 'ext-link').map(link => link.attributes['xlink:href']),
    ...descendants(node, 'license_ref').map(text),
  ]).filter((url): url is string => Boolean(url));
  const licenseUrl = urls.find(url => openLicense(url));
  const license = licenseUrl ? openLicense(licenseUrl) : undefined;
  const retracted = /retract/i.test(article?.attributes['article-type'] ?? '') ||
    Boolean(meta && descendants(meta, 'related-article').some(node => /^(?:retracted-article|retraction-in)$/i.test(node.attributes['related-article-type'] ?? '')));
  const availability = descendants(root, 'error')[0]?.attributes.code;
  const main = makeBlocks();
  const supplements: JatsDocument['supplements'] = [];
  let tableIndex = 0;
  const walk = (node: Element, out: typeof main, heading?: string): void => {
    if (node.name === 'sec' || node.name === 'abstract' || node.name === 'app') {
      const section = text(child(node, 'title')) || (node.name === 'abstract' ? 'Abstract' : text(child(node, 'label')));
      if (section) heading = heading ? heading + ' / ' + section : section;
    }
    if (node.name === 'table-wrap') {
      const table = text(child(node, 'label')) || 'Table ' + ++tableIndex;
      out.add(text(child(node, 'caption')), { heading, table });
      descendants(node, 'tr', 'table-wrap').forEach((row, i) => {
        const cells = children(row).filter(cell => cell.name === 'td' || cell.name === 'th').map(text);
        if (cells.some(Boolean)) out.add(cells.join(' | '), { heading, table, tableRow: i + 1 });
      });
      for (const foot of children(node, 'table-wrap-foot')) out.add(text(foot), { heading, table });
      return;
    }
    if (node.name === 'fig') {
      out.add([text(child(node, 'label')), text(child(node, 'caption'))].filter(Boolean).join('. '), { heading });
      return;
    }
    if (node.name === 'supplementary-material' || node.name === 'app') {
      const linked = [node.attributes['xlink:href'], ...children(node).filter(n => ['media', 'ext-link', 'graphic'].includes(n.name)).map(n => n.attributes['xlink:href'])]
        .filter((file): file is string => Boolean(file));
      const content = makeBlocks();
      if (node.name === 'app') {
        const hasAttachment = descendants(node, 'supplementary-material').some(item => item.attributes['xlink:href'] || children(item, 'media').length);
        for (const item of children(node)) walk(item, hasAttachment && item.name === 'p' ? out : content, heading);
      }
      else {
        for (const item of children(node).filter(item => ['sec', 'p', 'table-wrap', 'list'].includes(item.name))) walk(item, content, heading);
      }
      for (const file of [...new Set(linked)]) supplements.push({ name: file.slice(0, 180), blocks: [], selection: 'complete' });
      if (content.blocks.length) supplements.push({
        name: (text(child(node, 'label')) || text(child(node, 'title')) || '内嵌附录').slice(0, 160), blocks: content.blocks, selection: content.selection(),
      });
      return;
    }
    if (['p', 'statement', 'disp-quote'].includes(node.name)) {
      const inline = new Set(['table-wrap', 'supplementary-material', 'fig', 'list', 'disp-quote']);
      const plain = { ...node, children: node.children.filter(item => typeof item === 'string' || !inline.has(item.name)) };
      out.add(text(plain), { heading });
      for (const nested of children(node).filter(item => inline.has(item.name))) walk(nested, out, heading);
      return;
    }
    if (['ref-list', 'sub-article', 'media', 'graphic'].includes(node.name)) return;
    for (const item of children(node)) walk(item, out, heading);
  };
  const body = child(article, 'body');
  if (body) {
    const start = makeBlocks();
    start.add(text(child(child(meta, 'title-group'), 'article-title')), { heading: 'Title' });
    // Check for actual body content before adding the abstract.
    const check = makeBlocks();
    walk(body, check);
    if (check.blocks.length) {
      for (const abstract of children(meta, 'abstract')) walk(abstract, start);
      for (const block of [...start.blocks, ...check.blocks]) main.add(block.text, { heading: block.heading, table: block.table, tableRow: block.tableRow });
      const back = child(article, 'back');
      if (back) walk(back, main);
      for (const floats of children(article, 'floats-group')) walk(floats, main);
      const references = bibliography(back);
      return { ids, license, licenseUrl, retracted, blocks: main.blocks, supplements, ...(references.length ? { references } : {}),
        selection: check.selection() === 'excerpts' ? 'excerpts' : main.selection() };
    }
  }
  return { ids, license, licenseUrl, retracted, availability, blocks: [], selection: 'complete', supplements: [] };
}
