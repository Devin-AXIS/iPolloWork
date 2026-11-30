import type { EvidenceRef } from './types.ts';

/** Conservative terminology checks only; these cannot establish entailment. */
export function claimReviewWarnings(claim: string, refs: EvidenceRef[]): string[] {
  if (!refs.length) return ['未附直接引文，相关内容尚待核实'];
  const cited = refs.map(ref => ref.quote).join('\n');
  const checks: { claim: RegExp; quote: RegExp; label: string }[] = [
    { claim: /楔形切除|wedge resection/i, quote: /楔形|\bwedge\b/i, label: '楔形切除' },
    { claim: /肺段切除|segmentectom/i, quote: /肺段切除|segmentectom/i, label: '肺段切除' },
    { claim: /肺门|\bhilar\b/i, quote: /肺门|\bhilar\b|\bhilum\b/i, label: '肺门' },
    { claim: /纵隔|mediastin/i, quote: /纵隔|mediastin/i, label: '纵隔' },
    { claim: /北美|north america/i, quote: /北美|north america|united states|canada/i, label: '北美研究地点' },
  ];
  const warnings = checks.filter(row => row.claim.test(claim) && !row.quote.test(cited)).map(row => `所引片段未提及${row.label}`);
  if (/(?:不限制|未限制|不设限制|不要求|不限于|不限)/u.test(claim) &&
      !/(?:不限制|不限|未设限制|不要求|not restrict|no restrict|not limit|not requir|irrespective|regardless|without restriction)/iu.test(cited)) {
    warnings.push('所引片段未明确说明所述限制不存在');
  }
  return warnings;
}
