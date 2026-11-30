import type { ResearchQuery } from './research.ts';
import type { LiteratureReference, Source } from './types.ts';

type Candidate = Pick<Source, 'name' | 'text' | 'research' | 'acquired'>;
const secondary = /\b(?:secondary analys(?:is|es)|pooled|subgroup|substudy|post[- ]hoc|protocol|design and baseline characteristics|long[- ]term follow-up|(?:five|5)[- ]year outcomes|extended follow-up|meta[- ]analys(?:is|es)|systematic review)\b/iu;
const randomized = /\brandomi[sz]ed (?:controlled )?(?:clinical )?trial\b|随机对照/u;

export function auxiliaryTrialReport(source: Candidate): '亚组分析' | '二次或延长随访分析' | undefined {
  const title = source.name;
  if (/\bsub[- ]?groups?\b|亚组(?:分析|人群)/iu.test(title)) return '亚组分析';
  if (/\b(?:prespecified analys(?:is|es)|secondary analys(?:is|es)|post[- ]hoc|pooled analys(?:is|es)|sub[- ]?study|long[- ]term follow-up|extended follow-up|(?:five|5)[- ]year (?:outcomes|survival|follow-up))\b|二次分析|事后分析|合并分析|延长随访|长期随访/iu.test(title) ||
    /\b(?:report the results of the planned analysis of overall survival|this (?:prespecified |pre-specified )?secondary analysis of)\b/iu.test(source.text.slice(0, 8000))) return '二次或延长随访分析';
}

export function primaryTrialCandidate(source: Candidate): boolean {
  const design = source.research?.design ?? '';
  const body = source.text.slice(0, 8000);
  const randomizedMethods = /\b(?:patients|participants|adults) (?:were )?randomly assigned\b|\bwere randomi[sz]ed (?:to|in)\b/iu.test(body);
  return source.research?.kind === 'paper' && ['abstract', 'fulltext'].includes(source.acquired ?? '') &&
    (randomized.test((source.name + ' ' + design).toLowerCase()) || randomizedMethods) && !secondary.test(source.name) &&
    !/\b(?:clinical trial protocol|review|meta[- ]analysis|editorial|comment|observational study)\b/iu.test(design) &&
    !/\breport the results of the planned analysis of overall survival\b/iu.test(body);
}

export function primaryTrialCount(sources: Source[]): number {
  const primary = sources.filter(primaryTrialCandidate);
  const identities = primary.flatMap(source => {
    const item = source.research!;
    const identity = item.nctIds?.length === 1 ? item.nctIds[0] : item.pmid || item.doi?.toLowerCase();
    return identity ? [identity] : [];
  });
  return new Set(identities).size;
}

export function expandedTrialQuery(planned: ResearchQuery | undefined): ResearchQuery | undefined {
  const groups = trialTopicGroups(planned);
  if (!groups || !planned) return;
  const concepts = groups.map(phrases => phrases.map(phrase => phrase
    .replace(/\b(?:chemo-?immunotherapy|immuno-?chemotherapy)\b/giu, 'chemotherapy immunotherapy')
    .split(/\s+/u).filter(word => !/^(?:and|or|for|of|with|plus|the)$/iu.test(word)).join(' AND ')).filter(Boolean));
  if (concepts.some(group => !group.length)) return;
  const query = (groups: string[][]) => groups.map(terms => '(' + terms.map(term => terms.length > 1 ? '(' + term + ')' : term).join(' OR ') + ')').join(' AND ') + ' AND (randomized OR randomised OR placebo)';
  let value = query(concepts);
  if (value.length > 180) value = query(concepts.map(group => group.slice(0, 1)));
  if (value.length > 180 || value === planned.value) return;
  return { ...planned, value };
}

function trialTopicGroups(query?: ResearchQuery): string[][] | undefined {
  const match = /^\(([^()]*)\) AND \(([^()]*)\) AND /u.exec(query?.value ?? '');
  const groups = match?.slice(1).map(group => [...group.matchAll(/"([\p{L}\p{N}+ /-]{1,46})"/gu)].map(phrase => phrase[1]!));
  return groups?.every(group => group.length) ? groups : undefined;
}

const titleIdentity = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const clinicalWords = (value: string) => (value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  .filter(word => !/^(?:and|or|for|with|plus|the|versus|of|in|to|a|an)$/u.test(word))
  .map(word => word.length > 4 ? word.replace(/s$/u, '') : word);

export type TrialReferenceLead = { query: ResearchQuery; from: string; reference: LiteratureReference };

export function referencedPrimaryTrials(sources: Source[], allowed: Set<string>, planned: ResearchQuery | undefined, attempted: readonly ResearchQuery[]): TrialReferenceLead[] {
  const groups = trialTopicGroups(planned);
  if (!groups) return [];
  const topic = groups.map(terms => terms.map(clinicalWords).filter(words => words.length));
  const seen = new Set(attempted.map(row => row.field + ':' + row.value.toLowerCase()));
  for (const source of sources) {
    if (source.research?.pmid) seen.add('pmid:' + source.research.pmid);
    if (source.research?.doi) seen.add('doi:' + source.research.doi.toLowerCase());
  }
  const leads = sources.flatMap(source => {
    const article = source.literatureDocument;
    if (article?.part !== 'article' || !allowed.has(article.paperSourceId) || source.acquired !== 'fulltext') return [];
    return (article.references ?? []).flatMap(reference => {
      if (secondary.test(reference.title)) return [];
      const words = new Set(clinicalWords(reference.title));
      if (!topic.every(concepts => concepts.some(concept => concept.every(token => words.has(token))))) return [];
      const query: ResearchQuery = reference.pmid ? { field: 'pmid', value: reference.pmid } : { field: 'doi', value: reference.doi! };
      const trialWording = /\b(?:randomi[sz]ed|controlled|placebo|versus|trial)\b/iu.test(reference.title);
      return [{ query, from: source.id, reference, trialWording }];
    });
  });
  return leads.sort((a, b) => Number(b.trialWording) - Number(a.trialWording)).filter(lead => {
    const keys = [lead.reference.pmid && 'pmid:' + lead.reference.pmid, lead.reference.doi && 'doi:' + lead.reference.doi.toLowerCase()]
      .filter((key): key is string => Boolean(key));
    if (!keys.length || keys.some(key => seen.has(key))) return false;
    keys.forEach(key => seen.add(key));
    return true;
  }).slice(0, 2).map(({ query, from, reference }) => ({ query, from, reference }));
}

export function matchesTrialReference(source: Candidate, reference?: LiteratureReference): boolean {
  if (!primaryTrialCandidate(source)) return false;
  if (!reference) return true;
  const bibliographicIdentity = source.research!;
  return (!reference.pmid || bibliographicIdentity.pmid === reference.pmid) &&
    (!reference.doi || !bibliographicIdentity.doi || bibliographicIdentity.doi.toLowerCase() === reference.doi.toLowerCase()) &&
    titleIdentity(source.name) === titleIdentity(reference.title);
}
