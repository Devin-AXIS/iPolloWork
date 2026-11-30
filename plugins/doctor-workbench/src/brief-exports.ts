import { articleOpening, comparisonEstimate, guidelineSection, timelineSection, trialComparisonLabels } from './types.ts';
import { strToU8 } from 'fflate';
import { renderResearchFormats } from './research-formats.ts';
import { coverageStatus, type OutcomeCoverage } from './research-coverage.ts';
import { verifiedPublicLink } from './research-intent.ts';
import { literatureServiceLabel, milestoneDateLabel, researchSearchSummary } from './research-reading-labels.ts';
import { researchReadingRefs } from './research-reading.ts';
import { qualityEvidenceRefs } from './research-quality.ts';
import { editorialLinks, editorialParagraphs, editorialSectionsWithGaps, researchLayoutSections } from './research-layout.ts';
import { savedGapParagraphs } from './research-gap.ts';
import type { ResearchEditorial } from './research-editorial.ts';
import type { ResearchReading } from './research-reading.ts';
import { word } from './exports.ts';
import type { BriefDraft, Job, EvidenceRef, Source } from './types.ts';
import { locationLabel } from './source-evidence.ts';
import { sourceEvidenceLink, sourceReadingLevel as readingLevel } from './source-access.ts';
import { comparisonCell, comparisonFields, comparisonInterpretation, comparisonLink, comparisonOpening } from './abstract-comparison.ts';
import { numberReportSections } from './report-presentation.ts';

const refs = (rows: EvidenceRef[]): string => [...new Set(rows.map(r => `[${r.sourceId}]`))].join(' ');
const cell = (s: string): string => s.replace(/\|/g, '／').replace(/[\r\n]+/g, ' ');
const csv = (s: string): string => '"' + (/^[=+@\-\t\r]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"';
const outcomeHeaders = ['结局', '证据状态', '研究类型', '分析人群', '随访时间', '发现与缺口', '依据'];
const outcomeRows = (d: BriefDraft) => (d.outcomes ?? []).map(o => [
  o.outcome, o.status, o.studyType, o.population, o.followUp, o.finding,
  o.refs.map(r => '[' + r.sourceId + '] ' + locationLabel(r)).join(' '),
]);
function trialGroups(job: Job) {
  const entries = job.sources.filter(source => source.research?.kind === 'trial');
  return [...new Set(entries.flatMap(source => source.research!.nctIds))].map(nct => ({
    nct,
    registryIds: entries.filter(source => source.research?.nctIds.includes(nct)).map(source => source.id),
    paperIds: job.sources.filter(source => !source.literatureDocument && source.research?.kind === 'paper' && source.research.nctIds.includes(nct)).map(source => source.id),
  }));
}

function sourceLabel(job: Job, sourceId: string, fullTitle = false): string {
  const source = job.sources.find(row => row.id === sourceId);
  const href = sourceEvidenceLink(source);
  const title = fullTitle && source ? source.name.replace(/[\[\]<>|\r\n]/g, ' ').trim() : '';
  const label = title ? sourceId + ' ' + title : sourceId;
  return href ? `[${label}](<${href.replace(/\|/g, '%7C')}>)` : `[${label}]`;
}
const linked = (job: Job, ids: string[]) => [...new Set(ids)].map(id => sourceLabel(job, id)).join(' ');
const linkCitations = (job: Job, content: string) => content.replace(/\[(S\d+)\](?!\()/g, (_, id: string) => sourceLabel(job, id));
function publicLink(label: string, value: string | undefined): string {
  const url = verifiedPublicLink(value);
  return url ? '[' + label + '](<' + url.replace(/\|/g, '%7C') + '>)' : label;
}
const table = (headers: string[], rows: string[][]) => [headers, headers.map(() => '---'), ...rows].map(row => '| ' + row.map(cell).join(' | ') + ' |').join('\n') + '\n\n';
const archiveNotice = '原文定位、逐项引文和核查记录见同一版本的依据档案。\n';

function abstractComparisonRows(draft: BriefDraft, job: Job): string[][] {
  const columns = draft.abstractComparison!.columns;
  return [['比较项目', ...columns.map(column => column.label)],
    ['作者与发表', ...columns.map(column => {
      const paper = job.sources.find(source => source.id === column.sourceId)?.research;
      return [paper?.authors?.[0] && paper.authors[0] + ' 等', paper?.journal, paper?.year].filter(Boolean).join(' · ') || '本次未取得题录';
    })], ...comparisonFields.map(([, label]) => [label, ...columns.map(column =>
      comparisonCell(draft, label, column)?.claim ?? '本次未核实')])];
}

function abstractComparisonMarkdown(draft: BriefDraft, job: Job, version: number): string {
  const columns = draft.abstractComparison!.columns;
  const sources = columns.map(column => job.sources.find(source => source.id === column.sourceId));
  const urls = columns.map((column, index) => comparisonLink(column, sources[index]));
  const cite = (index: number) => publicLink('来源 ' + (index + 1), urls[index]);
  const lead = columns.flatMap((column, index) => {
    const claim = comparisonCell(draft, comparisonOpening, column);
    return claim ? [column.label + '　' + claim.claim + ' ' + cite(index)] : [];
  });
  const [header, ...rows] = abstractComparisonRows(draft, job);
  const linkedHeader = [header![0]!, ...columns.map((column, index) => publicLink(column.label, urls[index]))];
  let out = `# ${draft.title}\n\niPolloWork 医生工作台 · 文献研读 · v${version} · 待医务人员复核\n\n`;
  if (lead.length) out += '## ' + comparisonOpening + '\n\n' + lead.join('\n\n') + '\n\n';
  out += '本稿只使用指定论文实际取得的题录与摘要。每列呈现该研究内的组间比较，跨列用于理解研究差异。\n\n';
  out += '## 研究设计与人群\n\n' + table(linkedHeader, rows.slice(0, 7));
  out += '## 研究内结果与适用范围\n\n' + table(linkedHeader, rows.slice(7));
  const interpretation = draft.sections.find(section => section.title === comparisonInterpretation)?.claimEvidence ?? [];
  if (interpretation.length) out += '## ' + comparisonInterpretation + '\n\n' + interpretation.filter(claim => !claim.reviewWarnings?.length).map(claim =>
    claim.claim + ' ' + columns.flatMap((column, index) => claim.refs.some(ref => ref.sourceId === column.sourceId) ? [cite(index)] : []).join(' ')).join('\n\n') + '\n\n';
  if (draft.missing.length) out += '## 待核对事项\n\n' + draft.missing.map(gap => '- ' + gap).join('\n') + '\n\n';
  out += '## 原始文献\n\n' + columns.map((column, index) => {
    const source = sources[index];
    const metadata = source?.research;
    const title = source?.name ?? column.label;
    const identifier = metadata?.pmid ? 'PubMed ' + metadata.pmid : column.identifier.field.toUpperCase() + ' ' + column.identifier.value;
    return `${index + 1}. ${title}\n\n` + [metadata?.authors?.[0] && metadata.authors[0] + ' 等', metadata?.journal, metadata?.year,
      publicLink(identifier, urls[index]), readingLevel(source)].filter(Boolean).join(' · ');
  }).join('\n\n') + '\n\n';
  return out + archiveNotice;
}

const referenceRows = (job: Job, sourceIds: Set<string>) => job.sources.filter(source => sourceIds.has(source.id)).map(source => [
  sourceLabel(job, source.id, true),
  [source.research?.authors?.[0] && source.research.authors[0] + ' 等', source.research?.journal || source.evidence?.publisher, source.research?.year || source.evidence?.edition,
    source.research?.pmid && 'PMID ' + source.research.pmid, source.research?.doi && 'DOI ' + source.research.doi].filter(Boolean).join(' · ') || '待核对',
  readingLevel(source),
]);
const questionLabel = (question: string) => question.match(/^([^：:\n]{2,24})[：:]/u)?.[1] ?? question;

function coverageTable(rows: OutcomeCoverage[], job: Job): string {
  return table(['问题', '回答状态与依据', '适用边界'], rows.map(row => [
    row.question,
    [coverageStatus(row) + '。', row.answer, linked(job, row.refs.map(ref => ref.sourceId))].filter(Boolean).join(' '), row.boundary,
  ]));
}

function coverageRefs(rows: OutcomeCoverage[]): EvidenceRef[] {
  return rows.flatMap(row => [...row.refs, ...(row.fields ?? []).flatMap(field => field.refs)]);
}

function trialComparisonMarkdown(comparison: NonNullable<ResearchReading['comparison']>, job: Job): string {
  const { title, note } = trialComparisonLabels(comparison);
  return '### ' + title + '\n\n' + table(
    ['结局与时点', ...comparison.columns.map(column => column.name)],
    [
      ['试验人群与干预', ...comparison.columns.map(({ population }) =>
        population ? population.claim + ' ' + linked(job, population.refs.map(ref => ref.sourceId)) : '人群待核对')],
      ...comparison.rows.map(row => [
        row.outcome + (row.measure ? ' · ' + row.measure : ''),
        ...row.cells.map(cell => {
          if (!cell) return '本次未核对到估计';
          const value = comparisonEstimate(cell);
          const ref = comparison.kind && cell.refs[0];
          return ref ? [publicLink(value, sourceEvidenceLink(job.sources.find(source => source.id === ref.sourceId), ref.location?.page, ref.location?.anchor)), cell.label]
            .filter(Boolean).join(' · ') : cell.label + ' ' + value + ' ' + linked(job, cell.refs.map(ref => ref.sourceId));
        }),
      ]),
    ],
  ) + note + '\n\n';
}

function discussionMarkdown(discussion: NonNullable<ResearchReading['discussion']>, job: Job): string {
  return '## 读书会讨论与分工\n\n' + discussion.map(row =>
    '### ' + row.role + ' · ' + row.topic + '\n\n' + row.action + ' ' + linked(job, row.refs.map(ref => ref.sourceId))).join('\n\n') + '\n\n';
}

function clubMarkdown(draft: BriefDraft, job: Job, reader: ResearchReading): string {
  const lead = reader.lead.map(row => row.claim + ' ' + linked(job, row.refs.map(ref => ref.sourceId))).join('\n\n');
  let out = '# ' + draft.title + '\n\n读书会短稿 · 待医务人员复核\n\n## 报告要点\n\n' + lead + '\n\n';
  if (reader.comparison) out += trialComparisonMarkdown(reader.comparison, job);
  else {
    const outcomes = (job.researchSop?.coverage ?? []).filter(row => row.answer && row.refs.length);
    const prioritized = outcomes.filter(row => /肾复合|效应|疗效|病理|生存|安全/u.test(questionLabel(row.question)));
    if (outcomes.length) {
      const efs = outcomes.find(row => /无事件生存|\bEFS\b/iu.test(questionLabel(row.question)));
      const os = outcomes.find(row => /总生存|总体生存|\bOS\b/iu.test(questionLabel(row.question)));
      const pcr = outcomes.find(row => /病理完全缓解|\bpCR\b/iu.test(questionLabel(row.question)));
      const leading = efs && os && pcr ? [pcr, efs, os] : prioritized;
      out += '## 关键问题与适用范围\n\n' + [...new Set([...leading, ...prioritized, ...outcomes])].slice(0, 3).map(row => {
        const answer = row.status === '部分回答' ? '部分回答 · ' + row.answer : row.answer;
        return '### ' + questionLabel(row.question) + '\n\n' + answer + ' ' + linked(job, row.refs.map(ref => ref.sourceId)) + ' 适用边界 · ' + row.boundary;
      }).join('\n\n') + '\n\n';
    }
  }
  const methods = researchSearchSummary(job, true);
  if (methods) out += '检索范围 · ' + methods + '\n\n';
  out += discussionMarkdown(reader.discussion ?? [], job);
  const question = reader.questions[0];
  if (question) {
    const repeated = reader.discussion?.some(row => row.topic === question.question);
    out += '## 会后核对\n\n' + (repeated ? '' : (question.gapType ?? '优先问题') + ' · ' + question.question + '\n\n') +
      question.design + ' ' + linked(job, question.refs.map(ref => ref.sourceId)) + '\n\n';
  }
  return out;
}

function quotations(refs: EvidenceRef[], job?: Job): string {
  return [...new Map(refs.map(ref => [ref.sourceId + '/' + ref.quote, ref])).values()]
    .map(ref => `- ${job ? sourceLabel(job, ref.sourceId) : '[' + ref.sourceId + ']'} ${locationLabel(ref)} · ${ref.quote}`).join('\n');
}

function editorialText(section: ResearchEditorial['sections'][number], job: Job): string {
  return editorialParagraphs(section).map(paragraph => paragraph.map(sentence => {
    const links = editorialLinks(job, sentence.refs).map(link => link.href ? publicLink(link.label, link.href) : '[' + link.label + ']');
    return [sentence.text, ...links].join(' ');
  }).join(' ')).join('\n\n');
}

function editorialReferences(editorial: ResearchEditorial | undefined): EvidenceRef[] {
  return editorial?.sections.flatMap(section => section.blocks.flatMap(sentence => sentence.refs)) ?? [];
}

function shortEditorialMarkdown(draft: BriefDraft, job: Job, version: number, editorial: ResearchEditorial): string {
  const label = editorial.purpose === 'club' ? '读书会报告' : '科研开题稿';
  const sections = editorialSectionsWithGaps(editorial, job, version);
  const used = new Set(sections.flatMap(section => section.blocks.flatMap(block => block.refs.map(ref => ref.sourceId))));
  let out = `# ${draft.title}\n\n${label} · 版本 ${version} · 待医务人员复核\n\n` + sections.map(section =>
    '## ' + section.title + '\n\n' + editorialText(section, job)).join('\n\n') + '\n\n';
  if (used.size) out += '## 参考文献与官方来源\n\n' + referenceRows(job, used).map(row => '- ' + row.join(' · ')).join('\n') + '\n\n';
  return out + archiveNotice;
}

const editorialNotice = (issue?: string) => issue ? '当前为待复核的证据底稿，按用途整理的正文仍需完成。\n\n' : '';

function tailoredResearchMarkdown(draft: BriefDraft, job: Job, version: number, layout: NonNullable<ReturnType<typeof researchLayoutSections>>): string {
  const sop = job.researchSop!;
  const additions = savedGapParagraphs(job, version);
  const sections = layout.sections.map(section => ({ ...section, blocks: [...section.blocks] }));
  for (const { sectionTitle, text, refs } of additions) {
    const section = sections.find(row => row.title === sectionTitle);
    if (section) section.blocks.push({ text, refs });
    else sections.push({ title: sectionTitle, blocks: [{ text, refs }] });
  }
  const evidence = sections.flatMap(section => section.blocks.flatMap(block => block.refs));
  const body = sections.map(section => '## ' + section.title + '\n\n' + section.blocks.map(block =>
    (block.heading ? '### ' + block.heading + '\n\n' : '') + block.text + (block.refs.length ? ' ' + linked(job, block.refs.map(ref => ref.sourceId)) : ''))
    .join('\n\n')).join('\n\n');
  const used = new Set([...evidence.map(ref => ref.sourceId), ...(sop.screening ?? []).filter(row => row.decision === '纳入').map(row => row.sourceId)]);
  const references = used.size ? '## 参考文献与官方来源\n\n' + table(['文献或文件', '出处与标识', '取得层级'], referenceRows(job, used)) : '';
  const scope = researchSearchSummary(job);
  return '# ' + draft.title + '\n\n' + layout.label + ' · 版本 ' + version + ' · 待医务人员复核\n\n' +
    editorialNotice(sop.editorialIssue) + body + '\n\n' +
    (scope ? '## 检索策略与证据范围\n\n' + scope + '\n\n' : '') + references + archiveNotice;
}

/** Leave automatic diagnostics in the archive and withhold specifically flagged statements. */
function publishableSection(section: BriefDraft['sections'][number]): string {
  let content = section.content;
  if (content.includes('【本节含未逐项对应原文的表述，需核实】')) {
    return (section.claimEvidence ?? []).filter(item => item.refs.length && !item.reviewWarnings?.length)
      .map(item => item.claim + ' ' + refs(item.refs)).join('\n\n');
  }
  for (const item of section.claimEvidence ?? []) if (item.reviewWarnings?.length) {
    const prefix = item.claim + '【本句部分内容缺少直接引文，待核实】';
    const at = content.indexOf(prefix);
    if (at < 0) continue;
    content = content.slice(0, at) + content.slice(at + prefix.length).replace(/^(?:[ \t]*\[S\d+\])*/u, '');
  }
  return content.trim();
}

function literatureMarkdown(draft: BriefDraft, job: Job, version: number): string {
  if (draft.abstractComparison) return abstractComparisonMarkdown(draft, job, version);
  const sop = job.researchSop?.release?.version === version ? job.researchSop : undefined;
  const editorial = sop?.editorial;
  if (editorial && editorial.purpose !== 'full') return shortEditorialMarkdown(draft, job, version, editorial);
  const layout = !editorial && sop && researchLayoutSections(job, draft);
  if (layout) return tailoredResearchMarkdown(draft, job, version, layout);
  const reader = sop?.reading;
  const writtenSections = editorial ? editorialSectionsWithGaps(editorial, job, version) : undefined;
  const gapParagraphs = savedGapParagraphs(job, version);
  const firstEditorial = writtenSections?.[0];
  const lead = firstEditorial ? editorialText(firstEditorial, job) : reader?.lead.length ?
    reader.lead.map(row => row.claim + ' ' + linked(job, row.refs.map(ref => ref.sourceId))).join('\n\n') : linkCitations(job, draft.summary);
  let out = `# ${draft.title}\n\n版本 ${version} · 待医务人员复核\n\n${editorialNotice(sop?.editorialIssue)}## ${firstEditorial?.title ?? '报告要点'}\n\n${lead}\n\n`;
  if (reader?.comparison) out += trialComparisonMarkdown(reader.comparison, job);
  else if (reader?.highlights.length) out += '### 关键结局速览\n\n' + reader.highlights.map(row =>
    `- ${row.outcome}　${row.claim} ${linked(job, row.refs.map(ref => ref.sourceId))}`).join('\n') + '\n\n';
  const coverage = sop?.coverage ?? [];
  const headline = reader?.comparison && !reader.comparison.kind ? coverage.slice(4) : coverage;
  const guideTable = sop?.guidelineComparison?.length ? '## ' + guidelineSection + '\n\n' + table(['文件与版本', '人群与目标', '推荐强度与定位'],
    sop.guidelineComparison.map(row => [publicLink(row.name, row.url) + ' · ' + [row.date, row.publisher, row.documentType].filter(Boolean).join(' · '),
      row.population + '。' + row.recommendation, [row.grade, row.location, row.status, linked(job, row.refs.map(ref => ref.sourceId))].filter(Boolean).join(' · ')])) : '';
  const timeline = reader?.milestones.length ? '## ' + timelineSection + '\n\n' + reader.milestones.map(row =>
    `### ${milestoneDateLabel(row)} · ${row.kind}\n\n${publicLink(row.title, row.url)}\n\n${row.contribution} ${linked(job, row.refs.map(ref => ref.sourceId))}` +
    (row.relations?.length ? '\n\n' + row.relations.map(relation => '- ' + relation.detail + ' ' + linked(job, relation.refs.map(ref => ref.sourceId))).join('\n') : '')
  ).join('\n\n') + '\n\n' : '';
  const sections = writtenSections ? writtenSections.slice(1).map(section => ({ title: section.title, body: editorialText(section, job) })) :
    draft.sections.flatMap((section, index) => {
      if (index === 0 && reader?.comparison && reader.lead.length) return [];
      const content = publishableSection(section);
      const ids = new Set([...content.matchAll(/\[(S\d+)\]/gu)].map(match => match[1]));
      const citations = [...section.refs, ...(section.claimEvidence ?? []).filter(item => !item.reviewWarnings?.length).flatMap(item => item.refs)]
        .map(ref => ref.sourceId).filter(sourceId => !ids.has(sourceId));
      return content ? [{ title: section.title, body: [linkCitations(job, content), linked(job, citations)].filter(Boolean).join(' ') }] : [];
    });
  if (!writtenSections) {
    for (const paragraph of gapParagraphs) {
      const body = paragraph.text + ' ' + linked(job, paragraph.refs.map(ref => ref.sourceId));
      const section = sections.find(row => row.title === paragraph.sectionTitle);
      if (section) section.body += '\n\n' + body;
      else sections.push({ title: paragraph.sectionTitle, body });
    }
  }
  for (const [index, section] of sections.entries()) {
    out += '## ' + section.title + '\n\n' + section.body + '\n\n';
    if (index === 0 && headline.length) out += '## 逐问回答与证据边界\n\n' + coverageTable(headline, job);
    if (index === 0 && !editorial) out += timeline + guideTable;
  }
  if (!sections.length && headline.length) out += '## 逐问回答与证据边界\n\n' + coverageTable(headline, job);
  if (!sections.length || editorial) out += guideTable;
  if (!editorial && reader?.questions.length) out += '## 优先研究问题\n\n' + reader.questions.map(row =>
    `### ${row.question}\n\n${row.gap} ${linked(job, row.refs.map(ref => ref.sourceId))}\n\n拟议设计　${row.design}\n\n所需数据　${row.data}` +
    (row.bias ? '\n\n偏倚控制　' + row.bias : '')).join('\n\n') + '\n\n';
  if (!editorial && reader?.discussion?.length) out += discussionMarkdown(reader.discussion, job);
  if (!reader?.comparison && draft.outcomes?.length && !coverage.length) out += '## 四项结局证据表\n\n' + table(
    ['结局', '研究与人群', '发现与依据'], outcomeRows(draft).map(([outcome, status, studyType, population, followUp, finding, citations]) =>
      [outcome + ' · ' + status, [studyType, population, followUp].join(' · '), finding + ' ' + linkCitations(job, citations)]));
  if (!sop && !draft.readingLayout && draft.sections[0]?.title !== articleOpening && draft.papers.length) out += '## 文献证据表\n\n' + table(
    ['文献与类型', '主要发现', '局限与依据'], draft.papers.map(paper =>
      [paper.title + ' · ' + paper.year + ' · ' + paper.studyType, paper.finding, paper.limitation + ' ' + linked(job, paper.refs.map(ref => ref.sourceId))]));
  const diagnostic = /第\d+段第\d+句的|格式不完整的表述|数值、单位或统计量未与引文对齐|未定位到对应原文/u;
  const missing = [...new Set(draft.missing.filter(gap => !diagnostic.test(gap)))];
  if (draft.missing.some(gap => diagnostic.test(gap))) missing.push('部分表述尚待核实，详情见依据档案。');
  if (missing.length) out += (gapParagraphs.length ? '## 原报告核对记录\n\n已补核的数据见对应正文与证据表。\n\n' : '## 待核对事项\n\n') +
    missing.map(gap => '- ' + gap).join('\n') + '\n\n';
  const scope = sop && researchSearchSummary(job);
  if (scope) out += '## 检索策略与证据范围\n\n' + scope + '\n\n';
  const included = new Set([
    ...(sop?.screening?.filter(row => row.decision === '纳入').map(row => row.sourceId) ?? []),
    ...[...coverageRefs(coverage), ...researchReadingRefs(reader), ...editorialReferences(editorial),
      ...(sop?.guidelineComparison ?? []).flatMap(row => row.refs), ...draft.papers.flatMap(paper => paper.refs),
      ...draft.sections.flatMap(section => [...section.refs, ...(section.claimEvidence ?? []).flatMap(item => item.refs)])].map(ref => ref.sourceId),
  ]);
  if (included.size && !sections.some(section => section.title === '完整参考文献')) {
    out += '## 参考文献与官方来源\n\n' + table(['文献或文件', '出处与标识', '取得层级'], referenceRows(job, included));
  }
  return out + archiveNotice;
}

export function briefMarkdown(d: BriefDraft, job: Job, version: number): string {
  if (d.kind === 'literature') return numberReportSections(literatureMarkdown(d, job, version));
  const patient = d.kind === 'patient';
  let out = `# ${d.title}\n\n版本 ${version} · 待医务人员复核\n\n${d.summary}\n\n`;
  for (const section of d.sections) out += `## ${section.title}\n\n${section.content}${patient ? '' : ' ' + refs(section.refs)}\n\n`;
  if (d.checks.length) out += `## ${d.kind === 'medication' ? '用药资料核查清单' : '循证与待核对事项'}\n\n` +
    d.checks.map(c => `### ${c.item}（${c.status}）\n\n${c.detail} ${refs(c.refs)}\n`).join('\n') + '\n';
  if (d.faqs.length) out += '## 常见问题\n\n' + d.faqs.map(f => `### ${f.question}\n\n${f.answer}\n`).join('\n') + '\n';
  if (d.missing.length) out += '## 需要补充或确认\n\n' + d.missing.map(s => '- ' + s).join('\n') + '\n\n';
  out += '## 医务人员复核事项\n\n' + d.reviewNotes.map(s => '- ' + s).join('\n') + '\n\n';
  if (d.evidenceReview) {
    out += '## 需求覆盖与数值依据（供医护审核）\n\n';
    out += d.evidenceReview.coverage.map(c => `- ${c.status === 'gap' ? '待补充' : '已对应正文'}：${c.requirement}；${c.note}`).join('\n') + '\n\n';
    for (const q of d.evidenceReview.quantities) out += `### ${q.claim}\n\n原文数值：${q.valueText}\n\n适用条件：${q.conditions}\n\n例外或待核对：${q.exceptions}\n\n` + q.refs.map(r => `- [${r.sourceId}] ${locationLabel(r)}：${r.quote}`).join('\n') + '\n\n';
    out += d.evidenceReview.warnings.map(w => '- ' + w).join('\n') + '\n\n';
  }
  out += `## ${patient ? '参考资料（供医护审核）' : '实际取得的来源'}\n\n` + job.sources.map(source =>
    `${patient ? '- ' : `- [${source.id}] `}${source.name}；资料类型：${readingLevel(source)}${source.url ? `；${source.url}` : ''}${source.retrievedAt ? `；取得时间：${source.retrievedAt}` : ''}`).join('\n') + '\n\n';
  if (!patient) {
    if (job.literatureSearches?.length) {
      out += '## 其他任务的文献检索记录\n\n';
      for (const search of job.literatureSearches) {
        out += `- ${search.searchedAt}；原始检索：${search.query}；返回来源：${search.sourceIds.join('、') || '无'}\n`;
        for (const service of search.services) out += `  - ${literatureServiceLabel(service)}；检索式：${service.query}${service.translated ? `；转换：${service.translated}` : ''}\n`;
      }
      out += '\n';
    }
    out += '## 原文核对片段\n\n' + quotations([...d.sections.flatMap(section => section.refs), ...d.checks.flatMap(check => check.refs)]) + '\n';
  }
  return out;
}
export function renderBriefArtifacts(d: BriefDraft, job: Job, version: number): Record<string, Uint8Array> {
  const md = briefMarkdown(d, job, version);
  const article = d.kind === 'literature' && !d.readingLayout && d.sections[0]?.title === articleOpening;
  const synthesis = d.kind === 'literature' ? d.sections.find(section => section.title === '一页中文综合' || section.title === articleOpening) : undefined;
  const currentSop = job.researchSop?.release?.version === version;
  const sop = currentSop ? job.researchSop : undefined;
  const gapParagraphs = savedGapParagraphs(job, version);
  const editorial = sop?.editorial;
  const short = d.abstractComparison || editorial && editorial.purpose !== 'full';
  const reading = d.kind === 'literature';
  const result: Record<string, Uint8Array> = { md: strToU8(md), docx: word(md, false, undefined, reading, short ? 'short' : reading) };
  const guidelineComparison = d.sections.find(section => section.title === guidelineSection);
  const evidenceTimeline = d.sections.find(section => section.title === timelineSection);
  if (sop?.release?.formats.includes('club.docx') && sop.reading) result['club.docx'] = word(editorial?.purpose === 'club' ? md : numberReportSections(clubMarkdown(d, job, sop.reading)), false, undefined, true, 'short');
  const citations = [...coverageRefs(sop?.coverage ?? []), ...(sop?.guidelineComparison?.flatMap(row => row.refs) ?? []), ...researchReadingRefs(sop?.reading), ...d.sections.flatMap(s => [...s.refs, ...(s.claimEvidence?.flatMap(item => item.refs) ?? [])]), ...d.papers.flatMap(s => s.refs), ...d.checks.flatMap(s => s.refs), ...d.faqs.flatMap(s => s.refs), ...(d.evidenceReview?.quantities.flatMap(q => q.refs) ?? []), ...(d.outcomes?.flatMap(o => o.refs) ?? [])];
  citations.push(...(sop?.quality?.flatMap(qualityEvidenceRefs) ?? []), ...editorialReferences(editorial));
  const used = new Set(citations.map(r => r.sourceId));
  const researchSop = sop?.coverage ? { ...sop, coverage: sop.coverage.map(row => ({ ...row, displayStatus: coverageStatus(row) })) } : sop;
  result.json = strToU8(JSON.stringify({ schemaVersion: 1, artifactVersion: version, medicalFactsValidated: false, researchSop, writing: d.writing, review: d.evidenceReview,
    ...(reading ? { title: d.title, missing: d.missing, reviewNotes: d.reviewNotes, studyExtraction: d.papers, abstractComparison: d.abstractComparison } : {}),
    fullTextAttempts: d.kind === 'literature' ? job.fullTextAttempts : undefined,
    trialMaterialAttempts: d.kind === 'literature' ? job.trialMaterialAttempts : undefined,
    claimEvidence: d.kind === 'literature' ? [...d.sections.flatMap(section => (section.claimEvidence ?? []).map(item => ({ section: section.title, ...item }))),
      ...gapParagraphs.map(row => ({ section: row.sectionTitle, claim: row.text, refs: row.refs }))] : undefined,
    ...(synthesis ? { synthesis } : {}), ...(article ? { article: d.sections.slice(0, -2) } : {}), ...(guidelineComparison ? { guidelineComparison, evidenceTimeline } : {}), outcomes: d.outcomes, researchAttempts: d.kind === 'literature' ? job.researchAttempts : undefined, literatureSearches: job.literatureSearches ?? [], trialGroups: d.kind === 'literature' && job.researchAttempts ? trialGroups(job) : undefined, citations, sources: job.sources.filter(s => used.has(s.id) || Boolean(sop) || (d.kind === 'literature' && (s.research || s.trialMaterial))) }, null, 2));
  const rows = sop ? [['来源', '题名', '资料层级', '决定', '理由', '研究设计', '质量初评', '局限', '链接', '原论文编号', '取得说明',
    ...(sop.qualitySummary ? ['初评状态', '引用用途', '设计与用途定位', '边界与精度定位'] : [])], ...(sop.screening ?? []).map(row => {
    const source = job.sources.find(source => source.id === row.sourceId);
    const quality = sop.quality?.find(item => item.sourceId === row.sourceId);
    const original = source?.literatureDocument?.paperSourceId ?? row.sourceId;
    return [row.sourceId, source?.name ?? '', readingLevel(source), row.decision, row.reason, quality?.design ?? '', quality?.certainty ?? '', quality?.limitation ?? '', source?.url ?? '',
      original, job.fullTextAttempts?.find(attempt => attempt.paperSourceId === original)?.detail ?? '',
      ...(sop.qualitySummary ? [quality?.status ?? '', quality?.role ?? '', quality?.methodRefs?.map(locationLabel).join(' · ') ?? '',
        quality?.limitationRefs?.map(locationLabel).join(' · ') ?? ''] : [])];
  })] : d.abstractComparison ? abstractComparisonRows(d, job) : d.outcomes?.length ? [outcomeHeaders, ...outcomeRows(d)] : d.kind === 'literature' ? [['文献', '年份', '研究类型', '主要发现', '局限', '来源'], ...d.papers.map(p => [p.title, p.year, p.studyType, p.finding, p.limitation, refs(p.refs)])]
    : ['clinical', 'medication'].includes(d.kind) ? [['核查项目', '核查内容', '状态', '来源'], ...d.checks.map(c => [c.item, c.detail, c.status, refs(c.refs)])] : [];
  if (sop && gapParagraphs.length) {
    const included = new Set(rows.map(row => row[0]));
    for (const source of job.sources) {
      if (included.has(source.id)) continue;
      const matching = gapParagraphs.filter(row => row.refs.some(ref => ref.sourceId === source.id));
      if (!matching.length) continue;
      const row = [source.id, source.name, readingLevel(source), '定向补证', matching.map(item => item.text).join(' '),
        source.research?.design ?? '', '', '', source.url ?? '', source.literatureDocument?.paperSourceId ?? source.id, '已定位对应结局'];
      rows.push([...row, ...Array.from({ length: rows[0]!.length - row.length }, () => '')]);
    }
  }
  if (rows.length) result.csv = strToU8('\uFEFF' + rows.map(r => r.map(csv).join(',')).join('\r\n'));
  return { ...result, ...renderResearchFormats(d, job, version, rows) };
}
