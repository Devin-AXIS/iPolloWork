import { createHash } from 'node:crypto';
import { cleanText, digest, readPdfText } from './materials.ts';
import { publicBytes } from './public-sources.ts';
import { blockText } from './source-evidence.ts';
import { trialMaterialLabels } from './types.ts';
import type { WorkbenchStore } from './store.ts';
import type { Job, Source, SourceBlock, TrialMaterial, TrialMaterialAttempt, TrialMaterialPart } from './types.ts';

export const trialIdentifier = /^NCT\d{8}$/u;
const registry = 'https://clinicaltrials.gov';
const cdn = 'https://cdn.clinicaltrials.gov';
const parts = ['results', 'protocol', 'sap'] as const;
const maxResultsText = 96_000;
const archivedStepSap = { nctId: 'NCT04788511', current: 'SAP_003.pdf', file: 'SAP_001.pdf', date: '2022-12-01' };
type Material = Omit<Source, 'id'>;
type Entry = TrialMaterialAttempt['entries'][number];
type ReadResult = { entry: Entry; source?: Material };
type Group = { id: string; title: string };
type Value = string | number;
type Count = { groupId: string; value?: Value; numSubjects?: Value; comment?: string };
type Measurement = Count & { spread?: Value; lowerLimit?: Value; upperLimit?: Value };
type Outcome = {
  title: string; type?: string; timeFrame?: string; reportingStatus?: string; populationDescription?: string; unitOfMeasure?: string;
  paramType?: string; dispersionType?: string; groups?: Group[]; denoms?: { units?: string; counts?: Count[] }[];
  classes?: { title?: string; denoms?: { units?: string; counts?: Count[] }[]; categories?: { title?: string; measurements?: Measurement[] }[] }[];
  analyses?: { groupIds?: string[]; paramType?: string; paramValue?: Value; ciPctValue?: Value; ciLowerLimit?: Value; ciUpperLimit?: Value;
    pValue?: Value; statisticalMethod?: string; nonInferiorityType?: string; ciNumSides?: string; estimateComment?: string }[];
};
type PublicFile = { filename: string; label?: string; hasProtocol?: boolean; hasSap?: boolean; date?: string };
type Record = {
  hasResults?: boolean;
  protocolSection?: { identificationModule?: { nctId?: string; briefTitle?: string }; statusModule?: {
    resultsFirstPostDateStruct?: { date?: string }; lastUpdatePostDateStruct?: { date?: string };
  } };
  resultsSection?: {
    outcomeMeasuresModule?: { outcomeMeasures?: Outcome[] };
    participantFlowModule?: { groups?: Group[]; periods?: { title?: string; milestones?: {
      type?: string; achievements?: Count[];
    }[]; dropWithdraws?: { type?: string; reasons?: Count[] }[] }[] };
    adverseEventsModule?: { timeFrame?: string; eventGroups?: (Group & {
      deathsNumAffected?: Value; deathsNumAtRisk?: Value; seriousNumAffected?: Value; seriousNumAtRisk?: Value;
      otherNumAffected?: Value; otherNumAtRisk?: Value;
    })[] };
  };
  documentSection?: { largeDocumentModule?: { largeDocs?: PublicFile[] } };
};
export type TrialMaterialAcquisition = (job: Job, nctIds: string[], signal: AbortSignal, retry?: boolean, part?: TrialMaterialPart) => Promise<Job>;

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const display = (items: (Value | undefined)[]) => items.filter(item => item !== undefined && item !== '').join(' · ');

function get(url: string, signal: AbortSignal, fetcher: typeof fetch, accept: string) {
  return publicBytes(url, signal, fetcher, { approve: input => {
    const checked = new URL(input);
    if (checked.href !== url || checked.username || checked.password) throw Error('试验资料地址发生变化');
    return checked;
  }, accept, timeoutMs: 24_000 });
}

function sourceSnapshot(title: string, url: string, material: TrialMaterial, original: Uint8Array, body: SourceBlock[], pages?: number): Material {
  const kind = trialMaterialLabels[material.part];
  const name = material.nctId + ' · ' + kind + ' · ' + title.slice(0, 230);
  const note = material.part === 'results' ? '记录申办方公开提交的结果、组别与统计口径。'
    : (material.archived ? '登记历史公开文件的原始页码选段，说明预定方法。' : '公开文档的原始页码选段，说明预定方法。');
  const header = { id: 'b0', paragraph: 0, text: display([name, material.file, material.date, note]) };
  const blocks = [header, ...body];
  const text = blockText(blocks);
  return { name, url, trialMaterial: material, text, sha256: digest(text), ...(pages ? { pages } : {}), retrievedAt: new Date().toISOString(),
    acquired: material.part === 'results' ? 'results' : 'fulltext',
    evidence: { publisher: 'ClinicalTrials.gov · 研究申办方公开提交', region: '美国', edition: material.date, currentness: 'unconfirmed',
      originalSha256: hash(original), selection: 'excerpts', blocks } };
}

function resultBlocks(data: Record): SourceBlock[] {
  const results = data.resultsSection;
  let size = 0;
  const blocks: SourceBlock[] = [];
  const add = (heading: string, table: string, tableRow: number, text: string) => {
    if (!text || size + text.length > maxResultsText) return;
    const paragraph = blocks.length + 1;
    blocks.push({ id: 'b' + paragraph, paragraph, heading, table, tableRow, text });
    size += text.length;
  };
  const groupName = (groups: Group[] | undefined, id: string) => groups?.find(group => group.id === id)?.title || id;
  const counts = (values: Count[], groups?: Group[]) => values.flatMap(row => {
    const number = row.value ?? row.numSubjects;
    return number === undefined ? [] : [display([groupName(groups, row.groupId) + ': ' + number, row.comment])];
  }).join(' | ');
  const endpoint = 'Outcome Measures';
  for (const [i, outcome] of (results?.outcomeMeasuresModule?.outcomeMeasures ?? []).entries()) {
    if (!outcome.title || outcome.reportingStatus && outcome.reportingStatus !== 'POSTED') continue;
    const heading = display([outcome.type, outcome.title]);
    const group = (id: string) => groupName(outcome.groups, id);
    const common = display([outcome.title, outcome.timeFrame, outcome.unitOfMeasure, outcome.paramType, outcome.dispersionType]);
    add(heading, endpoint, i + 1, display([common, outcome.populationDescription]));
    const denominators = (values: Outcome['denoms'], label?: string) => {
      for (const set of values ?? []) {
        const valuesText = counts(set.counts ?? [], outcome.groups);
        if (valuesText) add(heading, endpoint, i + 1, display([common, label, 'Denominator (' + (set.units ?? 'as posted') + '): ' + valuesText]));
      }
    };
    denominators(outcome.denoms);
    for (const bucket of outcome.classes ?? []) {
      denominators(bucket.denoms, bucket.title);
      for (const row of bucket.categories ?? []) {
        const estimates = row.measurements?.map(point => display([
          display([group(point.groupId), point.value]), point.spread === undefined ? undefined : 'spread ' + point.spread,
          point.lowerLimit === undefined || point.upperLimit === undefined ? undefined : 'interval ' + point.lowerLimit + ' to ' + point.upperLimit,
        ])).join(' | ');
        if (estimates) add(heading, endpoint, i + 1, display([common, bucket.title, row.title, estimates]));
      }
    }
    for (const analysis of outcome.analyses ?? []) {
      const groups = analysis.groupIds?.map(group).join(' vs ');
      const { ciLowerLimit, ciUpperLimit } = analysis;
      const ciLabel = analysis.ciPctValue === undefined ? 'CI' : analysis.ciPctValue + '% CI';
      const ci = ciLowerLimit !== undefined && ciUpperLimit !== undefined ? ciLabel + ' ' + ciLowerLimit + ' to ' + ciUpperLimit
        : ciLowerLimit !== undefined ? ciLabel + ' lower ' + ciLowerLimit
        : ciUpperLimit !== undefined ? ciLabel + ' upper ' + ciUpperLimit : undefined;
      add(heading, endpoint, i + 1, display([common, groups, analysis.paramType, analysis.paramValue, ci,
        analysis.ciNumSides, analysis.statisticalMethod, analysis.pValue === undefined ? undefined : 'P ' + analysis.pValue, analysis.estimateComment]));
    }
  }
  const flow = results?.participantFlowModule;
  for (const [i, period] of (flow?.periods ?? []).entries()) {
    for (const row of period.milestones ?? []) {
      const value = counts(row.achievements ?? [], flow?.groups);
      if (value) add('Participant Flow', 'Participant Flow', i + 1, display([period.title, row.type, value]));
    }
    for (const row of period.dropWithdraws ?? []) {
      const value = counts(row.reasons ?? [], flow?.groups);
      if (value) add('Participant Flow', 'Participant Flow', i + 1, display([period.title, 'Reasons for not completing', row.type, value]));
    }
  }
  const adverse = results?.adverseEventsModule;
  for (const [i, arm] of (adverse?.eventGroups ?? []).entries()) {
    const ratio = (label: string, value: Value | undefined, atRisk: Value | undefined) =>
      value === undefined || atRisk === undefined ? undefined : label + ': ' + value + '/' + atRisk;
    const figures = display([ratio('All-cause mortality', arm.deathsNumAffected, arm.deathsNumAtRisk),
      ratio('Participants with serious adverse events', arm.seriousNumAffected, arm.seriousNumAtRisk),
      ratio('Participants with other adverse events', arm.otherNumAffected, arm.otherNumAtRisk)]);
    if (figures) add('Adverse Events', 'Adverse Events', i + 1, display([arm.title, adverse?.timeFrame, figures]));
  }
  return blocks;
}

const documentFocus = [
  ['研究设计与人群', /\b(?:study design|inclusion criteria|exclusion criteria|eligibility|study population)\b/i],
  ['随机化与盲法', /\b(?:randomi[sz]ation|allocation concealment|treatment assignment|blinding|masking)\b/i],
  ['终点与结局定义', /\b(?:outcome measures|primary endpoints?|key secondary endpoints?|endpoint definitions?|estimands?)\b/i],
  ['分析集与统计方法', /\b(?:analysis populations?|analysis sets?|intention.to.treat|per.protocol population|statistical methods?)\b/i],
  ['退出与缺失数据', /\b(?:handling of dropouts|missing data|missing measurements?|imputation|treatment discontinuation|withdrawals?)\b/i],
  ['安全性与随访', /\b(?:adverse events?|safety assessments?|follow.up visits?|follow.up schedule)\b/i],
] as const;

async function pdfSections(original: Uint8Array, signal: AbortSignal, archivedNct?: string) {
  return readPdfText(original, async (pages, pageText) => {
    if (pages > 400) throw Error('已定位原 PDF，超过本次自动核读的 400 页上限');
    const selected = documentFocus.map((): { page: number; text: string; rank: number }[] => []);
    let hasText = false;
    for (let page = 1; page <= pages; page++) {
      signal.throwIfAborted();
      const lines = cleanText(await pageText(page)).split(/\n+/u).map(line => line.trim()).filter(Boolean);
      if (page === 1 && archivedNct && (!lines.some(line => line.includes(archivedNct)) ||
          !lines.some(line => /\b(?:01|1) December 2022\b/i.test(line)))) throw Error('登记历史文件封面未通过身份和日期核对');
      hasText ||= lines.some(line => line.length >= 40);
      // Table-of-contents entries contain headings but not the method itself.
      if (lines.some(line => /^(?:table of contents|references|bibliography)$/i.test(line)) ||
        lines.filter(line => /\.{4,}\s*\d+\s*$/u.test(line)).length >= 3) continue;
      for (const [index, [, pattern]] of documentFocus.entries()) {
        const rows = selected[index]!;
        let best: typeof rows[number] | undefined;
        for (const [match, line] of lines.entries()) {
          if (line.length <= 8 || /\.{4,}\s*\d+\s*$/u.test(line) || !pattern.test(line)) continue;
          const excerpt = lines.slice(match, match + 10).join(' ').replace(/[ \t]+/gu, ' ').slice(0, 1250);
          if (excerpt.length < 115) continue;
          const numberedHeading = /^\d+(?:\.\d+)+\.?\s+[A-Z]/iu.test(line) && line.length < 110;
          const plainHeading = line.trim() === line.replace(/[.!?]$/, '').trim() && line.length < 70;
          const rank = (numberedHeading ? 4 : plainHeading ? 2 : 0) + (index === 4 && /\b(?:missing data|imputation|dropouts)\b/i.test(line) ? 2 : 0)
            + Number(/\b(?:defined as|consists of|all randomi[sz]ed|will be imputed|primary endpoint)\b/i.test(excerpt));
          if (!best || rank > best.rank) best = { page, text: excerpt, rank };
        }
        if (!best) continue;
        rows.push(best);
        rows.sort((a, b) => b.rank - a.rank || a.page - b.page);
        if (rows.length > 2) rows.pop();
      }
    }
    const blocks: SourceBlock[] = [];
    for (const [i, rows] of selected.entries()) for (const row of rows) {
      const paragraph = blocks.length + 1;
      blocks.push({ id: 'b' + paragraph, paragraph, page: row.page, heading: documentFocus[i]![0], text: row.text });
    }
    if (!blocks.length) throw Error(hasText
      ? '已定位 ' + pages + ' 页官方 PDF，文字层未能可靠提取方法原句，请打开原件核对。'
      : '已定位 ' + pages + ' 页官方 PDF，未取得可用文字层，请打开原件核对。');
    return { pages, blocks };
  });
}

function preferredFile(files: PublicFile[], part: 'protocol' | 'sap'): PublicFile | undefined {
  const eligible = files.filter(file => (part === 'protocol' ? file.hasProtocol : file.hasSap) &&
    /^(?:Prot|SAP|Prot_SAP|SAP_Prot)_\d{3}\.pdf$/u.test(file.filename));
  return eligible.find(file => !/sub[- ]?stud|post[- ]?trial|extension|follow[- ]?up/i.test(file.label ?? '')) ?? eligible[0];
}

export async function readTrialMaterials(nctId: string, signal: AbortSignal, fetcher: typeof fetch = fetch, requested: readonly TrialMaterialPart[] = parts): Promise<ReadResult[]> {
  if (!trialIdentifier.test(nctId)) throw Error('试验登记号须为合法 NCT 编号');
  const studyPage = registry + '/study/' + nctId;
  const data = await get(registry + '/api/v2/studies/' + nctId, signal, fetcher, 'application/json');
  if (data.status !== 200) throw Error('公开试验登记记录未能打开');
  const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.bytes)) as Record;
  const id = record.protocolSection?.identificationModule;
  if (id?.nctId !== nctId || !id.briefTitle) throw Error('返回的试验身份与 NCT 不符');
  const title = id.briefTitle;
  const files = record.documentSection?.largeDocumentModule?.largeDocs ?? [];
  return Promise.all(requested.map(async (part): Promise<ReadResult> => {
    const url = studyPage + '?tab=results';
    if (part === 'results') {
      const blocks = record.hasResults === true ? resultBlocks(record) : [];
      if (!blocks.length) return { entry: { part, status: record.hasResults ? '读取失败' : '未发布', url,
        detail: record.hasResults ? '登记标明已有结果，尚未定位可读的结局或安全性表。' : '本次未见公开发布的结果表。' } };
      const date = record.protocolSection?.statusModule?.resultsFirstPostDateStruct?.date;
      return { source: sourceSnapshot(title, url, { nctId, part, date }, data.bytes, blocks),
        entry: { part, status: '已取得', url, detail: '已保存 ' + blocks.length + ' 段公开结果表文本，保留组别、分母、时点和统计量。' } };
    }
    const file = preferredFile(files, part);
    if (!file) {
      const listed = files.some(item => part === 'protocol' ? item.hasProtocol : item.hasSap);
      return { entry: { part, status: listed ? '读取失败' : '未发布', url: studyPage,
        detail: listed ? '登记列有资料，文件格式暂无法识别。' : '本次未见公开 ' + trialMaterialLabels[part] + ' PDF。' } };
    }
    const urlFor = (filename: string) => cdn + '/large-docs/' + nctId.slice(-2) + '/' + nctId + '/' + filename;
    const docUrl = urlFor(file.filename);
    const extract = async (filename: string, archived = false) => {
      const target = urlFor(filename);
      const pdf = await get(target, signal, fetcher, 'application/pdf');
      if (pdf.status !== 200) throw Error('官方 PDF 返回 HTTP ' + pdf.status);
      const { pages, blocks } = await pdfSections(pdf.bytes, signal, archived ? nctId : undefined);
      return {
        source: sourceSnapshot(title, target, { nctId, part, file: filename, date: file.date, ...(archived ? { archived: true } : {}) }, pdf.bytes, blocks, pages),
        detail: '原文件 ' + pages + ' 页，保存 ' + new Set(blocks.map(block => block.page)).size + ' 页的方法选段，保留物理页码。',
      };
    };
    try {
      const { source, detail } = await extract(file.filename);
      return { source, entry: { part, status: '已取得', url: docUrl, detail } };
    } catch (error) {
      signal.throwIfAborted();
      if (part === 'sap' && nctId === archivedStepSap.nctId && file.filename === archivedStepSap.current && file.date === archivedStepSap.date) {
        try {
          const { source, detail } = await extract(archivedStepSap.file, true);
          return { source, entry: { part, status: '已取得', url: docUrl,
            detail: '已核读同一试验、同一文件日期的登记历史公开版 ' + archivedStepSap.file + '。' + detail + '当前挂载文件的文字层仍待核读。' } };
        } catch { signal.throwIfAborted(); }
      }
      return { entry: { part, status: '读取失败', url: docUrl, detail: error instanceof Error ? error.message.slice(0, 260) : '公开 PDF 读取未完成' } };
    }
  }));
}

export function trialMaterialAcquisition(store: WorkbenchStore, fetcher: typeof fetch = fetch): TrialMaterialAcquisition {
  return (original, nctIds, signal, retry = false, selectedPart) => store.exclusive('trial-materials:' + original.id, async () => {
    let job = await store.get(original.workspaceId, original.id);
    const session = original.sessionId;
    if (!session || job.sessionId !== session || job.nativeTurn !== original.nativeTurn || job.kind !== 'literature' ||
        job.materialScope !== 'public' || job.activeNative === false || job.cancelled) throw Error('请在当前公开文献任务中补取试验材料');
    if (nctIds.length > 3 || nctIds.some(id => !trialIdentifier.test(id) || !job.sources.some(source => source.research?.nctIds.includes(id)))) {
      throw Error('请选择本任务原文已登记的 NCT 编号，每次最多三个');
    }
    const requested = selectedPart ? [selectedPart] : parts;
    const wanted = [...new Set(nctIds)].filter(id => retry || !job.trialMaterialAttempts?.some(item => item.nctId === id &&
      requested.every(part => item.entries.some(entry => entry.part === part))));
    for (const nctId of wanted) {
      signal.throwIfAborted();
      let found: ReadResult[];
      try { found = await readTrialMaterials(nctId, signal, fetcher, requested); }
      catch (error) {
        signal.throwIfAborted();
        const detail = error instanceof Error ? error.message.slice(0, 260) : '公开试验资料未能读取';
        found = requested.map(part => ({ entry: { part, status: '读取失败', detail, url: registry + '/study/' + nctId } }));
      }
      signal.throwIfAborted();
      job = await store.addTrialMaterials(original, { nctId, checkedAt: new Date().toISOString(), entries: found.map(item => item.entry) },
        found.flatMap(item => item.source ? [item.source] : []));
    }
    return job;
  });
}
