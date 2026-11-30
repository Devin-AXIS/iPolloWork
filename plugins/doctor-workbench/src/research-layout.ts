import { literatureReportLabel } from './research-entry.ts';
import { coverageStatus } from './research-coverage.ts';
import { savedGapParagraphs } from './research-gap.ts';
import { sourceEvidenceLink } from './source-access.ts';
import type { ResearchEditorial } from './research-editorial.ts';
import type { BriefDraft, EvidenceRef, Job } from './types.ts';

export type ResearchLayoutBlock = { heading?: string; text: string; refs: EvidenceRef[] };
export type ResearchLayoutSection = { title: string; blocks: ResearchLayoutBlock[] };

type EditorialSection = ResearchEditorial['sections'][number];

export function editorialSectionsWithGaps(editorial: ResearchEditorial, job: Job, version: number): EditorialSection[] {
  const additions = savedGapParagraphs(job, version);
  if (!additions.length) return editorial.sections;
  const sections = new Map(editorial.sections.map(section => [section.title, section]));
  for (const { sectionTitle, text, refs } of additions) {
    const section = sections.get(sectionTitle);
    const blocks = section?.blocks ?? [];
    sections.set(sectionTitle, { title: sectionTitle, blocks: [...blocks,
      { text, refs, paragraph: (blocks.at(-1)?.paragraph ?? 0) + 1, kind: 'evidence' }] });
  }
  return [...sections.values()];
}

export function editorialParagraphs(section: EditorialSection): EditorialSection['blocks'][] {
  const groups: EditorialSection['blocks'][] = [];
  for (const sentence of section.blocks) {
    const paragraph = groups.at(-1);
    if (paragraph?.[0]?.paragraph === sentence.paragraph) paragraph.push(sentence);
    else groups.push([sentence]);
  }
  return groups;
}

export function editorialLinks(job: Job, references: EvidenceRef[]) {
  const unique = new Map(references.map(ref => [ref.sourceId + ':' + (ref.location?.page ?? ref.location?.anchor ?? ''), ref]));
  return [...unique].map(([key, ref]) => {
    const page = ref.location?.page;
    const source = job.sources.find(item => item.id === ref.sourceId);
    return { key, label: page ? `${ref.sourceId} · PDF 第${page}页` : ref.sourceId, title: source?.name, href: sourceEvidenceLink(source, page, ref.location?.anchor) };
  });
}

const block = (text: string, refs: EvidenceRef[] = [], heading?: string): ResearchLayoutBlock => ({ text, refs, heading });
const section = (title: string, blocks: ResearchLayoutBlock[], fallback?: string): ResearchLayoutSection =>
  ({ title, blocks: blocks.length || !fallback ? blocks : [block(fallback)] });

export function researchLayoutSections(job: Job, draft: BriefDraft): { label: string; sections: ResearchLayoutSection[] } | undefined {
  const sop = job.researchSop;
  const layout = sop?.intent?.reportLayout;
  if (!sop?.release || !layout || draft.kind !== 'literature') return undefined;

  const reader = sop.reading;
  const lead = (reader?.lead.length ? reader.lead : draft.sections[0]?.claimEvidence ?? [])
    .filter(row => row.refs.length && !row.reviewWarnings?.length).slice(0, 4).map(row => block(row.claim, row.refs));
  const frame = sop.card ? [sop.card.population, sop.card.intervention, sop.card.comparison].filter(Boolean).join(' · ')
    : sop.question.replace(/\s+/gu, ' ').trim();
  const opening = [...lead, ...(frame ? [block(frame, [], '研究范围')] : [])];
  const outcomes = (sop.coverage ?? []).filter(row => row.answer && row.refs.length).slice(0, 4).map(row =>
    block([coverageStatus(row) === '部分回答' ? '部分回答。' : '', row.answer, row.boundary].filter(Boolean).join(' '), row.refs, row.question));
  const questions = reader?.questions ?? [];
  const unresolved = questions.filter(row => row.gapType === '本轮材料缺口');

  if (layout === 'club') {
    const contrasts = (sop.comparisons ?? []).filter(row => row.refs.length).slice(0, 3).map(row =>
      block(row.explanation + ' ' + row.handling, row.refs, row.aspect));
    const discussion = (reader?.discussion ?? []).map(row => block(row.action, row.refs, row.role + ' · ' + row.topic));
    const followThrough = unresolved.map(row => block(row.gap + ' ' + row.design, row.refs, row.question));
    const missing = draft.missing.slice(0, 3).map(text => block(text));
    return { label: literatureReportLabel(layout), sections: [
      section('临床问题与主要结论', opening, '本轮尚无可直接引用的主要结论。'),
      section('关键结局与适用范围', outcomes, '本轮尚无可直接用于讨论的结局估计。'),
      section('关键研究如何比较', contrasts, '跨研究差异待核对，讨论时先确认人群、对照和终点口径。'),
      section('读书会讨论与分工', discussion, '会前安排汇报、证据核对和讨论记录，按现有出处核对主要结局。'),
      section('会后核对', followThrough.length ? followThrough : missing, '会后按试验原文核对适用性并记录讨论结论。'),
    ] };
  }

  const priorities = questions.filter(row => row.gapType !== '本轮材料缺口');
  const design = priorities.map(row => block(row.design, row.refs, row.question));
  const data = priorities.map(row => block(row.data, row.refs, row.question));
  const bias = priorities.flatMap(row => row.bias ? [block(row.bias, row.refs, row.question)] : []);
  const materialChecks = unresolved.map(row => block(row.gap + ' ' + row.design, row.refs, row.question));
  const candidateOutcomes = sop.card?.outcomes.filter(Boolean).join('、');
  return { label: literatureReportLabel(layout), sections: [
    section('立题依据与已核对现状', opening, '本轮尚无可直接用于立题的已核对结论。'),
    section('证据缺口与拟研究问题', priorities.map(row => block(row.gap, row.refs, row.question)), '本轮未核对出可据以提出的研究缺口。'),
    section('拟议研究设计', design, '研究设计待在核对证据缺口后拟定。'),
    section('候选结局与所需数据', [...(candidateOutcomes ? [block(candidateOutcomes, [], '候选结局')] : []), ...data], '候选结局与数据来源需在开题讨论中确认。'),
    section('偏倚控制与实施前核对', [...bias, ...materialChecks, block('开题时复核纳排、终点、数据可得性和伦理要求，再确定样本量及分析方案。')]),
  ] };
}
