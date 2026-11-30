export const literatureEntryOptions = {
  quick: { label: '快速问答', description: '在对话中给出简短回答与出处', example: '肥胖合并 HFpEF 的症状改善有哪些直接证据？' },
  lookup: { label: '编号查证', description: '按 PMID、DOI 或 NCT 核对一条记录', example: '核对 PMID 37622681 的发表信息和主要终点。' },
  reading: { label: '单篇精读', description: '定位一篇文献，核对已取得的原文与局限', example: '解读 PMID 37622681 的研究设计、主要终点和适用边界。' },
  research: { label: '完整循证报告', description: '分层检索、逐篇评价并交付完整报告', example: '系统调研肥胖合并 HFpEF 中 GLP-1 受体激动剂的近五年证据，区分功能与临床事件结局。' },
  'journal-club': { label: '读书会报告', description: '突出关键结局、研究差异和讨论分工', example: '对照 STEP-HFpEF 和 STEP-HFpEF DM 的人群、结局与适用边界。' },
  proposal: { label: '科研开题稿', description: '梳理证据缺口、拟议设计、所需数据和偏倚控制', example: '梳理肥胖合并 HFpEF 试验停药后随访的证据和可研究问题。' },
} as const;

export type LiteratureEntryMode = keyof typeof literatureEntryOptions;
export type LiteratureReportLayout = 'club' | 'proposal';

export function literatureEntryPrompt(mode: LiteratureEntryMode, question = ''): string {
  return '文献任务：' + literatureEntryOptions[mode].label + '\n问题：' + question.trim();
}

export function readLiteratureEntry(text: string | undefined): { mode: LiteratureEntryMode; question: string } | undefined {
  if (typeof text !== 'string') return undefined;
  const match = /^文献任务[：:]([^\r\n]+)(?:\r?\n[\t \u00a0\u3000]*)+问题[：:]([\s\S]*)$/u.exec(text.trim());
  if (!match) return undefined;
  const mode = (Object.keys(literatureEntryOptions) as LiteratureEntryMode[]).find(key => literatureEntryOptions[key].label === match[1]?.trim());
  return mode ? { mode, question: match[2]!.trim() } : undefined;
}

export const literatureQuestion = (text: string): string => readLiteratureEntry(text)?.question ?? text;

export function literatureReportLabel(layout?: LiteratureReportLayout): string {
  return literatureEntryOptions[layout === 'club' ? 'journal-club' : layout ?? 'research'].label;
}

export function literatureReportDeliverable(layout?: LiteratureReportLayout, format?: string): string {
  return (layout ? literatureReportLabel(layout) : '中文报告') + '、分层检索记录、逐篇台账与跨研究核查表；导出 Word、Markdown、CSV 及 JSON' +
    (format ? '，另含 ' + format.toUpperCase() : '') + '。';
}
