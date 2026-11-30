/**
 * Doctor workbench tool plugin (Host).
 *
 * Three model-facing lookup tools over public medical indexes:
 *
 * - `medical_literature`  PubMed E-utilities (primary) + Europe PMC (supplement).
 * - `clinical_guidelines` official portal directory + live WHO IRIS metadata search.
 * - `clinical_trials`     ClinicalTrials.gov API v2, by NCT or keyword.
 *
 * Every tool returns identifiers and source links so a clinician can verify
 * each record, states which material was actually obtained (metadata, abstract,
 * or neither), and separates retrieval failure from an empty match. Nothing
 * here downloads or interprets article full text; conclusions drawn from these
 * records are auxiliary drafts pending a doctor's review.
 *
 * The tool definitions are built by hand (plain JSON Schema in the enforced
 * subset) so the bundle has no runtime dependencies and installs offline.
 */

import { LookupError } from './lib/http.js'
import { MAX_LIMIT as LIT_MAX, searchLiterature } from './lib/literature.js'
import { guidelineDirectory, searchWhoIris } from './lib/guidelines.js'
import { STATUSES, dataTimestamp, lookupNct, searchTrials } from './lib/trials.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'doctor-workbench'

/** Services this plugin registers against. */
export const inject = ['tools']

const STANDING_NOTE = '以上检索内容为“医生审核前的辅助草稿”，仅作为资料线索，不构成临床建议；请医生核对原始链接后使用。'

/* ------------------------------------------------------------------ */
/* medical_literature                                                 */
/* ------------------------------------------------------------------ */

const LITERATURE_PARAMETERS = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: '自由文本检索词，例如疾病、药物、基因或研究问题；留空时改用 pmid 或 doi。',
    },
    pmid: {
      type: 'string',
      description: '精确 PubMed 编号（1–9 位数字），一次只查一个。',
    },
    doi: {
      type: 'string',
      description: '精确 DOI（例如 10.5195/jmla.2022.1286，可带 doi.org 前缀），一次只查一个。',
    },
    limit: {
      type: 'integer',
      description: '返回条数，1–25，默认 10。',
    },
  },
  additionalProperties: false,
}

const LITERATURE_RECORD = {
  type: 'object',
  required: [
    'pmid', 'doi', 'pmcId', 'title', 'authors', 'authorCount', 'journal', 'journalAbbreviation',
    'publicationDate', 'year', 'volume', 'issue', 'pages', 'pubTypes', 'design', 'abstract',
    'hasAbstract', 'pubmedUrl', 'europePmcUrl', 'pmcUrl', 'doiUrl', 'fullTextStatus', 'licence', 'sources',
  ],
  properties: {
    pmid: { type: 'string' },
    doi: { type: 'string' },
    pmcId: { type: 'string' },
    title: { type: 'string' },
    authors: { type: 'array', items: { type: 'string' } },
    authorCount: { type: 'integer' },
    journal: { type: 'string' },
    journalAbbreviation: { type: 'string' },
    publicationDate: { type: 'string' },
    onlinePublicationDate: { type: 'string' },
    issuePublicationDate: { type: 'string' },
    year: { type: 'string' },
    volume: { type: 'string' },
    issue: { type: 'string' },
    pages: { type: 'string' },
    pubTypes: { type: 'array', items: { type: 'string' } },
    design: { type: 'string' },
    abstract: { type: 'string' },
    abstractSource: { type: 'string' },
    abstractUrl: { type: 'string' },
    hasAbstract: { type: 'boolean' },
    pubmedUrl: { type: 'string' },
    europePmcUrl: { type: 'string' },
    pmcUrl: { type: 'string' },
    doiUrl: { type: 'string' },
    fullTextStatus: { type: 'string' },
    licence: { type: 'string' },
    sources: { type: 'array', items: { type: 'string' } },
  },
  additionalProperties: false,
}

export const literatureServiceTraceSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' }, query: { type: 'string' }, status: { type: 'string' },
    hitCount: { type: 'integer' }, returned: { type: 'integer' }, abstracts: { type: 'integer' },
    translated: { type: 'string' },
    steps: { type: 'array', items: {
      type: 'object', properties: { stage: { type: 'string' }, attempt: { type: 'integer' }, status: { type: 'string' } },
      required: ['stage', 'attempt', 'status'], additionalProperties: false,
    } },
  },
  required: ['name', 'query', 'status'], additionalProperties: false,
}

const LITERATURE_OUTPUT = {
  type: 'object',
  required: ['records', 'total', 'totalSource', 'returned', 'sources', 'queryTranslation', 'searchedAt', 'searchTrace', 'warnings', 'note'],
  properties: {
    records: { type: 'array', items: LITERATURE_RECORD },
    total: { type: 'integer' },
    totalSource: { type: 'string' },
    returned: { type: 'integer' },
    sources: { type: 'array', items: { type: 'string' } },
    queryTranslation: { type: 'string' },
    searchedAt: { type: 'string' },
    searchTrace: { type: 'object', properties: {
      criterion: { type: 'string' }, query: { type: 'string' }, limit: { type: 'integer' }, searchedAt: { type: 'string' },
      services: { type: 'array', items: literatureServiceTraceSchema },
    }, required: ['criterion', 'query', 'limit', 'searchedAt', 'services'], additionalProperties: false },
    warnings: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  additionalProperties: false,
}

/** Render one literature record as the skill-format list entry. */
function renderLiteratureRecord(record) {
  const basis = record.hasAbstract ? '依据：摘要' : '依据：仅元数据（无摘要）'
  const lines = [
    `### ${record.title}`,
    `- 作者：${record.authors.join(', ') || '未取得'}${record.authorCount > 8 ? `（等 ${record.authorCount} 人）` : ''}`,
    `- 期刊：${record.journal || '未取得'}（${record.year || '年份未取得'}）`,
    `- PMID：${record.pmid || '未取得'}　DOI：${record.doi || '未取得'}`,
    `- 文献类型：${record.design}｜${basis}`,
    `- 链接：${record.pubmedUrl || '—'}${record.pmcUrl ? `　PMC：${record.pmcUrl}` : ''}${record.doiUrl ? `　DOI：${record.doiUrl}` : ''}`,
    `- 全文状态：${record.fullTextStatus}`,
  ]
  if (record.abstract !== '') {
    lines.push('', `摘要：${record.abstract}`)
  } else {
    lines.push('', '摘要：未取得（原文未提供）。')
  }
  return lines.join('\n')
}

function renderLiterature(value) {
  const parts = []
  const status = value.returned > 0
    ? `文献检索状态：已检索并逐条核验（来源：${value.sources.join('、')}；检索时间 ${value.searchedAt}；返回 ${value.returned} 条）`
    : `文献检索状态：未取得可展示记录（已响应来源：${value.sources.join('、')}；检索时间 ${value.searchedAt}；请核对下列各来源状态与命中数）`
  parts.push(status)
  parts.push(`原始检索：${value.searchTrace.query}`)
  for (const service of value.searchTrace.services) parts.push(`- ${service.name}：${service.status}；检索式 ${service.query}${service.hitCount === undefined ? '' : `；命中 ${service.hitCount} 条`}`)
  if (value.queryTranslation !== '') parts.push(`PubMed 查询转换：${value.queryTranslation}`)
  if (value.total > 0) parts.push(`${value.totalSource} 命中总数：${value.total}（本次返回 ${value.returned} 条去重记录）`)
  if (value.warnings.length > 0) {
    parts.push('', '检索提示：')
    for (const warning of value.warnings) parts.push(`- ${warning}`)
  }
  if (value.returned > 0) {
    parts.push('', '结果列表：')
    for (const record of value.records) parts.push('', renderLiteratureRecord(record))
  }
  parts.push('', '证据边界：仅获得索引元数据与摘要（以每条“依据”标注为准），未读取任何全文；撤稿、更正、利益冲突与证据等级未核验，未查到不等于不存在。解读结论须逐项标注依据并留给医生核对。')
  parts.push(STANDING_NOTE)
  return [{ type: 'text', text: parts.join('\n') }]
}

/* ------------------------------------------------------------------ */
/* clinical_guidelines                                                */
/* ------------------------------------------------------------------ */

const GUIDELINE_PARAMETERS = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['directory', 'who'],
      description: 'directory：返回官方指南门户目录与访问/许可说明；who：实时检索 WHO IRIS 官方仓库的指南元数据。默认 directory。',
    },
    topic: {
      type: 'string',
      description: '主题关键词（mode=who 时必填），例如 type 2 diabetes、高血压、儿童哮喘。',
    },
    limit: {
      type: 'integer',
      description: 'WHO 检索返回条数，1–10，默认 5。',
    },
  },
  additionalProperties: false,
}

const DIRECTORY_ENTRY = {
  type: 'object',
  required: ['name', 'region', 'url', 'programmaticProbe', 'accessNote', 'licenceNote'],
  properties: {
    name: { type: 'string' },
    region: { type: 'string' },
    url: { type: 'string' },
    programmaticProbe: { type: 'string' },
    accessNote: { type: 'string' },
    licenceNote: { type: 'string' },
  },
  additionalProperties: false,
}

const WHO_RECORD = {
  type: 'object',
  required: ['title', 'publisher', 'type', 'issueDate', 'subjects', 'handle'],
  properties: {
    title: { type: 'string' },
    publisher: { type: 'string' },
    type: { type: 'string' },
    issueDate: { type: 'string' },
    subjects: { type: 'array', items: { type: 'string' } },
    handle: { type: 'string' },
  },
  additionalProperties: false,
}

const GUIDELINE_OUTPUT = {
  type: 'object',
  required: ['verificationStatus', 'entries', 'whoRecords', 'whoTotal', 'whoSearched', 'searchedAt', 'warnings', 'note'],
  properties: {
    verificationStatus: { type: 'string' },
    entries: { type: 'array', items: DIRECTORY_ENTRY },
    whoRecords: { type: 'array', items: WHO_RECORD },
    whoTotal: { type: 'integer' },
    whoSearched: { type: 'string' },
    searchedAt: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  additionalProperties: false,
}

function renderGuidelines(value) {
  const parts = [`指南核验状态：${value.verificationStatus}`]
  if (value.entries.length > 0) {
    parts.push('', '官方指南门户目录（仅入口与许可说明，未核验具体指南）：')
    for (const entry of value.entries) {
      parts.push('', `### ${entry.name}（适用地区：${entry.region}）`, `- 入口：${entry.url}`, `- 程序化连通性（开发机 2026-11-19 实测）：${entry.programmaticProbe}`, `- 访问说明：${entry.accessNote}`, `- 许可说明：${entry.licenceNote}`)
    }
  }
  if (value.whoSearched !== '') {
    parts.push('', `WHO IRIS 检索：${value.whoSearched}（命中 ${value.whoTotal} 条，返回 ${value.whoRecords.length} 条；检索时间 ${value.searchedAt}）`)
    if (value.whoRecords.length === 0) {
      parts.push('官方仓库检索无匹配记录（不等于没有指南，请换检索词或改用目录入口）。')
    } else {
      for (const record of value.whoRecords) {
        parts.push('', `### ${record.title}`, `- 出版机构：${record.publisher}`, `- 收录日期：${record.issueDate}`, `- 文献类型：${record.type}`, `- 主题：${record.subjects.join('; ') || '未确认'}`, `- 官方记录：${record.handle || '未取得'}`)
      }
    }
  }
  if (value.warnings.length > 0) {
    parts.push('', '提示：')
    for (const warning of value.warnings) parts.push(`- ${warning}`)
  }
  parts.push('', value.note, STANDING_NOTE)
  return [{ type: 'text', text: parts.join('\n') }]
}

/* ------------------------------------------------------------------ */
/* clinical_trials                                                    */
/* ------------------------------------------------------------------ */

const TRIAL_PARAMETERS = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['nct', 'search'],
      description: 'nct：按登记编号查询单条记录；search：按关键词检索登记列表。',
    },
    nct: {
      type: 'string',
      description: 'ClinicalTrials.gov 登记编号，格式 NCT 加 8 位数字（mode=nct 时必填）。',
    },
    term: {
      type: 'string',
      description: '自由文本关键词（mode=search 时可用）。',
    },
    condition: {
      type: 'string',
      description: '疾病/适应症过滤，例如 type 2 diabetes（mode=search 时可用）。',
    },
    intervention: {
      type: 'string',
      description: '干预过滤，例如 semaglutide（mode=search 时可用）。',
    },
    status: {
      type: 'string',
      description: '招募状态过滤，可选：RECRUITING、NOT_YET_RECRUITING、ACTIVE_NOT_RECRUITING、COMPLETED、ENROLLING_BY_INVITATION、TERMINATED、WITHDRAWN、UNKNOWN、SUSPENDED、APPROVED_FOR_MARKETING；留空表示不过滤。',
    },
    limit: {
      type: 'integer',
      description: '关键词检索返回条数，1–20，默认 10。',
    },
  },
  additionalProperties: false,
}

const INTERVENTION_ITEM = {
  type: 'object',
  required: ['type', 'name'],
  properties: { type: { type: 'string' }, name: { type: 'string' } },
  additionalProperties: false,
}

const STUDY_RECORD = {
  type: 'object',
  required: [
    'nctId', 'briefTitle', 'officialTitle', 'conditions', 'interventions', 'studyType', 'phases',
    'enrollment', 'overallStatus', 'startDate', 'primaryCompletionDate', 'studyFirstPostDate',
    'lastUpdatePostDate', 'leadSponsor', 'countries', 'hasResults', 'resultsStatus',
    'resultsRead', 'linkedPublicationsChecked', 'url',
  ],
  properties: {
    nctId: { type: 'string' },
    briefTitle: { type: 'string' },
    officialTitle: { type: 'string' },
    conditions: { type: 'array', items: { type: 'string' } },
    interventions: { type: 'array', items: INTERVENTION_ITEM },
    studyType: { type: 'string' },
    phases: { type: 'array', items: { type: 'string' } },
    enrollment: { type: 'string' },
    overallStatus: { type: 'string' },
    startDate: { type: 'string' },
    primaryCompletionDate: { type: 'string' },
    studyFirstPostDate: { type: 'string' },
    lastUpdatePostDate: { type: 'string' },
    leadSponsor: { type: 'string' },
    countries: { type: 'array', items: { type: 'string' } },
    hasResults: { type: 'boolean' },
    resultsStatus: { type: 'string' },
    resultsRead: { type: 'string' },
    linkedPublicationsChecked: { type: 'string' },
    url: { type: 'string' },
  },
  additionalProperties: false,
}

const TRIAL_OUTPUT = {
  type: 'object',
  required: [
    'verificationStatus', 'matched', 'nct', 'message', 'study', 'studies', 'returned', 'total',
    'dataTimestamp', 'queryTime', 'warnings', 'note',
  ],
  properties: {
    verificationStatus: { type: 'string' },
    matched: { type: 'boolean' },
    nct: { type: 'string' },
    message: { type: 'string' },
    study: {},
    studies: { type: 'array', items: STUDY_RECORD },
    returned: { type: 'integer' },
    total: {},
    dataTimestamp: { type: 'string' },
    queryTime: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  additionalProperties: false,
}

function renderStudy(study) {
  return [
    `### ${study.nctId}｜${study.briefTitle}`,
    `- 正式标题：${study.officialTitle || '未取得'}`,
    `- 疾病/适应症：${study.conditions.join('; ') || '未取得'}`,
    `- 干预：${study.interventions.map(intervention => `${intervention.type}: ${intervention.name}`).join('; ') || '未取得'}`,
    `- 研究类型/阶段：${study.studyType}${study.phases.length > 0 ? `（${study.phases.join(', ')}）` : ''}｜计划入组：${study.enrollment}`,
    `- 招募状态：${study.overallStatus}`,
    `- 申办方：${study.leadSponsor}`,
    `- 地点（国家/地区）：${study.countries.join('、') || '未取得'}`,
    `- 首次发布：${study.studyFirstPostDate || '未取得'}｜最近更新发布：${study.lastUpdatePostDate || '未取得'}`,
    `- 开始/主要终点日期：${study.startDate || '未取得'} / ${study.primaryCompletionDate || '未取得'}`,
    `- 结果状态：${study.resultsStatus}；本次是否读取结果：${study.resultsRead}；关联论文：${study.linkedPublicationsChecked}`,
    `- 官方链接：${study.url || '未取得'}`,
  ].join('\n')
}

function renderTrials(value) {
  const parts = [`试验登记核验状态：${value.verificationStatus}`]
  parts.push(`官方数据时间戳：${value.dataTimestamp || '未取得'}；查询时间：${value.queryTime}`)
  if (value.message !== '') parts.push(value.message)
  if (value.study !== null) {
    parts.push('', '登记卡片：', renderStudy(value.study))
  }
  if (value.studies.length > 0) {
    const totalText = value.total === null ? '官方接口未返回总数' : `共 ${value.total} 条`
    parts.push('', `登记卡片（${totalText}；本次展示前 ${value.returned} 条）：`)
    for (const study of value.studies) parts.push('', renderStudy(study))
  }
  if (value.warnings.length > 0) {
    parts.push('', '提示：')
    for (const warning of value.warnings) parts.push(`- ${warning}`)
  }
  parts.push('', value.note, STANDING_NOTE)
  return [{ type: 'text', text: parts.join('\n') }]
}

/* ------------------------------------------------------------------ */
/* plugin entry                                                       */
/* ------------------------------------------------------------------ */

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null) return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.trunc(value), min), max)
}

/**
 * Register the three lookup tools. Read-only, concurrency-safe HTTP lookups;
 * the registries are effect-scoped, so no manual teardown is needed.
 */
export function apply(ctx, options = {}) {
  const publicTerm = value => {
    const term = typeof value === 'string' ? value.trim() : ''
    return term && options.validateQuery ? options.validateQuery(term) : term
  }
  ctx.tools.register({
    name: 'medical_literature',
    description: [
      '检索公开医学文献（PubMed 主源 + Europe PMC 补充），按 PMID/DOI 去重并逐条核对标识符与出处。',
      '只允许公开通用主题词，不要传患者信息、病历或院内资料。',
      '输入：query（关键词，如疾病/药物/PICO 问题）、pmid、doi 三选一；limit 1–25。',
      '返回：题目、作者、期刊与年份、PMID、DOI、文献类型及判定依据、官方记录链接、全文开放状态与许可、摘要（仅当索引实际提供时）。',
      '用途：核对文献出处、按研究问题筛选文献、为“解读这篇文献”提供可核验的摘要材料。',
      '注意：本工具只读取索引元数据与摘要，不下载全文；“解读”只能基于摘要（标注“基于摘要的解读”），未取得全文不得声称“基于全文的解读”；检索失败与“无匹配记录”会分开表述。',
    ].join(' '),
    parameters: LITERATURE_PARAMETERS,
    output: {
      schema: LITERATURE_OUTPUT,
      render: (_args, value) => renderLiterature(value),
    },
    timeoutMs: 60_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      await options.beforeResearchLookup?.(exec)
      const criteria = {
        query: publicTerm(args.query),
        pmid: typeof args.pmid === 'string' ? args.pmid : '',
        doi: typeof args.doi === 'string' ? args.doi : '',
        limit: clampInt(args.limit, 10, 1, LIT_MAX),
      }
      return searchLiterature(criteria, exec.signal, await options.resolveSettings?.() ?? {})
    },
  })

  ctx.tools.register({
    name: 'clinical_guidelines',
    description: [
      '查询临床指南的官方来源：目录模式返回 WHO、NICE、中国国家卫健委等官方门户的入口、程序化访问状态与许可说明；WHO 模式实时检索 WHO IRIS 官方仓库的指南元数据（标题、出版机构、收录日期、类型）。',
      '本工具只做官方目录与元数据导航，不提供指南正文、版本或推荐意见；具体指南须打开原发布页由医生逐条核对。',
    ].join(' '),
    parameters: GUIDELINE_PARAMETERS,
    output: {
      schema: GUIDELINE_OUTPUT,
      render: (_args, value) => renderGuidelines(value),
    },
    timeoutMs: 45_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const mode = args.mode === 'who' ? 'who' : 'directory'
      const warnings = []
      const base = {
        entries: [],
        whoRecords: [],
        whoTotal: 0,
        whoSearched: '',
        searchedAt: new Date().toISOString(),
        warnings,
      }
      if (mode === 'directory') {
        const { entries, note } = guidelineDirectory()
        return {
          ...base,
          verificationStatus: '仅提供官方目录／未核验具体指南',
          entries,
          note,
        }
      }
      const topic = publicTerm(args.topic)
      if (topic === '') {
        throw new LookupError('WHO 检索模式需要 topic 参数；只查官方入口请用 mode=directory。', 'invalid')
      }
      const limit = clampInt(args.limit, 5, 1, 10)
      let who
      try {
        who = await searchWhoIris(topic, limit, exec.signal)
      } catch (cause) {
        if (cause instanceof LookupError && cause.kind === 'timeout') throw cause
        throw new LookupError(`WHO IRIS 检索失败：${cause.message}（这是接口故障，不是“没有指南”）。可改用 mode=directory 获取官方门户入口。`, cause instanceof LookupError ? cause.kind : 'unavailable')
      }
      if (who.records.length === 0) {
        warnings.push('WHO IRIS 返回 0 条；建议更换英文检索词，或改查各国官方门户目录。')
      }
      return {
        ...base,
        verificationStatus: '已核对官方仓库目录元数据（未读取推荐正文）',
        whoRecords: who.records,
        whoTotal: who.total,
        whoSearched: who.searched,
        note: who.note,
      }
    },
  })

  ctx.tools.register({
    name: 'clinical_trials',
    description: [
      '查询 ClinicalTrials.gov 官方登记：mode=nct 按编号（NCT+8 位数字）核对单条登记；mode=search 按关键词（term/condition/intervention/status）检索登记列表。',
      '返回登记卡片（NCT、标题、疾病、干预、类型/阶段、招募状态、申办方、地点、首次发布/最近更新日期、官方链接）与官方数据时间戳，并分开标注：登记状态、登记站是否标示结果入口、是否已读取结果/核对论文（本工具从不读取结果页）。',
      '登记存在不等于研究已完成、结果有效或适合某位患者；历史状态不代表实时状态。',
    ].join(' '),
    parameters: TRIAL_PARAMETERS,
    output: {
      schema: TRIAL_OUTPUT,
      render: (_args, value) => renderTrials(value),
    },
    timeoutMs: 45_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const mode = args.mode === 'search' ? 'search' : 'nct'
      await options.beforeResearchLookup?.(exec)
      const criteria = mode === 'search' ? {
        term: publicTerm(args.term),
        condition: publicTerm(args.condition),
        intervention: publicTerm(args.intervention),
        status: typeof args.status === 'string' ? args.status.trim() : '',
        limit: clampInt(args.limit, 10, 1, 20),
      } : undefined
      const warnings = []
      const queryTime = new Date().toISOString()
      const timestamp = await dataTimestamp(exec.signal)
      if (timestamp === '') warnings.push('未能取得官方 dataTimestamp（版本接口不可用），登记字段仍来自官方记录。')

      if (mode === 'nct') {
        const nct = (typeof args.nct === 'string' ? args.nct : '').trim().toUpperCase()
        if (!/^NCT\d{8}$/u.test(nct)) {
          throw new LookupError(`"${nct}" 不是有效的 NCT 编号：格式为 NCT 加 8 位数字（如 NCT04280705）。`, 'invalid')
        }
        const result = await lookupNct(nct, exec.signal)
        if (!result.matched) {
          return {
            verificationStatus: '官方查询成功但无匹配',
            matched: false,
            nct,
            message: result.message,
            study: null,
            studies: [],
            returned: 0,
            total: null,
            dataTimestamp: timestamp,
            queryTime,
            warnings,
            note: '无匹配指官方登记中没有该编号，与网络故障不同；请核对编号，或改用 mode=search 按关键词检索。',
          }
        }
        return {
          verificationStatus: '已核对官方登记',
          matched: true,
          nct,
          message: '',
          study: result.study,
          studies: [],
          returned: 1,
          total: 1,
          dataTimestamp: timestamp,
          queryTime,
          warnings,
          note: '登记资料由研究负责方提交，须以官方页面最新状态为准；结果内容与关联论文本次未读取。',
        }
      }

      if (criteria.status !== '' && !STATUSES.includes(criteria.status)) {
        throw new LookupError(`status 必须是注册站支持的状态之一：${STATUSES.join('、')}。`, 'invalid')
      }
      const result = await searchTrials(criteria, exec.signal)
      if (!result.matched) {
        return {
          verificationStatus: '官方查询成功但无匹配',
          matched: false,
          nct: '',
          message: `按 ${JSON.stringify(result.filters)} 查询无匹配记录（这是查询无结果，不是接口故障）。`,
          study: null,
          studies: [],
          returned: 0,
          total: result.total ?? null,
          dataTimestamp: timestamp,
          queryTime,
          warnings,
          note: result.note,
        }
      }
      const total = result.total === null ? null : result.total
      return {
        verificationStatus: `已核对官方登记（仅展示前 ${result.returned} 条）`,
        matched: true,
        nct: '',
        message: '',
        study: null,
        studies: result.studies,
        returned: result.returned,
        total,
        dataTimestamp: timestamp,
        queryTime,
        warnings,
        note: result.note,
      }
    },
  })
}

/**
 * Tool schemas exported for offline verification; the loader ignores extra
 * exports and only uses `name`, `inject`, and `apply`.
 */
export const schemas = {
  literature: { parameters: LITERATURE_PARAMETERS, output: LITERATURE_OUTPUT },
  guidelines: { parameters: GUIDELINE_PARAMETERS, output: GUIDELINE_OUTPUT },
  trials: { parameters: TRIAL_PARAMETERS, output: TRIAL_OUTPUT },
}
