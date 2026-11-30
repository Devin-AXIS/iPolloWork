// @ts-expect-error The legacy public-index module is bundled into the Host.
import { searchLiterature } from '../legacy/lib/literature.js';
import { paperSource, type IndexedPaper } from './research.ts';
import type { LiteratureSearch, Source } from './types.ts';
import type { NcbiSettings } from './ncbi-settings.ts';

type Trace = Omit<LiteratureSearch, 'sourceIds'>;
export interface LiteratureResult { rows: Omit<Source, 'id'>[]; trace: Trace; warnings: string[] }

/** Both workbench and legacy tool use exactly the same public index implementation. */
export async function literatureSearch(query: string, limit: number, signal: AbortSignal, settings: NcbiSettings): Promise<LiteratureResult> {
  const result = await searchLiterature({ query, limit }, signal, settings) as { records: IndexedPaper[]; searchTrace: Trace; warnings: string[]; searchedAt: string };
  const rows = result.records.map(record => paperSource(record, result.searchedAt));
  return { rows, trace: result.searchTrace, warnings: result.warnings };
}
