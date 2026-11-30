import { digest, cleanText } from './materials.ts';
import { sourceQuote } from './source-quote.ts';
import { bibliographicEntry } from './source-access.ts';
import type { EvidenceRef, Source, SourceBlock } from './types.ts';

/** Coordinates describe the acquired snapshot, never a guessed printed page number. */
export function textBlocks(text: string): SourceBlock[] {
  let page: number | undefined; let paragraph = 0;
  const result: SourceBlock[] = [];
  for (const part of text.split(/(【PDF 第\d+页】)/)) {
    const marker = part.match(/^【PDF 第(\d+)页】$/);
    if (marker) { page = Number(marker[1]); paragraph = 0; continue; }
    for (const value of part.split(/\n\s*\n|\n/)) {
      const body = cleanText(value); if (!body) continue;
      // Bound individual blocks without losing text late in a long page.
      for (let at = 0; at < body.length; at += 3000) result.push({ id: `b${result.length + 1}`, text: body.slice(at, at + 3000), ...(page ? { page } : {}), paragraph: ++paragraph });
    }
  }
  return result;
}

export function selectedBlocks(blocks: SourceBlock[], focus = '', cap = 36_000): SourceBlock[] {
  if (blocks.reduce((n, b) => n + b.text.length + 80, 0) <= cap) return blocks;
  const terms = [...new Set(focus.toLowerCase().match(/[a-z][a-z0-9-]{2,}|[\u3400-\u9fff]{2,}/g) ?? [])];
  const tokens = [...terms, ...terms.filter(t => /[\u3400-\u9fff]/.test(t)).flatMap(t => Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2)))];
  const score = (block: SourceBlock) => tokens.reduce((n, token) => n + (block.text.toLowerCase().includes(token) ? token.length : 0), 0);
  const chosen = new Set<number>(); let size = 0;
  const add = (index: number) => { const b = blocks[index]; if (b && !chosen.has(index) && size + b.text.length + 80 <= cap) { chosen.add(index); size += b.text.length + 80; } };
  for (let i = 0; i < Math.min(6, blocks.length); i++) add(i);
  const ranked = blocks.map((b, i) => ({ i, rank: score(b) })).sort((a, b) => b.rank - a.rank || a.i - b.i);
  for (const { i, rank } of ranked) { add(i); if (rank) { add(i - 1); add(i + 1); } }
  return [...chosen].sort((a, b) => a - b).map(i => blocks[i]!);
}

export function blockText(blocks: SourceBlock[]): string {
  return blocks.map(b => `【${b.page ? `PDF 第${b.page}页 · ` : ''}${b.heading ? `${b.heading} · ` : ''}${b.table ? `${b.table}${b.tableRow ? ` 第${b.tableRow}行` : ''} · ` : ''}段落${b.paragraph} · ${b.id}】\n${b.text}`).join('\n\n');
}

export function evidenceRef(source: Source, requested: string): EvidenceRef | undefined {
  if (bibliographicEntry(source.url)) return;
  const quote = sourceQuote(source.text, requested); if (!quote) return undefined;
  const blocks = source.evidence?.blocks ?? textBlocks(source.text);
  let block = blocks.find(b => sourceQuote(b.text, quote));
  let end: SourceBlock | undefined;
  // A structured abstract can start a quotation at a section heading and end
  // in the paragraph that follows. Span only consecutive blocks on one page.
  if (!block && quote.includes('\n')) {
    for (let length = 2; length <= 4 && !block; length++) {
      for (let first = 0; first + length <= blocks.length && !block; first++) {
        const span = blocks.slice(first, first + length);
        const start = span[0];
        if (span.every((part, index) => part.page === start.page && part.paragraph === start.paragraph + index) &&
          sourceQuote(span.map(part => part.text).join('\n'), quote)) {
          block = start;
          end = span.at(-1);
        }
      }
    }
  }
  return { sourceId: source.id, quote, ...(block ? { location: {
    blockId: block.id, ...(block.page ? { page: block.page } : {}), paragraph: block.paragraph,
    ...(end ? { endBlockId: end.id, endParagraph: end.paragraph } : {}),
    ...(block.heading ? { heading: block.heading } : {}),
    ...(block.table ? { table: block.table } : {}), ...(block.tableRow ? { tableRow: block.tableRow } : {}), ...(block.anchor ? { anchor: block.anchor } : {}),
    snapshotSha256: source.sha256,
  } } : {}) };
}

/** Expand an existing reference only to its original, bounded sentence. */
export function sentenceEvidence(source: Source, ref: EvidenceRef): EvidenceRef | undefined {
  const blocks = source.evidence?.blocks ?? textBlocks(source.text);
  const block = blocks.find(item => item.id === ref.location?.blockId) ?? blocks.find(item => item.text.includes(ref.quote));
  if (!block) return undefined;
  const at = block.text.indexOf(ref.quote);
  if (at < 0) return undefined;
  const end = at + ref.quote.length;
  const boundaries = [...block.text.matchAll(/[.!?。！？](?=\s+[A-Z\u3400-\u9fff(]|$)/gu)];
  const before = boundaries.filter(match => match.index! < at).at(-1);
  const after = boundaries.find(match => match.index! >= end - 1);
  const sentence = block.text.slice(before ? before.index! + 1 : 0, after ? after.index! + 1 : undefined).trim();
  if (sentence.length > 650 || sentence.length <= ref.quote.length || !sentence.includes(ref.quote)) return undefined;
  return evidenceRef(source, sentence);
}

export function locationLabel(ref: EvidenceRef): string {
  const at = ref.location;
  return at ? `${at.page ? `PDF 第${at.page}页 · ` : ''}${at.heading ? `${at.heading} · ` : ''}${at.table ? `${at.table}${at.tableRow ? ` 第${at.tableRow}行` : ''} · ` : ''}段落${at.paragraph}${at.endParagraph ? `–${at.endParagraph}` : ''}` : '原文片段';
}

export function snapshotHash(text: string): string { return digest(cleanText(text)); }
