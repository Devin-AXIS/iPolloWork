import { strToU8 } from 'fflate';
import { pack, presentation, xml } from './exports.ts';
import { coverageStatus } from './research-coverage.ts';
import { verifiedPublicLink } from './research-intent.ts';
import { milestoneDateLabel } from './research-reading-labels.ts';
import type { ResearchMilestone } from './research-reading.ts';
import type { BriefDraft, Job, Source } from './types.ts';
import { locationLabel } from './source-evidence.ts';

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

function workbook(sheets: { name: string; rows: string[][] }[]): Uint8Array {
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${sheet}" xmlns:r="${office}"><sheets>${sheets.map(({ name }, i) => `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${rel}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${office}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  };
  for (const [i, { rows }] of sheets.entries()) {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet xmlns="${sheet}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultColWidth="24" defaultRowHeight="17"/><sheetData>${rows.map((row, ri) =>
      `<row r="${ri + 1}">${row.map((value, ci) => `<c r="${String.fromCharCode(65 + ci)}${ri + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''))}</t></is></c>`).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:${String.fromCharCode(64 + rows[0].length)}${rows.length}"/></worksheet>`;
  }
  return pack(files);
}

export function timelineSources(job: Job): { source: Source; year: string }[] {
  const accepted = new Set(job.researchSop?.screening?.filter(row => row.decision === '纳入').map(row => row.sourceId) ?? []);
  return job.sources.flatMap(source => {
    const year = source.research?.year ?? source.evidence?.publishedAt?.slice(0, 4) ?? source.evidence?.edition?.match(/\d{4}/)?.[0];
    return accepted.has(source.id) && year && /^\d{4}$/.test(year) && verifiedPublicLink(source.url) ? [{ source, year }] : [];
  }).sort((a, b) => a.year.localeCompare(b.year));
}

export function researchReportFormats(job: Job): string[] {
  const sop = job.researchSop;
  if (!sop) return [];
  const timeline = sop.reading?.milestones.length ?? timelineSources(job).length;
  return ['md', 'docx', ...(sop.reading?.lead.length && sop.reading.discussion?.length ? ['club.docx'] : []), 'csv', 'json', ...(sop.intent?.format ? [sop.intent.format] : []),
    ...(!/不要图|无需图|不做图/.test(sop.question) && (timeline >= 5 || /时间线|证据图谱/.test(sop.question)) && timeline ? ['html'] : [])];
}

export function renderResearchFormats(draft: BriefDraft, job: Job, version: number, rows: string[][]): Record<string, Uint8Array> {
  const sop = job.researchSop;
  if (!sop?.release || sop.release.version !== version) return {};
  const result: Record<string, Uint8Array> = {};
  const formats = sop.release.formats;
  if (formats.includes('xlsx')) {
    const coverage = sop.coverage ?? [];
    const fieldRows = coverage.flatMap(row => (row.fields ?? []).map(field => [
      row.question, field.label, field.status, field.finding ?? '', field.needed ?? '',
      field.refs.map(ref => ref.sourceId + ' · ' + locationLabel(ref) + ' · ' + ref.quote).join('\n'),
      [...new Set(field.refs.map(ref => verifiedPublicLink(job.sources.find(source => source.id === ref.sourceId)?.url)).filter(Boolean))].join('\n'),
    ]));
    result.xlsx = workbook([{ name: '证据筛选', rows }, { name: '逐问覆盖', rows: [
      ['问题', '回答状态', '答复', '适用边界', '来源'],
      ...coverage.map(row => [row.question, coverageStatus(row), row.answer ?? '', row.boundary,
        [...new Set(row.refs.map(ref => ref.sourceId))].join('、')]),
    ] }, { name: '跨研究核查', rows: [['维度', '判断', '差异说明', '处理', '来源'],
      ...(sop.comparisons ?? []).map(row => [row.aspect, row.status, row.explanation, row.handling, row.refs.map(ref => ref.sourceId).join('、')]),
    ] }, ...(fieldRows.length ? [{ name: '逐问字段', rows: [
      ['问题', '字段', '核对状态', '已取得的发现', '所需材料', '出处、定位与原文', '来源链接'], ...fieldRows,
    ] }] : [])]);
  }
  if (formats.includes('pptx')) result.pptx = presentation({ title: draft.title.slice(0, 56), summary: draft.summary, timeline: [], conflicts: [], missing: draft.missing,
    reviewNotes: draft.reviewNotes, slides: draft.sections.map(section => ({
      title: section.title, bullets: (section.claimEvidence ?? []).slice(0, 4).map(row => row.claim.slice(0, 140) + ' ' + [...new Set(row.refs.map(ref => '[' + ref.sourceId + ']'))].join(' ')),
      notes: section.content + '\n\n' + [...new Set((section.claimEvidence ?? []).flatMap(x => x.refs.map(ref => ref.sourceId)))].map(id => {
        const source = job.sources.find(row => row.id === id);
        return '[' + id + '] ' + (source?.name ?? '') + ' ' + (verifiedPublicLink(source?.url) ?? '');
      }).join('\n'), sourceIds: section.claimEvidence?.flatMap(row => row.refs.map(ref => ref.sourceId)) ?? [],
    })) }, version, false);
  if (formats.includes('html')) {
    const milestones: ResearchMilestone[] = sop.reading?.milestones ?? timelineSources(job).map(({ source, year }) => ({
      date: year, title: `[${source.id}] ${source.name}`, url: source.url, kind: '', sourceId: source.id, refs: [],
      contribution: source.acquired === 'fulltext' ? '取得正文或官方选段' : '取得摘要',
    }));
    const link = (label: string, href?: string) => {
      const url = verifiedPublicLink(href);
      return url ? `<a href="${xml(url)}">${xml(label)}</a>` : xml(label);
    };
    const nodeIds = new Set(milestones.map(row => row.sourceId));
    const entries = milestones.map(row => {
      const title = link(row.title, row.url);
      const relations = (row.relations ?? []).map(relation => {
        const target = job.sources.find(source => source.id === relation.targetId);
        const label = nodeIds.has(relation.targetId) ? `<a href="#node-${xml(relation.targetId)}">${xml(relation.targetTitle)}</a>`
          : link(relation.targetTitle, target?.url);
        const proof = relation.refs.map(ref => `<li>${link(ref.sourceId, job.sources.find(source => source.id === ref.sourceId)?.url)} · ${xml(locationLabel(ref))}<blockquote>${xml(ref.quote)}</blockquote></li>`).join('');
        return `<li><strong>${xml(relation.kind)}</strong> · ${label}<p>${xml(relation.detail)}</p><details><summary>查看关系依据</summary><ul>${proof}</ul></details></li>`;
      }).join('');
      const id = row.sourceId ? ` id="node-${xml(row.sourceId)}"` : '';
      return `<li${id}><b>${xml([milestoneDateLabel(row), row.kind].filter(Boolean).join(' · '))}</b> · ${title}<p>${xml(row.contribution)}</p>${relations ? `<ul class="relations">${relations}</ul>` : ''}</li>`;
    }).join('');
    result.html = strToU8(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>证据时间线</title><style>body{font:16px/1.6 system-ui;max-width:820px;margin:2rem auto;padding:0 1rem;color:#182438;overflow-wrap:anywhere}li{padding:.45rem}ol,ul{padding-inline-start:1.45rem}a{color:#1d54a0}blockquote{margin:.25rem 0 .65rem;padding-inline-start:.75rem;border-inline-start:2px solid #c6d2e2}.relations{background:#f3f6fa;border-radius:.4rem;margin-block:.4rem}summary{cursor:pointer;color:#1d54a0}li:target{outline:2px solid #1d54a0}</style><main><h1>证据时间线</h1><p>${xml(draft.title)}</p><ol>${entries}</ol></main></html>`);
  }
  return result;
}
