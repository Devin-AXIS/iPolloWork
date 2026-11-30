import { sourceQuote } from './source-quote.ts';
import type { EvidenceRef } from './types.ts';

/** The registry serializer prints the unit in a column before the two arm values. */
export function registryWeightResponse(quote: string) {
  const [label, time, unit, measure, row, ...cells] = quote.split(' · ');
  const percentage = unit === 'Percentage of participants' && measure === 'NUMBER' && time === 'From baseline (week 0) to end of treatment (week 52)';
  const count = unit === 'Participants' && measure === 'COUNT_OF_PARTICIPANTS' && time === 'At Week 52';
  const threshold = percentage ? label?.match(/^Percentage of Participants Achieving (10|15|20)(?: Percent \(%\)|%) Weight Loss \(Yes\/No\)$/u)?.[1]
    : count ? label?.match(/^Participants Achieving (10|15|20)% Weight Loss or More \(Yes\/No\)$/u)?.[1] : undefined;
  if (!threshold) return;
  const denominator = cells.length === 0 ? row?.match(/^Denominator \(Participants\): Semaglutide 2\.4 mg: ([1-9]\d{0,4}) \| Placebo: ([1-9]\d{0,4})$/u) : undefined;
  const result = row === 'Yes' ? cells.join(' · ').match(/^Semaglutide 2\.4 mg · (\d{1,5}(?:\.\d+)?) \| Placebo · (\d{1,5}(?:\.\d+)?)$/u) : undefined;
  if (denominator) return { threshold, kind: 'denominator' as const, active: denominator[1]!, control: denominator[2]! };
  if (!result) return;
  const [, active, control] = result as [string, string, string];
  if (percentage ? [active, control].some(value => Number(value) > 100) : [active, control].some(value => value.includes('.'))) return;
  return { threshold, kind: percentage ? 'percentage' as const : 'count' as const, active, control };
}

export function citationQuantityTokens(ref: EvidenceRef): string[] {
  const row = ref.location?.table === 'Outcome Measures' && registryWeightResponse(ref.quote);
  const tokens = quantityTokens(ref.quote, true);
  if (!row) return tokens;
  const unit = row.kind === 'percentage' ? '%' : 'person';
  return [...tokens, `>=${row.threshold}%`, canonicalQuantity(row.active, unit), canonicalQuantity(row.control, unit)];
}

// Lancet and some other publications use a middle dot as the decimal separator.
// This changes presentation only; it must never remove a sign, unit, word or digit.
const decimal = (value: string) => value.replace(/(?<=\d)·(?=\d)/gu, '.');
// Normalize sign glyphs, including fullwidth forms used by Chinese keyboards.
const signs = (value: string) => value.replace(/[−－﹣]/gu, '-').replace(/[＋﹢]/gu, '+');
const numbers = (value: string) => signs(decimal(value));
const numericInput = (value: string) => numbers(value).replace(/(?<=\d)-(?=-\d)/gu, '–').replace(/(?<=\d)-(?=\d)/gu, '–');
// Some abstracts label HR and the CI level in the first of two parallel subgroups.
const subgroupHazards = (text: string) => text.matchAll(/\b(?:hazard ratio\s*\[HR\]|HR)\s*[:=]?\s*\d+(?:\.\d+)?,\s*(\d+)\s*%\s*CI\s*\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?\)\s+and\s+(?:those|patients|participants)\s+with(?:out)?\s+[\w\s-]{1,60}?\s*\(\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)(?=\s*[;)])/giu);
const integer = String.raw`(?:[1-9]\d{0,2}(?:(?:,\d{3})+|(?:[ \u00a0\u2007\u2009\u202f]\d{3})+)|\d+)`;
const signed = String.raw`[+\-−]?${integer}(?:[.·]\d+)?`;
const comparison = String.raw`(?:[<>≤≥]=?\s*)?`;
const amountUnit = String.raw`(?:毫克|千克|公斤|克|mg|kg|g|mL)`;
const daily = String.raw`(?:\s*\/\s*(?:days?|d|日|天)(?![A-Za-z])|\s+(?:of urinary protein(?: excretion)?\s+)?per day\b)`;
const timeUnit = String.raw`years?|yrs?|年|months?|mos?|个月|月|weeks?|周(?!期)|days?|天|hours?|hrs?|h|小时|minutes?|mins?|分钟`;
const units = String.raw`(?:${amountUnit}${daily}|mL\s*\/\s*kg(?:${daily})?|kg\s*\/\s*m\s*(?:²|\^?\s*2)|mm\s*Hg|mmol\/L|${amountUnit}|%|％|percentage\s+points?|(?:个)?百分点|cm|mm|metres?|meters?|米|patients?|participants?|people|persons?|人|例|名(?=患者|受试者|参与者)|cycles?|(?:个)?(?:治疗)?周期|${timeUnit}|m)(?![A-Za-z]|\s*\/\s*[A-Za-z日天])`;
const compactInteger = (value: string) => value.replace(/[\s,]/gu, '');
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Separate explicitly formatted calendar dates from numeric durations. */
function calendarDates(value: string) {
  const month = months.map(name => name.length > 3 ? name.slice(0, 3) + '(?:' + name.slice(3) + ')?' : name).join('|');
  const pattern = new RegExp(String.raw`(?<!\d)(?<y>(?:19|20)\d{2})(?:\s*年\s*(?<cm>\d{1,2})\s*月\s*(?<cd>\d{1,2})\s*[日号]|[-/–](?<im>\d{1,2})[-/–](?<id>\d{1,2})(?![\d/]))|(?<![\dA-Za-z])(?:(?<ed>\d{1,2})\s+(?<em>${month})\.?|(?<am>${month})\.?\s+(?<ad>\d{1,2}),?)\s+(?<ey>(?:19|20)\d{2})(?!\d)`, 'giu');
  const tokens: string[] = [];
  const masked = value.replace(pattern, (date, ...args: unknown[]) => {
    const g = args.at(-1) as Record<string, string | undefined>;
    const m = g.cm ?? g.im ?? String(months.findIndex(name => name.startsWith((g.em ?? g.am ?? '').toLowerCase())) + 1);
    tokens.push('date:' + [g.y ?? g.ey, m.padStart(2, '0'), (g.cd ?? g.id ?? g.ed ?? g.ad)!.padStart(2, '0')].join('-'));
    return ' '.repeat(date.length);
  });
  return { masked, tokens };
}

const countRatio = String.raw`(?<![\d\w/.,+\-])(${integer})\s*(?:\/\s*(${integer})(?![\d/.-])|(?:\s*[\[(]\s*\d+(?:\.\d+)?\s*%\s*[\])])?\s+of\s+(${integer})\s+(?:patients?|participants?|people|persons?)\b)`;

function normalizedUnit(raw: string): string {
  const x = raw.toLowerCase().replace(/\s+/gu, ' ').replace(/\s*\/\s*/gu, '/');
  if (/^kg\/m\s*(?:²|\^?\s*2)$/u.test(x)) return 'bmi';
  if (/^mm\s*hg$/u.test(x)) return 'mmhg';
  if (/^(?:patients?|participants?|people|persons?|人|例|名)$/u.test(x)) return 'person';
  if (/^(?:years?|yrs?|年)$/u.test(x)) return 'year';
  if (/^(?:months?|mos?|个月|月)$/u.test(x)) return 'month';
  if (/^(?:weeks?|周)$/u.test(x)) return 'week';
  if (/^(?:days?|天)$/u.test(x)) return 'day';
  if (/^(?:hours?|hrs?|h|小时)$/u.test(x)) return 'hour';
  if (/^(?:minutes?|mins?|分钟)$/u.test(x)) return 'minute';
  if (/^(?:metres?|meters?|米|m)$/u.test(x)) return 'm';
  if (/^(?:cycles?|(?:个)?(?:治疗)?周期)$/u.test(x)) return 'cycle';
  if (/^(?:percentage\s+points?|(?:个)?百分点)$/u.test(x)) return 'pp';
  const perDay = new RegExp(daily + '$', 'iu');
  return x.replace(perDay, '/day').replace('％', '%').replace('毫克', 'mg').replace('千克', 'kg').replace('公斤', 'kg').replace('克', 'g');
}

// Exact conversions only: preserve the sign and comparison, without rounding.
function canonicalQuantity(number: string, unit: string): string {
  if (unit === 'bmi') return 'BMI:' + number;
  const factors: Record<string, [number, string]> = { kg: [1000000, 'mg'], g: [1000, 'mg'], mg: [1, 'mg'], m: [1000, 'mm'], cm: [10, 'mm'], mm: [1, 'mm'] };
  const [numerator, ...denominator] = unit.split('/');
  const factor = factors[unit] ?? (numerator && factors[numerator] && denominator.length ? [factors[numerator][0], [factors[numerator][1], ...denominator].join('/')] : [1, unit]);
  const match = number.match(/^(<=|>=|<|>)?(-?)(\d+)(?:\.(\d+))?$/u);
  if (!match) return number + unit;
  const fraction = match[4] ?? '';
  let digits = (BigInt(match[3] + fraction) * BigInt(factor[0])).toString().padStart(fraction.length + 1, '0');
  if (fraction.length) digits = digits.slice(0, -fraction.length) + '.' + digits.slice(-fraction.length);
  digits = digits.replace(/\.0+$/u, '').replace(/(\.\d*?)0+$/u, '$1');
  // Even a displayed negative zero may encode direction after rounding.
  const sign = match[2] ? '-' : '';
  return (match[1] ?? '') + sign + digits + factor[1];
}

/** Mask explicitly unit-bound values; their signs, comparisons and units are
 * checked separately by quantityTokens. Keeps all unrelated bare numbers. */
export function maskExplicitQuantities(value: string): string {
  const quantity = new RegExp(String.raw`(?<![\d.])${comparison}${signed}(?:\s*(?:–|—|-|to|至)\s*${signed})?\s*(?:total\s+)?${units}`, 'giu');
  return calendarDates(signs(value)).masked.replace(quantity, ' ');
}

/** Find a quantity in a quote and return the original characters, not the normalized spelling. */
export function quantityQuote(source: string, candidate: string, allowCompact = false): string | undefined {
  const normalized = numbers(source);
  const found = sourceQuote(normalized, numbers(candidate));
  const trimmed = candidate.trim();
  let start = found ? normalized.indexOf(found) : -1;
  while (found && start >= 0) {
    const before = normalized[start - 1] ?? '';
    const after = normalized[start + found.length] ?? '';
    const suffix = normalized.slice(start + found.length);
    const omittedUnit = /\d$/u.test(trimmed) && /^\s*(?:%|％|毫克|千克|公斤|克|mmHg|mmol\/L|mg\b|kg\b|g\b)/iu.test(suffix);
    // A positive value may not be accepted from the middle of a negative or
    // larger value, and a truncated decimal may not be accepted as a match.
    if (!omittedUnit && (!/^\d/u.test(trimmed) || !/[\d.·+\-−–—]/u.test(before)) &&
        (!/\d$/u.test(trimmed) || !/[\d.·]/u.test(after))) return source.slice(start, start + found.length);
    start = normalized.indexOf(found, start + 1);
  }
  if (!allowCompact) return undefined;
  // A compact numeric range can omit words printed between its values. Return
  // the full original span, including those words, only when every numeric atom
  // appears in order in the same citation. Never invent or convert a number.
  if (/\bCI\b/iu.test(trimmed) && !/\bCI\b|confidence interval/iu.test(source)) return undefined;
  if (/\bHR\b/iu.test(trimmed) && !/\bHR\b|hazard ratio/iu.test(source)) return undefined;
  const compact = trimmed.replace(/\b(?:vs\.?|versus|to|CI|HR)\b/giu, '');
  if (!/^[\d\s.·%％(),;:\[\]+\-−–—<>≤≥=]+$/u.test(compact)) return undefined;
  const atoms = (text: string) => [...text.matchAll(/(?<![\d.·])((?:[<>≤≥]=?\s*)?(?:(?<!\d)[+\-−]\s*)?\d+(?:[.·]\d+)?)(\s*(?:%|％|毫克|千克|公斤|克|mmHg|mmol\/L|mg\b|kg\b|g\b))?/giu)]
    .map(match => ({ start: match.index!, end: match.index! + match[0].length, key: decimal(match[1]).replace(/\s+/g, '').replace('≤', '<=').replace('≥', '>=') + (match[2]?.replace(/\s+/g, '').replace('％', '%').toLowerCase() ?? '') }));
  const needed = atoms(trimmed); if (needed.length < 2) return undefined;
  const available = atoms(source); let offset = 0; const matched: typeof available = [];
  for (const atom of needed) {
    const index = available.findIndex((entry, i) => i >= offset && entry.key === atom.key);
    if (index < 0) return undefined;
    matched.push(available[index]!); offset = index + 1;
  }
  const first = matched[0]!.start; let last = matched.at(-1)!.end;
  if (source.slice(first, last).includes('(') && source[last] === ')') last++;
  return last - first <= 160 ? source.slice(first, last) : undefined;
}

/** Extract comparable values with explicit units. Matching is not a medical interpretation. */
export function quantityTokens(value: string, extended = false): string[] {
  const basic = /(?<![\d.·])([+\-−]?\s*\d+(?:[.·]\d+)?)\s*(%|％|毫克|千克|公斤|克|mmHg|mmol\/L|mg|kg|g)(?![A-Za-z])|(?<![\d/])([+\-−]?\s*\d+\/\d+)(?![\d/])/giu;
  const literature = new RegExp(String.raw`(?<![\d.·,+\-])(${comparison}[+\-−]?\s*${integer}(?:[.·]\d+)?)\s*(?:[-‐‑–]\s*)?(?:total\s+)?(${units})`, 'giu');
  const unit = normalizedUnit;
  // A hyphen between two unsigned digits is a range separator, not a minus.
  const dates = extended ? calendarDates(numericInput(value)) : undefined;
  const input = dates?.masked ?? value.replace(/[－﹣]/gu, '−').replace(/[＋﹢]/gu, '+');
  const matches = [...input.matchAll(extended ? literature : basic)];
  const spans = matches.filter(match => match[1] && match[2]).map(match => [match.index!, match.index! + match[0].length] as const);
  const normalized = matches.flatMap(match => {
    if (!match[1]) return [match[3].replace(/\s+/g, '')];
    let number = (extended ? numbers(match[1]) : decimal(match[1])).replace(/[\s,]+/g, '').replace('≤', '<=').replace('≥', '>=');
    if (extended) {
      number = number.replace(/^(<=|>=|<|>)?\+/u, '$1');
      const before = input.slice(Math.max(0, match.index! - 45), match.index!);
      const after = input.slice(match.index! + match[0].length, match.index! + match[0].length + 45);
      const suffix = after.match(/^\s*(?:(or\s+(?:less|lower|fewer|more|higher|greater))\b|(及以下|及以上|以下|以上))/iu);
      const prefix = before.match(/(?:\b(at\s+most|up\s+to|no\s+more\s+than|at\s+least|no\s+less\s+than|greater\s+than|more\s+than|less\s+than|below|above)|(?:至少|不低于|不小于|不超过|至多|最多|不大于|小于|低于|大于|高于)(?:为)?)\s*$/iu)?.[0]?.trim().toLowerCase();
      const comparator = suffix ? (/less|lower|fewer|以下/iu.test(suffix[0]) ? '<=' : '>=') : prefix ?
        (/at most|up to|no more|不超过|至多|最多|不大于/u.test(prefix) ? '<=' : /at least|no less|至少|不低于|不小于/u.test(prefix) ? '>=' : /less than|below|小于|低于/u.test(prefix) ? '<' : '>') : '';
      if (comparator) {
        const explicit = number.match(/^[<>]=?/u)?.[0];
        number = explicit ? (explicit === comparator ? number : 'conflicting:' + number) : comparator + number;
      }
    }
    let resolvedUnit = unit(match[2]);
    if (extended && /^(?:g|mg)$/u.test(resolvedUnit) && /(?:每日|24\s*小时)(?:尿蛋白|蛋白尿)[^，。；：\n]{0,18}$/u.test(input.slice(Math.max(0, match.index! - 30), match.index!))) resolvedUnit += '/day';
    // Publication-year labels are bibliography rather than follow-up duration.
    if (extended && resolvedUnit === 'year' && /^(?:19|20)\d{2}$/u.test(number)) return [];
    return [extended ? canonicalQuantity(number, resolvedUnit) : number + resolvedUnit];
  });
  if (extended) {
    normalized.push(...dates!.tokens);
    for (const match of input.matchAll(new RegExp(countRatio, 'giu'))) {
      normalized.push(compactInteger(match[1]) + '/' + compactInteger(match[2] ?? match[3]));
    }
    // When a unit follows a range it applies to both endpoints. Check each
    // endpoint, including integers, and never equate a range with a threshold.
    const unitRange = new RegExp(String.raw`(?<![\d.\-])(${signed})\s*(?:(${units})\s*)?(?:–|—|to|至)\s*(${signed})\s*(${units})`, 'giu');
    for (const match of input.matchAll(unitRange)) {
      spans.push([match.index!, match.index! + match[0].length]);
      const leftUnit = unit(match[2] || match[4]), rightUnit = unit(match[4]);
      const first = canonicalQuantity(compactInteger(match[1]).replace(/^\+/u, ''), leftUnit), last = canonicalQuantity(compactInteger(match[3]).replace(/^\+/u, ''), rightUnit);
      normalized.push(first, last);
      if (canonicalQuantity('0', leftUnit) === canonicalQuantity('0', rightUnit)) normalized.push('range:' + first + '|' + last);
    }
    const hazard = /\b(?:HR|hazard ratio)\b[^\d\n.;+\-−]{0,70}([+\-−]?\s*\d+(?:[.·]\d+)?)(?![\d.·]|\s*[%％])/giu;
    for (const match of input.matchAll(hazard)) normalized.push('HR:' + decimal(match[1]).replace(/\s+/g, ''));
    for (const match of subgroupHazards(input)) normalized.push('HR:' + match[2]);
    // Some abstracts label a sequence of subgroup hazard ratios once, then
    // list each as "estimate, lower–upper for [cardiovascular endpoint]".
    // Require that structure and an HR label in this same source excerpt; do
    // not infer a confidence level or a treatment/group interpretation.
    if (/\b(?:HR|hazard ratio)\b/iu.test(input)) {
      const repeatedHazard = /(?:\(|;)\s*([+\-]?\d+(?:\.\d+)?)\s*,\s*[+\-]?\d+(?:\.\d+)?\s*(?:–|—|to|至)\s*[+\-]?\d+(?:\.\d+)?\s+for\s+(?:the\s+)?(?:MACE|composite|heart[ -]failure|cardiovascular|mortality|hospitali[sz]ation|death|events?)\b/giu;
      for (const match of input.matchAll(repeatedHazard)) normalized.push('HR:' + match[1].replace(/^\+/u, ''));
    }
    // Dimensionless BMI thresholds still have a value and a comparison direction.
    const bmi = /\b(?:BMI|body[ -]mass index)\b([^;\n\d]{0,160}?)([+-]?\d+(?:\.\d+)?)/giu;
    for (const match of input.matchAll(bmi)) {
      const prefix = (match[1] ?? '').trim().toLowerCase();
      const suffix = input.slice(match.index! + match[0].length).match(/^\s*(?:kg\s*\/\s*m\s*(?:²|\^?\s*2)\s*)?(or\s+(?:less|lower|more|higher|greater))\b/iu)?.[1]?.toLowerCase() ?? '';
      const cmp = /(?:at least|no less than|至少|不低于|不小于|≥|>=)(?:为)?\s*$/u.test(prefix) || /or (?:more|higher|greater)/u.test(suffix) ? '>=' :
        /(?:at most|no more than|不超过|至多|不大于|≤|<=)(?:为)?\s*$/u.test(prefix) || /or (?:less|lower)/u.test(suffix) ? '<=' :
        /(?:<|小于|低于|less than|below)\s*$/u.test(prefix) ? '<' : /(?:>|大于|高于|greater than|more than|above)\s*$/u.test(prefix) ? '>' : '';
      normalized.push('BMI:' + cmp + match[2].replace(/^\+/u, ''));
    }
    const sample = new RegExp(String.raw`\bn\s*=\s*(${integer})(?!\d|[.,]\d)`, 'giu');
    for (const match of input.matchAll(sample)) normalized.push(compactInteger(match[1]) + 'person');
    // A shared duration after a parenthesized follow-up interval also applies to the estimate.
    const postponedTime = new RegExp(String.raw`(?<![\d.+\-])(${signed})\s*\(\s*(?:range|范围)\s*(${signed})\s*(?:–|—|to|至)\s*(${signed})\s*\)\s*(${timeUnit}|m)(?![A-Za-z])`, 'giu');
    for (const match of input.matchAll(postponedTime)) {
      const time = unit(match[4]);
      const [estimate, first, last] = match.slice(1, 4).map(value => canonicalQuantity(compactInteger(value).replace(/^\+/u, ''), time));
      normalized.push(estimate, first, last, 'range:' + first + '|' + last);
    }
    for (const match of input.matchAll(/\b(days?|months?|weeks?)\s+(\d{1,4})(?!\d|[.]\d)/giu)) {
      normalized.push(canonicalQuantity(match[2], unit(match[1])));
    }
    // Both the mean and its SD inherit the same explicit unit in either notation.
    const dispersion = new RegExp(String.raw`(?<![\d.+\-±])(${signed})\s*(?:\(\s*±\s*(${signed})\s*\)|±\s*(${signed}))\s*(${units})`, 'giu');
    for (const match of input.matchAll(dispersion)) {
      const dimension = unit(match[4]);
      const mean = canonicalQuantity(compactInteger(match[1]).replace(/^\+/u, ''), dimension);
      const sd = canonicalQuantity(compactInteger(match[2] ?? match[3]).replace(/^\+/u, ''), dimension);
      if (!sd.startsWith('-')) normalized.push(mean, sd, 'mean-sd:' + mean + '|' + sd);
    }
    // Abstracts may put a percentage between the count and "patients".
    const patientCount = /\b(\d+)\s*[\[(]\s*\d+(?:\.\d+)?\s*%\s*[\])]\s*patients?\b/giu;
    for (const match of input.matchAll(patientCount)) normalized.push(match[1] + 'person');
    // In "142 [26%] patients who ..., 148 [27%] who ..." the second
    // relative clause shares the explicitly stated patient subject.
    const patientPair = /\b(\d+)\s*[\[(]\s*\d+(?:\.\d+)?\s*%\s*[\])]\s*patients?\s+who\b[^.;\n]{0,120}?,\s*(\d+)\s*[\[(]\s*\d+(?:\.\d+)?\s*%\s*[\])]\s*who\b/giu;
    for (const match of input.matchAll(patientPair)) normalized.push(match[1] + 'person', match[2] + 'person');
    // Abstracts sometimes spell small sample counts out: "one patient".
    const spelled = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:patients?|participants?|people|persons?)\b/giu;
    const smallNumbers: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    for (const match of input.matchAll(spelled)) normalized.push(smallNumbers[match[1].toLowerCase()] + 'person');
    // Keep a count of studies separate from an identical number in a time or dose.
    const studyCount = /(?<!\bphase\s)\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+((?:phase\s+(?:[1-4]|IV|III|II|I)\s+)?(?:(?:randomi[sz]ed|controlled|clinical|prospective)\s+){0,5})(trials?|studies|rcts?)\b|(\d+)\s*项\s*(?:[一二三四1-4]期\s*)?(随机对照|随机)?(?:试验|研究)/giu;
    for (const match of input.matchAll(studyCount)) {
      const value = match[1] ? (smallNumbers[match[1].toLowerCase()] ?? Number(match[1])) : Number(match[4]);
      normalized.push(value + 'study');
      if (/randomi[sz]ed/iu.test(match[2] ?? '') || /^rcts?$/iu.test(match[3] ?? '') || match[5]) normalized.push(value + 'rct');
    }
    // Do not begin inside a signed value: losing the sign could accept the opposite result.
    const bareDecimal = /(?<![\d.·+\-−])((?:[<>≤≥]=?\s*)?[+\-−]?\s*\d+[.·]\d+)(?!\d|[.·]\d)/giu;
    for (const match of input.matchAll(bareDecimal)) {
      if (spans.some(([start, end]) => match.index! >= start && match.index! + match[0].length <= end)) continue;
      normalized.push('number:' + numbers(match[1]).replace(/\s+/g, '').replace('≤', '<=').replace('≥', '>=').replace(/^(<=|>=|<|>)?\+/u, '$1'));
    }
    // In an explicitly labelled follow-up range, both endpoints inherit its unit.
    const followupRange = /\d+(?:\.\d+)?\s*(years?|yrs?|months?|weeks?|days?|年|个月|月|周|天)\s*\(\s*(?:range|范围)\s*([+-]?\d+(?:\.\d+)?)\s*(?:–|—|to|至)\s*([+-]?\d+(?:\.\d+)?)\s*\)/giu;
    for (const match of input.matchAll(followupRange)) {
      const first = canonicalQuantity(match[2], unit(match[1])), last = canonicalQuantity(match[3], unit(match[1]));
      normalized.push(first, last, 'range:' + first + '|' + last);
    }
    // A parenthesized interval immediately following a percentage estimate shares its unit.
    const percentRange = /[+-]?\d+(?:\.\d+)?\s*%\s*(?:for\s+[A-Za-z -]{1,35}\s*)?\(\s*(?:(?:\d+(?:\.\d+)?\s*%\s*)?(?:CI|confidence\s+interval)\s*[,;:]?\s*)?([+-]?\d+(?:\.\d+)?)\s*(?:–|—|to|至)\s*([+-]?\d+(?:\.\d+)?)\s*\)/giu;
    for (const match of input.matchAll(percentRange)) {
      const first = canonicalQuantity(match[1], '%'), last = canonicalQuantity(match[2], '%');
      normalized.push(first, last, 'range:' + first + '|' + last);
    }
    // In "difference -10.6 mmHg; 95% CI: -13.3 to -8.0" the interval
    // immediately follows the estimate and inherits that exact unit.
    const unitConfidence = /[+-]?\d+(?:\.\d+)?\s*(mmHg|mmol\/L|mg|kg|g|percentage\s+points?|(?:个)?百分点|cm|mm|mL|years?|months?|weeks?|days?)\s*[,;]\s*\d+(?:\.\d+)?\s*%\s*(?:CI|confidence\s+interval(?:\s*\[CI\])?)\s*[:：,]?\s*([+-]?\d+(?:\.\d+)?)\s*(?:–|—|to|至)\s*([+-]?\d+(?:\.\d+)?)/giu;
    for (const match of input.matchAll(unitConfidence)) {
      const first = canonicalQuantity(match[2], unit(match[1])), last = canonicalQuantity(match[3], unit(match[1]));
      normalized.push(first, last, 'range:' + first + '|' + last);
    }
  }
  return normalized;
}

const pooledHrMethod = /\b(?:hazard ratios?(?:\s*\(HRs?\))?|HRs?)\s+with\s+(\d+(?:\.\d+)?)\s*%\s+(?:confidence intervals?(?:\s*\(CIs?\))?|CIs?)\s+(?:were|are|was)\s+(?:pooled|estimated|calculated|reported|presented)\b/iu;

/** Return only an actual source sentence explicitly applying a CI level to pooled HRs. */
export function confidenceMethodSentences(text: string): string[] {
  return text.split(/\n|(?<=[.!?])\s+(?=[A-Z(])/gu).map(part => part.trim()).filter(part => part.length <= 650 && pooledHrMethod.test(part));
}

/** A confidence level cannot be borrowed from an unrelated interval or paper. */
export function unmatchedConfidenceIntervals(claim: string, quotes: { sourceId: string; quote: string }[]): string[] {
  const parse = (value: string) => {
    const pattern = /(?:(\d+(?:\.\d+)?)\s*%\s*(?:CI|confidence\s+interval(?:\s*\[CI\])?|置信区间)|(?:CI|置信区间)\s*(?:为|of)?\s*(\d+(?:\.\d+)?)\s*%)\s*(?:为|of)?\s*[,;:：]?\s*[\[(]?\s*([+-]?\d+(?:\.\d+)?)\s*%?\s*(?:–|—|-|to|至|,\s+)\s*([+-]?\d+(?:\.\d+)?)\s*%?/giu;
    const input = numericInput(value);
    return [...input.matchAll(pattern)].map(m => {
      const prior = input.slice(Math.max(0, m.index! - 120), m.index!);
      const hazard = [...prior.matchAll(/\b(?:HR|hazard ratio)\b[^\d\n;]{0,20}([+-]?\d+(?:\.\d+)?)/giu)].at(-1)?.[1];
      return { key: [m[1] ?? m[2], m[3].replace(/^\+/u,''), m[4].replace(/^\+/u,'')].join('|'), text: m[0].trim(), hazard: hazard?.replace(/^\+/u,'') };
    });
  };
  const found = new Set(quotes.flatMap(row => parse(row.quote).map(x => x.key)));
  for (const { quote } of quotes) {
    // In a results table the CI heading can precede the estimate and interval.
    const row = /(?:\[|（|\()\s*(\d+)\s*%\s*CI\s*(?:\]|）|\))\s*[+-]?\d+(?:\.\d+)?\s*[*#]{0,3}\s*[\[(]\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*[\])]/giu;
    for (const match of numericInput(quote).matchAll(row)) found.add([match[1], match[2], match[3]].join('|'));
  }
  const groups = new Map<string, string[]>();
  for (const row of quotes) groups.set(row.sourceId, [...(groups.get(row.sourceId) ?? []), row.quote]);
  return parse(claim).filter(item => {
    if (found.has(item.key)) return false;
    if (item.hazard && quotes.some(({ quote }) => [...subgroupHazards(numericInput(quote))]
      .some(match => item.hazard === match[2] && item.key === [match[1], match[3], match[4]].join('|')))) return false;
    if (!item.hazard) return true;
    for (const pieces of groups.values()) {
      const levels = pieces.flatMap(quote => [...quote.matchAll(new RegExp(pooledHrMethod.source, 'giu'))].map(m => m[1]));
      for (const quote of pieces) {
        const pattern = /\b(?:HR|hazard ratio)\b\s*[:=]?\s*([+-]?\d+(?:\.\d+)?)\s*[\[(]\s*([+-]?\d+(?:\.\d+)?)\s*(?:–|—|to|至)\s*([+-]?\d+(?:\.\d+)?)\s*[\])]/giu;
        for (const match of numericInput(quote).matchAll(pattern)) {
          const estimate = match[1].replace(/^\+/u, '');
          if (estimate === item.hazard && levels.some(level => [level, match[2].replace(/^\+/u,''), match[3].replace(/^\+/u,'')].join('|') === item.key)) return false;
        }
      }
    }
    return true;
  }).map(item => '置信区间 ' + item.text);
}
