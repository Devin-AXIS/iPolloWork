/** Match typography variants without changing words/numbers; persist the original source characters. */
export function sourceQuote(source: string, candidate: string): string | undefined {
  const canonical = (character: string) => character.normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s/gu, '');
  const needle = Array.from(candidate, canonical).join('');
  if (!needle) return undefined;
  let haystack = ''; let position = 0; const starts: number[] = []; const ends: number[] = [];
  for (const character of source) {
    const part = canonical(character);
    for (let i = 0; i < part.length; i++) { starts.push(position); ends.push(position + character.length); }
    haystack += part; position += character.length;
  }
  let at = haystack.indexOf(needle);
  const trimmed = candidate.trim();
  while (at >= 0) {
    const start = starts[at]!; const end = ends[at + needle.length - 1]!;
    const before = source.slice(0, start); const after = source.slice(end);
    const embeddedStart = /^\d/u.test(trimmed) && (/[\d.·]$/u.test(before) || /[+\-−–—]\s*$/u.test(before));
    const embeddedEnd = /\d$/u.test(trimmed) && /^[\d.·]/u.test(after);
    if (!embeddedStart && !embeddedEnd && end - start <= 2000) return source.slice(start, end);
    at = haystack.indexOf(needle, at + 1);
  }
  return undefined;
}
