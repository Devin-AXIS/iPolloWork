import { unzipSync, strFromU8 } from 'fflate';
import { extname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import type { Source } from './types.ts';

const MAX_FILE = 8 * 1024 * 1024;
const MAX_TEXT = 180_000;
export function digest(text: string): string { return createHash('sha256').update(text).digest('hex'); }
export function cleanText(text: string): string { return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim(); }
const decodeXml = (s: string): string => s.replace(/&#x([\da-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export async function readPdfText<T>(bytes: Uint8Array, read: (pages: number, pageText: (page: number) => Promise<string>) => Promise<T>): Promise<T> {
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw Error('文件内容不是有效PDF');
  const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdf.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  try {
    const doc = await task.promise;
    return await read(doc.numPages, async page => {
      const content = await (await doc.getPage(page)).getTextContent();
      return content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('');
    });
  } finally { await task.destroy(); }
}

/** Text extraction only. Macros, embedded files and document instructions are never executed. */
export async function extractMaterial(input: { name: string; base64: string }, id: string): Promise<Source> {
  const name = basename(input.name).slice(0, 160);
  const bytes = Buffer.from(input.base64, 'base64');
  if (!bytes.length || bytes.length > MAX_FILE) throw Error('每份资料需小于8 MB');
  const ext = extname(name).toLowerCase();
  let text = ''; let pages: number | undefined;
  if (['.txt', '.md', '.csv', '.tsv', '.json'].includes(ext)) {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } else if (ext === '.docx') {
    const entries = unzipSync(bytes, { filter: file => file.name === 'word/document.xml' && file.originalSize < 4 * 1024 * 1024 });
    const body = entries['word/document.xml'];
    if (!body) throw Error('无法读取Word正文，请使用未加密的DOCX');
    const xml = strFromU8(body);
    text = decodeXml(xml.replace(/<w:tab\b[^>]*\/>/g, '\t').replace(/<w:br\b[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<\/w:tc>/g, '\t').replace(/<[^>]*>/g, ''));
  } else if (ext === '.pdf') {
    text = await readPdfText(bytes, async (count, pageText) => {
      if (count > 80) throw Error('首版每份PDF最多80页，请拆分资料');
      pages = count;
      const parts: string[] = [];
      for (let page = 1; page <= count; page++) parts.push(`【PDF 第${page}页】\n` + await pageText(page));
      return parts.join('\n\n');
    });
    if (cleanText(text.replace(/【PDF 第\d+页】/g, '')).length < 15) throw Error('PDF没有可读文字，扫描件需先在获准环境中完成OCR');
  } else throw Error('支持TXT、Markdown、CSV、TSV、JSON、DOCX和文字版PDF');
  text = cleanText(text);
  if (!text || text.length > MAX_TEXT) throw Error('资料为空或文字过多，请缩小本次资料范围');
  return { id, name, text, sha256: digest(text), ...(pages ? { pages } : {}) };
}
