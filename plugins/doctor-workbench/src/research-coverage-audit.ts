import { numericProvenance } from './research-outcomes.ts';
import type { OutcomeCoverage, OutcomeCoverageField } from './research-coverage.ts';
import type { EvidenceRef } from './types.ts';

export function coverageRequirements(question: string): string[] {
  const labels = question.replace(/[。！？?]+$/u, '').split(/[，；;。]\s*/u).flatMap(item => {
    const request = item.trim();
    if (!request || /^(?:不得|禁止|不能|不要|不预设|未报告|仅有.*时)/u.test(request)) return [];
    const list = request.split('、').map(value => value.trim()).filter(Boolean);
    return list.length >= 3 && /分别|逐项|分列|各项/u.test(request) ? list : [request];
  });
  return labels.length > 6 ? [...labels.slice(0, 5), labels.slice(5).join('；')] : labels.length ? labels : [question];
}

function uniqueRefs(refs: EvidenceRef[]): EvidenceRef[] {
  return [...new Map(refs.map(ref => [ref.sourceId + '\n' + ref.quote, ref])).values()];
}

export function applyCoverageFields(row: OutcomeCoverage, fields: OutcomeCoverageField[], useFieldFindings = true): OutcomeCoverage {
  const checked = fields.filter(field => field.status === '已核对');
  const answer = (!useFieldFindings && row.answer) || checked.flatMap(field => field.finding ?? []).join(' ') || undefined;
  const refs = uniqueRefs([...(useFieldFindings ? [] : row.refs), ...fields.flatMap(field => field.refs)]);
  const status = checked.length === fields.length ? '已回答' : checked.length || answer ? '部分回答'
    : fields.every(field => field.status === '有材料待核对') ? '已有依据待整理' : '缺少原始材料';
  return { ...row, status, answer, refs, fields, boundary: row.boundary && (row.answer || useFieldFindings || !answer) && numericProvenance(row.boundary, refs) ? row.boundary
    : '按每项引文所列的人群、终点和报告时点解读。' };
}

export function checkedCoverageField(label: string, finding: string | undefined, refs: EvidenceRef[], needed?: string): OutcomeCoverageField {
  if (finding && refs.length && refs.every(ref => ref.location) && numericProvenance(finding, refs)) {
    return { label, status: '已核对', finding, refs };
  }
  return { label, status: refs.length ? '有材料待核对' : '待补原始材料', refs,
    needed: needed || '核对对应研究的正文结果表、补充材料或官方登记结果中这一项。' };
}

export function retainVerifiedOutcome(row: OutcomeCoverage, fields: OutcomeCoverageField[]): OutcomeCoverageField[] {
  if (!row.answer || fields.some(field => field.status === '已核对')) return fields;
  const verified = checkedCoverageField('当前已核对的结果', row.answer, row.refs);
  return verified.status === '已核对' ? [verified, ...fields] : fields;
}
