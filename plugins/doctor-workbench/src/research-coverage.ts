import type { EvidenceRef } from './types.ts';

export type OutcomeCoverageField = {
  label: string;
  status: '已核对' | '待补原始材料' | '有材料待核对';
  finding?: string;
  needed?: string;
  refs: EvidenceRef[];
};

export type OutcomeCoverage = {
  question: string;
  answer?: string;
  boundary: string;
  refs: EvidenceRef[];
  status?: '已回答' | '部分回答' | '缺少原始材料' | '已有依据待整理' | '未形成直接依据';
  fields?: OutcomeCoverageField[];
};

export function coverageStatus(row: OutcomeCoverage): '完整回答' | Exclude<NonNullable<OutcomeCoverage['status']>, '已回答'> {
  if (row.status === '已回答' || (!row.status && row.answer)) return '完整回答';
  return row.status ?? '未形成直接依据';
}
