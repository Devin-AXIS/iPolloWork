// Only thresholds explicitly stated in the request qualify. Model-inferred eligibility goes in the evidence, not the title.
const measure = String.raw`(?:肿瘤(?:最大)?直径|肿瘤最大径|病灶(?:最大)?直径|结节直径|年龄|体重指数|射血分数|(?:左室|左心室)射血分数|估算肾小球滤过率|\b(?:BMI|eGFR|LVEF|HbA1c|FEV1)\b|\btumou?r diameter\b)`;
const operator = String.raw`(?:<=|>=|[＜＞][=＝]|小于等于|大于等于|小于或等于|大于或等于|不超过|不高于|不低于|不少于|低于|高于|大于|小于|[≤≥<>=＜＞＝])`;
const unit = String.raw`(?:mL\s*[/／]\s*min(?:\s*[/／]\s*1[.．]73\s*m[²2])?|kg\s*[/／]\s*m[²2]|mm|cm|[%％]|岁)`;
const quantity = String.raw`(?<op>${operator})[ \t]*(?<number>[0-9０-９]+(?:[.．][0-9０-９]+)?)(?![0-9０-９.．])(?:[ \t]*(?<unit>${unit}))?`;
const labeled = new RegExp(String.raw`(?<label>${measure})[ \t]*(?:(?:为|要求|[:：])[ \t]*)?${quantity}`, 'giu');
const bare = new RegExp(quantity, 'giu');
const resectionComparison = new RegExp(String.raw`(?:^|[：。！？\n])\s*(?:对于|针对)\s*(?<label>肿瘤(?:最大)?直径)[ \t]*${quantity}\s*的\s*周围型早期非小细胞肺癌患者\s*[,，]\s*亚肺叶切除[ \t]*(?:与|和)[ \t]*肺叶切除(?=\s*在)`, 'iu');

function normalizedQuantity(groups: Record<string, string>): string {
  const sign = groups.op!.normalize('NFKC');
  const comparison = /^(?:<=|≤|小于(?:或)?等于|不超过|不高于)$/u.test(sign) ? '≤'
    : /^(?:>=|≥|大于(?:或)?等于|不低于|不少于)$/u.test(sign) ? '≥'
    : /^(?:低于|小于)$/u.test(sign) ? '<' : /^(?:高于|大于)$/u.test(sign) ? '>' : sign;
  const number = groups.number!.normalize('NFKC');
  const units = groups.unit?.normalize('NFKC').replace(/\s+/gu, '').replace(/m2$/iu, 'm²') ?? '';
  return comparison + number + (units && !['%', '岁'].includes(units) ? ' ' : '') + units;
}

const key = (text: string) => text.toLowerCase().replace(/\s+/gu, '');

export function preserveReportPopulation(title: string, question: string): string {
  const requested = new Map<string, { label: string; quantity: string }[]>();
  for (const match of question.matchAll(labeled)) {
    const label = match.groups!.label!;
    const factor = key(label);
    const values = requested.get(factor) ?? [];
    const amount = normalizedQuantity(match.groups!);
    if (!values.some(value => key(value.quantity) === key(amount))) values.push({ label, quantity: amount });
    requested.set(factor, values);
  }
  const absent: string[] = [];
  // A question comparing distinct cutoffs for the same measure has no single title qualifier.
  for (const [factor, values] of requested) {
    if (values.length !== 1) continue;
    const condition = values[0]!;
    const complete = condition.label + condition.quantity;
    const existing = [...title.matchAll(labeled)];
    const labeledInTitle = existing.find(match => key(match.groups!.label!) === factor);
    const match = labeledInTitle ?? [...title.matchAll(bare)].find(candidate =>
      key(normalizedQuantity(candidate.groups!)) === key(condition.quantity) &&
      !existing.some(other => other.index! <= candidate.index! && candidate.index! < other.index! + other[0].length));
    if (match) {
      const before = title.slice(0, match.index);
      const after = title.slice(match.index! + match[0].length);
      const join = !before && /^[\p{Script=Han}]/u.test(after) && !/^[的与或及和]/u.test(after) ? '的' : '';
      title = before + complete + join + after;
    } else absent.push(complete);
  }
  if (!absent.length) return title;
  const qualifiers = '（' + absent.join('、') + '）';
  return title.slice(0, Math.max(0, 180 - qualifiers.length)).trimEnd() + qualifiers;
}

function resectionPopulation(question: string): string | undefined {
  const groups = resectionComparison.exec(question)?.groups;
  if (!groups?.unit || !/^(?:cm|mm)$/iu.test(groups.unit)) return;
  return groups.label + normalizedQuantity(groups) + '的周围型早期非小细胞肺癌';
}

export function literatureReportTitle(title: string, question: string): string {
  const population = resectionPopulation(question);
  return preserveReportPopulation(population ? population + '——亚肺叶切除与肺叶切除的循证比较' : title, question);
}

export function literatureOpeningHeading(question: string, fallback = '主要发现'): string {
  return resectionPopulation(question) ? '两种术式的主要发现' : fallback;
}

function sectionNumber(number: number): string {
  const digits = '零一二三四五六七八九';
  if (number < 10) return digits[number]!;
  if (number >= 100) return String(number);
  const tens = Math.floor(number / 10), units = number % 10;
  return (tens === 1 ? '' : digits[tens]!) + '十' + (units ? digits[units]! : '');
}

export function numberReportSections(markdown: string): string {
  let count = 0;
  return markdown.replace(/^## ([^\r\n]+)$/gmu, (_, title: string) =>
    '## ' + sectionNumber(++count) + '、' + title.replace(/^(?:[一二三四五六七八九十百]+\s*、|\d+(?:[、．]|\.\s))\s*/u, ''));
}
