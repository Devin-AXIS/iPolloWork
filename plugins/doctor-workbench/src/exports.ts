import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import { verifiedPublicLink } from './research-intent.ts';
import type { CaseDraft, Job } from './types.ts';

export const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
export const pack = (files: Record<string, string>, archiveDate?: Date): Uint8Array => zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(value)])), { level: 6, mtime: archiveDate });
const refs = (ids: string[]): string => [...new Set(ids)].map(id => `[${id}]`).join(' ');

export function markdown(draft: CaseDraft, job: Job, version: number): string {
  return `# ${draft.title}\n\n版本 ${version} · 待医务人员审核\n\n${draft.summary}\n\n`
    + `## 资料范围\n\n${job.sources.map(s => `- [${s.id}] ${s.name}；SHA-256 ${s.sha256}${s.pages ? `；${s.pages}页文字版PDF` : ''}`).join('\n')}\n\n`
    + `## 病程时间线\n\n${draft.timeline.map(t => `- ${t.date}：${t.event} ${refs(t.refs.map(r => r.sourceId))}\n${t.refs.map(r => `  - [${r.sourceId}] 原文：${r.quote}`).join('\n')}`).join('\n')}\n\n`
    + `## 资料冲突\n\n${draft.conflicts.length ? draft.conflicts.map(c => `- ${c.description}\n${c.refs.map(r => `  - [${r.sourceId}] 原文：${r.quote}`).join('\n')}`).join('\n') : '未在本次整理中列出冲突，仍需医生核查'}\n\n`
    + `## 缺失与待核对\n\n${draft.missing.map(s => `- ${s}`).join('\n')}\n\n`
    + draft.slides.map((s, i) => `## 第${i + 1}页 ${s.title}\n\n${s.bullets.map(b => `- ${b}`).join('\n')}\n\n讲稿：${s.notes}\n\n来源：${refs(s.sourceIds) || '教学组织或讨论问题'}\n\n`).join('')
    + `## 医生复核事项\n\n${draft.reviewNotes.map(s => `- ${s}`).join('\n')}\n\n系统只校验结构、来源编号和引文是否存在，不证明医学内容正确。\n`;
}

function caseHandout(draft: CaseDraft, job: Job, version: number): string {
  const tableText = (text: string) => text.replaceAll('|', '｜').replace(/\s+/g, ' ');
  const list = (items: string[]) => items.map(item => `• ${item}`).join('\n');
  const discussions = draft.discussion ?? draft.slides.find(slide => /讨论|思考|提问/.test(slide.title))?.bullets ?? [];
  const timeline = draft.timeline.map(entry => `| ${tableText(entry.date)} | ${tableText(entry.event)} ${refs(entry.refs.map(ref => ref.sourceId))} |`).join('\n');
  const quotes = new Map([...draft.timeline, ...draft.conflicts].flatMap(row => row.refs).map(ref => [`${ref.sourceId}: ${ref.quote}`, ref]));
  return [
    `# ${draft.title}`,
    `> 教学查房讲义  ·  v${version}  ·  待医务人员复核`,
    ...(job.materialScope === 'synthetic' ? ['> 虚构或合成病例 · 仅作教学演示'] : []),
    `## 病例摘要\n${draft.summary}`,
    `## 病程时间线\n| 日期或时间 | 记录与来源 |\n| --- | --- |\n${timeline}`,
    ...(draft.conflicts.length ? [`## 资料冲突\n${list(draft.conflicts.map(row => `${row.description} ${refs(row.refs.map(ref => ref.sourceId))}`))}`] : []),
    ...(discussions.length ? [`## 病例讨论\n${discussions.map((question, i) => `${i + 1}. ${question}`).join('\n')}`] : []),
    ...(draft.missing.length ? [`## 缺失与待核对\n${list(draft.missing)}`] : []),
    ...(draft.reviewNotes.length ? [`## 复核事项\n${list(draft.reviewNotes)}`] : []),
    `## 附录 · 来源与引文\n${job.sources.map(source => `[${source.id}] ${source.name}`).join('\n')}\n${[...quotes.values()].map(ref => `[${ref.sourceId}] ${ref.location?.page ? `第 ${ref.location.page} 页 · ` : ''}${ref.quote.replace(/\s+/g, ' ')}`).join('\n')}`,
  ].join('\n\n');
}

const reportTableWidths: Record<string, number[]> = {
  问题: [1900, 4660, 3078],
  结局: [1570, 2910, 5158],
  文献与类型: [3350, 3450, 2838],
  文献或文件: [5200, 2650, 1788],
  核查维度: [1720, 1670, 6248],
  比较项目: [1940, 3849, 3849],
  结局与时点: [1436, 2734, 2734, 2734],
};

export function word(text: string, handout = false, pageBreakBefore?: string, links = false, report: boolean | 'short' = false, archiveDate?: Date): Uint8Array {
  const relationships = new Map<string, string>();
  const run = (value: string, table: boolean, hyperlink = false) => `<w:r>${hyperlink ? '<w:rPr><w:color w:val="245B9E"/><w:u w:val="single"/></w:rPr>' :
    table ? '<w:rPr><w:sz w:val="20"/></w:rPr>' : ''}<w:t xml:space="preserve">${xml(value)}</w:t></w:r>`;
  const runs = (value: string, table: boolean) => {
    if (!links) return run(value, table);
    let out = '', end = 0;
    for (const match of value.matchAll(/\[([^\[\]\r\n]+)\]\(<(https:\/\/[^<>\s]+)>\)/g)) {
      const url = verifiedPublicLink(match[2]);
      if (!url) continue;
      if (!relationships.has(url)) relationships.set(url, 'rId' + (relationships.size + 2));
      out += run(value.slice(end, match.index), table);
      out += `<w:hyperlink r:id="${relationships.get(url)}">${run(match[1], table, true)}</w:hyperlink>`;
      end = match.index! + match[0].length;
    }
    return out + run(value.slice(end), table);
  };
  const paragraph = (line: string, table = false, comparison = false, startsNewPage = false): string => {
    const level = comparison ? 'TrialComparisonCell' : line.startsWith('# ') ? 'Title'
      : report && line.startsWith('#### ') ? 'Heading3'
      : report && line.startsWith('### ') ? 'Heading2'
      : /^#{2,3} /.test(line) ? 'Heading1'
      : handout && line.startsWith('> ') ? 'Subtitle' : 'Normal';
    const value = line.replace(handout ? /^(?:#{1,3}|>) / : report ? /^#{1,4} / : /^#{1,3} /, '');
    return `<w:p><w:pPr><w:pStyle w:val="${level}"/>${startsNewPage ? '<w:pageBreakBefore/>' : ''}</w:pPr>${runs(value, table)}</w:p>`;
  };
  const lines = text.split('\n').filter(line => line.trim()); const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.startsWith('| ') && /^\|(?:\s*:?-+:?\s*\|)+$/.test(lines[i + 1] ?? '')) {
      const rows = [lines[i]!]; i += 2;
      while (i < lines.length && lines[i]!.startsWith('| ')) rows.push(lines[i++]!);
      i--;
      const cells = rows.map(row => row.split('|').slice(1, -1).map(value => value.trim()));
      const first = cells[0]!;
      const comparison = report && first.length === 4 && first[0] === '结局与时点';
      const reportWidths = report && Object.hasOwn(reportTableWidths, first[0]!) ? reportTableWidths[first[0]!] : undefined;
      const widths = handout && first.length === 2 ? [2180, 7458]
        : reportWidths?.length === first.length ? reportWidths
        : first.map(() => Math.floor(9638 / first.length));
      const borderColor = report ? 'D9D9D9' : 'D5E2EB';
      const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(edge => `<w:${edge} w:val="single" w:sz="4" w:color="${borderColor}"/>`).join('');
      const spacing = ['top', 'left', 'bottom', 'right'].map(edge => {
        const margin = comparison && (edge === 'top' || edge === 'bottom') ? 65 : report ? 110 : 100;
        return `<w:${edge} w:w="${margin}" w:type="dxa"/>`;
      }).join('');
      const contents = cells.map((row, index) => {
        const header = index === 0;
        const headStyle = header ? `<w:shd w:fill="${handout ? 'DCEDEB' : 'EAF3FA'}"/>` : '';
        const repeatHeader = header ? '<w:tblHeader/>' : '';
        const keepRow = report && row.every(value => value.length <= 650) ? '<w:cantSplit/>' : '';
        const properties = repeatHeader || keepRow ? `<w:trPr>${keepRow}${repeatHeader}</w:trPr>` : '';
        return `<w:tr>${properties}${row.map((value, column) => `<w:tc><w:tcPr><w:tcW w:w="${widths[column] ?? 0}" w:type="dxa"/>${headStyle}${report ? '<w:vAlign w:val="center"/>' : ''}</w:tcPr>${paragraph(value, true, comparison)}</w:tc>`).join('')}</w:tr>`;
      }).join('');
      blocks.push(`<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblCellMar>${spacing}</w:tblCellMar><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${contents}</w:tbl>`);
    } else {
      const line = lines[i]!;
      blocks.push(paragraph(line, false, false, i > 0 && line === pageBreakBefore));
    }
  }
  const paragraphs = blocks.join('');
  const reportStyles = report ? [2, 3].map(level => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${level === 2 ? 24 : 22}"/></w:rPr></w:style>`).join('') +
    '<w:style w:type="paragraph" w:styleId="TrialComparisonCell"><w:name w:val="trial comparison cell"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="264" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style>' : '';
  const lineSpacing = report === 'short' ? '300' : '320';
  const paragraphSpacing = report === 'short' ? '80' : '100';
  return pack({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${[...relationships].map(([url,id]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(url)}" TargetMode="External"/>`).join('')}</Relationships>`,
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`,
    'word/styles.xml': `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="${paragraphSpacing}" w:line="${lineSpacing}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>${handout || report ? '<w:pPr><w:keepNext/><w:spacing w:after="160"/></w:pPr>' : ''}<w:rPr><w:b/>${handout ? '<w:color w:val="0E3940"/>' : ''}<w:sz w:val="${handout ? 48 : 36}"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:color w:val="486469"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${handout ? 340 : 240}" w:after="100"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/>${handout ? '<w:color w:val="176B68"/>' : ''}<w:sz w:val="28"/></w:rPr></w:style>${reportStyles}</w:styles>`,
  }, archiveDate);
}

const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function shape(id: number, name: string, x: number, y: number, w: number, h: number, lines: string[], size: number, color = '172333', notesBody = false, fill?: string): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr>${notesBody ? '<p:ph type="body" idx="1"/>' : ''}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>'}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${lines.map(s => `<a:p><a:pPr marL="0" indent="0"><a:lnSpc><a:spcPct val="115000"/></a:lnSpc><a:spcAft><a:spcPts val="650"/></a:spcAft></a:pPr><a:r><a:rPr lang="zh-CN" sz="${size}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>${xml(s)}</a:t></a:r></a:p>`).join('') || '<a:p/>'}</p:txBody></p:sp>`;
}
function casePalette(theme: CaseDraft['theme']) {
  return theme === 'academic'
    ? { ink: '122746', accent: '315D98', pale: 'EAF0F9', soft: 'B7D1F4' }
    : { ink: '0E3940', accent: '176B68', pale: 'E8F2F0', soft: 'B1DDD5' };
}
function caseSlide(slide: CaseDraft['slides'][number], index: number, theme: CaseDraft['theme'], footer: string): string {
  const palette = casePalette(theme);
  let id = 2;
  const box = (name: string, x: number, y: number, w: number, h: number, text: string[], size: number, color: string, fill?: string) => shape(id++, name, x, y, w, h, text, size, color, false, fill);
  const text = (name: string, x: number, y: number, w: number, h: number, lines: string[], size: number, color = palette.ink) => box(name, x, y, w, h, lines, size, color);
  const rect = (name: string, x: number, y: number, w: number, h: number, color: string) => box(name, x, y, w, h, [], 100, color, color);
  if (index === 0) {
    return rect('封面背景', 0, 0, 12192000, 6858000, palette.ink)
      + rect('封面色带', 660000, 800000, 85000, 4850000, palette.soft)
      + text('栏目', 940000, 690000, 10200000, 450000, ['iPolloWork  /  病例教学'], 1400, palette.soft)
      + text('封面标题', 940000, 1330000, 10300000, 1730000, [slide.title], 3900, 'FFFFFF')
      + text('封面提要', 960000, 3220000, 9900000, 2390000, slide.bullets, 1750, 'FFFFFF')
      + text('页脚与依据', 940000, 6120000, 10300000, 440000, [footer], 1150, palette.soft);
  }
  const discussion = /讨论|思考|复盘|提问/.test(slide.title);
  const timeline = /时间线|病程|经过/.test(slide.title);
  let content = rect('页眉色带', 0, 0, 12192000, 115000, palette.accent)
    + text('栏目', 650000, 340000, 10800000, 410000, ['iPolloWork  /  病例教学'], 1300, palette.accent)
    + text('页面标题', 650000, 870000, 10800000, 1070000, [slide.title], 3050)
    + text('页脚与依据', 650000, 6140000, 10800000, 440000, [footer], 1150, palette.accent);
  if (!discussion && !timeline) {
    return content + rect('要点底板', 680000, 2060000, 10800000, 3790000, palette.pale)
      + text('教学要点', 910000, 2220000, 10340000, 3450000, slide.bullets.map(b => '•  ' + b), 2050);
  }
  const rowHeight = Math.min(1240000, Math.floor(3790000 / Math.max(1, slide.bullets.length)));
  slide.bullets.forEach((bullet, i) => {
    const y = 2060000 + i * rowHeight;
    content += rect('内容底板', 670000, y, 10800000, rowHeight - 80000, palette.pale)
      + text(timeline ? '事件序号' : '讨论序号', 820000, y + 65000, 640000, rowHeight - 145000, [String(i + 1).padStart(2, '0')], 1750, palette.accent)
      + text(timeline ? '病程事件' : '讨论要点', 1520000, y + 39000, 9690000, rowHeight - 114000, [bullet], 1850);
  });
  return content;
}
const tree = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const slideColorMap = '<p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"/>';
const notesBodyPlaceholder = '<p:sp><p:nvSpPr><p:cNvPr id="2" name="讲稿"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>';
const themeFill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const themeStyles = `<a:fillStyleLst>${themeFill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${[9525, 25400, 38100].map(width => `<a:ln w="${width}">${themeFill}</a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${themeFill.repeat(3)}</a:bgFillStyleLst>`;

export function hasLegacyPresentationTheme(bytes: Uint8Array): boolean {
  const path = 'ppt/theme/theme1.xml';
  try {
    const theme = unzipSync(bytes, { filter: file => file.name === path && file.originalSize <= 32768 })[path];
    return Boolean(theme && strFromU8(theme).includes('<a:fmtScheme name="iPollo"><a:fillStyleLst/><a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme>'));
  } catch {
    return false;
  }
}

export function presentation(draft: CaseDraft, version: number, isCase: boolean): Uint8Array {
  const files: Record<string, string> = {};
  const count = draft.slides.length;
  files['[Content_Types].xml'] = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/><Override PartName="/ppt/theme/theme2.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${Array.from({ length: count }, (_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`).join('')}</Types>`;
  files['_rels/.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
  const notesMasterId = `rId${count + 2}`;
  files['ppt/presentation.xml'] = `<p:presentation xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="${notesMasterId}"/></p:notesMasterIdLst><p:sldIdLst>${draft.slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  files['ppt/_rels/presentation.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideMaster" Target="slideMasters/slideMaster1.xml"/>${draft.slides.map((_, i) => `<Relationship Id="rId${i + 2}" Type="${R}/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}<Relationship Id="${notesMasterId}" Type="${R}/notesMaster" Target="notesMasters/notesMaster1.xml"/></Relationships>`;
  files['ppt/slideMasters/slideMaster1.xml'] = `<p:sldMaster xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>${tree}</p:spTree></p:cSld>${slideColorMap}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles/></p:sldMaster>`;
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${R}/theme" Target="../theme/theme1.xml"/></Relationships>`;
  files['ppt/slideLayouts/slideLayout1.xml'] = `<p:sldLayout xmlns:p="${P}" xmlns:a="${A}" type="blank"><p:cSld name="Blank"><p:spTree>${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;
  files['ppt/theme/theme1.xml'] = `<a:theme xmlns:a="${A}" name="iPollo Medical"><a:themeElements><a:clrScheme name="Medical"><a:dk1><a:srgbClr val="172333"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="526477"/></a:dk2><a:lt2><a:srgbClr val="F1F7FB"/></a:lt2>${['2784C5','2C9A9A','6987A5','6E8592','72999C','4D7289'].map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join('')}<a:hlink><a:srgbClr val="2784C5"/></a:hlink><a:folHlink><a:srgbClr val="6987A5"/></a:folHlink></a:clrScheme><a:fontScheme name="iPollo"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:minorFont></a:fontScheme><a:fmtScheme name="iPollo">${themeStyles}</a:fmtScheme></a:themeElements></a:theme>`;
  // PowerPoint expects a separate theme part for the notes master.
  files['ppt/theme/theme2.xml'] = files['ppt/theme/theme1.xml'];
  files['ppt/notesMasters/notesMaster1.xml'] = `<p:notesMaster xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree>${tree}${notesBodyPlaceholder}</p:spTree></p:cSld>${slideColorMap}<p:notesStyle><a:lvl1pPr><a:defRPr sz="1400"/></a:lvl1pPr></p:notesStyle></p:notesMaster>`;
  files['ppt/notesMasters/_rels/notesMaster1.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/theme" Target="../theme/theme2.xml"/></Relationships>`;
  draft.slides.forEach((slide, index) => {
    const n = index + 1;
    // Long detail stays in editable notes and Word; the slide keeps a readable summary.
    const bullets = slide.bullets.map(b => '• ' + (b.length > 120 ? b.slice(0, 117) + '…（详见讲稿）' : b));
    const bodySize = bullets.join('').length > 350 ? 1850 : 2200;
    const footer = `${refs(slide.sourceIds) || '教学组织与讨论'}  ·  v${version}  ·  待医务人员复核  ·  ${n}/${count}`;
    const content = isCase ? caseSlide(slide, index, draft.theme, footer)
      : shape(2, 'Module', 650000, 320000, 10800000, 350000, ['iPolloWork 医生工作台  /  教学初稿'], 1300, '526477')
        + shape(3, 'Title', 650000, 1050000, 10800000, 1000000, [slide.title], 3000)
        + shape(4, 'Content', 650000, 2250000, 10800000, 3500000, bullets, bodySize)
        + shape(5, 'Sources', 650000, 6020000, 10800000, 550000, [footer], 1150, '526477');
    files[`ppt/slides/slide${n}.xml`] = `<p:sld xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${isCase ? 'FBFCFC' : 'F5F9FC'}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${tree}${content}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${R}/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/></Relationships>`;
    files[`ppt/notesSlides/notesSlide${n}.xml`] = `<p:notes xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree>${tree}${shape(2, '讲稿', 0, 0, 6000000, 8000000, [slide.notes, '来源：' + refs(slide.sourceIds), '完整要点：', ...slide.bullets], 1400, '172333', true)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
    files[`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="${R}/slide" Target="../slides/slide${n}.xml"/><Relationship Id="rId1" Type="${R}/notesMaster" Target="../notesMasters/notesMaster1.xml"/></Relationships>`;
  });
  return pack(files);
}

export function renderArtifacts(draft: CaseDraft, job: Job, version: number): Record<string, Uint8Array> {
  const md = markdown(draft, job, version);
  const isCase = job.kind === 'case';
  return {
    md: strToU8(md),
    docx: word(isCase ? caseHandout(draft, job, version) : md, isCase),
    pptx: presentation(draft, version, isCase),
    ...(isCase ? { html: strToU8(designDeck(draft, version)) } : {}),
  };
}

function designDeck(draft: CaseDraft, version: number): string {
  const palette = casePalette(draft.theme);
  const slides = draft.slides.map((slide, i) => {
    const layout = i === 0 ? 'cover' : /讨论|提问|病程|时间线|经过/.test(slide.title) ? 'cards' : 'findings';
    const footer = `${refs(slide.sourceIds) || '教学组织与讨论'} · v${version} · 待医务人员复核 · ${i + 1}/${draft.slides.length}`;
    return `<section class="slide ${layout}" data-ipw-slide="${i + 1}" data-title="${xml(slide.title)}"><p class="brand" data-pptx-text>iPolloWork / 病例教学</p><h1 data-pptx-text>${xml(slide.title)}</h1><div class="points">${slide.bullets.map(bullet => `<p data-pptx-text>${xml(bullet)}</p>`).join('')}</div><p class="footer" data-pptx-text>${xml(footer)}</p></section>`;
  });
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xml(draft.title)}</title>
<style>
*{box-sizing:border-box} body{margin:0;background:#e3e9ea;font-family:Arial,"Microsoft YaHei","PingFang SC",sans-serif;color:#${palette.ink}}
main{display:grid;gap:16px;max-width:1280px;margin:auto}.slide{width:100%;aspect-ratio:16/9;container-type:inline-size;background:#fbfcfc;border-top:8px solid #${palette.accent};padding:4.5% 5.5%;display:grid;grid-template-rows:auto auto 1fr auto;gap:2%;overflow:hidden}
p,h1{margin:0;overflow-wrap:anywhere}.brand,.footer{font-size:1.42cqw;line-height:1.4;color:#${palette.accent}} h1{font-size:4cqw;line-height:1.2}.points{display:grid;align-content:center;gap:.8cqw;min-height:0;font-size:2.05cqw;line-height:1.25}.points p{padding:.45cqw 1.2cqw}.cards .points p,.findings .points{background:#${palette.pale}}.findings .points{padding:1.1cqw}.cover{color:white;background:#${palette.ink};border-color:#${palette.soft}}.cover h1{font-size:4.6cqw}.cover .brand,.cover .footer{color:#${palette.soft}}
</style></head><body><main data-ipw-template-kind="slides">${slides.join('\n')}</main></body></html>`;
}
