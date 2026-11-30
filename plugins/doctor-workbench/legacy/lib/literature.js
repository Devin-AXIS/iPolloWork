/**
 * Medical literature lookup over PubMed E-utilities and Europe PMC.
 *
 * PubMed is the primary index: it owns the identifier space (PMID), the
 * publication-type vocabulary, and the record of which articles have a PMC
 * deposit. Europe PMC is queried as a supplement because it exposes an
 * open-access flag and a licence string that PubMed does not, which is what
 * lets a caller say "the full text is reusable" rather than guessing.
 *
 * Nothing here downloads article bodies. A record carries identifiers, the
 * abstract when the index publishes one, and links a human can open.
 */

import { LookupError, cleanText, request } from './http.js'

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'
const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest'

/**
 * NCBI usage-policy identification. Contact details are supplied at runtime;
 * the package must never ship a fictitious contact or an API key.
 */
const NCBI_TOOL = 'doctor-workbench'

/** Attach the NCBI-required tool/email identification to an E-utilities URL. */
function ncbiIdentity(url, settings = {}) {
  url.searchParams.set('tool', NCBI_TOOL)
  if (settings.email) url.searchParams.set('email', settings.email)
  if (settings.apiKey) url.searchParams.set('api_key', settings.apiKey)
  return url
}

/** Default number of records one search returns. */
export const DEFAULT_LIMIT = 10

/** Upper bound on records one search returns, so one call stays bounded. */
export const MAX_LIMIT = 25

/** PubTypes that indicate a synthesized evidence product rather than a study. */
const REVIEW_TYPES = new Set([
  'Meta-Analysis',
  'Systematic Review',
  'Review',
  'Practice Guideline',
  'Guideline',
  'Consensus Development Conference',
  'Consensus Development Conference, NIH',
])

/** PubTypes that indicate a prospective experiment in humans. */
const TRIAL_TYPES = new Set([
  'Randomized Controlled Trial',
  'Clinical Trial',
  'Clinical Trial, Phase I',
  'Clinical Trial, Phase II',
  'Clinical Trial, Phase III',
  'Clinical Trial, Phase IV',
  'Controlled Clinical Trial',
])

/**
 * Classify the study design from the publication types the index assigns.
 * Publication types are an objective indexer judgement; the title and abstract
 * are not, so this never infers a design from prose.
 *
 * @param {readonly string[]} pubTypes - PubMed or Europe PMC publication types.
 * @returns {string} a description of the evidence this record represents.
 */
function describeDesign(pubTypes) {
  const known = pubTypes.filter(type => REVIEW_TYPES.has(type) || TRIAL_TYPES.has(type))
  if (known.length > 0) return known.join('; ')
  if (pubTypes.includes('Observational Study')) return 'Observational Study'
  if (pubTypes.includes('Case Reports')) return 'Case Reports'
  if (pubTypes.length === 0) return 'Publication type not indexed'
  return pubTypes.join('; ')
}

/**
 * Read the identifier list from a PubMed ESearch response.
 *
 * @param {unknown} payload - decoded ESarch JSON.
 * @param {string} service - service name for failure text.
 * @returns {{ ids: string[], total: number }} matching PMIDs and the reported total.
 */
function readSearchIds(payload, service) {
  const result = payload?.esearchresult
  if (result === undefined || result === null) {
    throw new LookupError(`${service} returned a response without a search result.`, 'unavailable', { service })
  }
  if (result.ERROR !== undefined) {
    throw new LookupError(`${service} rejected the query: ${String(result.ERROR)}`, 'invalid', { service })
  }
  if (!Array.isArray(result.idlist) || !/^\d+$/u.test(String(result.count ?? ''))) {
    throw new LookupError(`${service} returned an incomplete search result.`, 'unavailable', { service })
  }
  const ids = result.idlist.filter(id => typeof id === 'string' && /^\d+$/u.test(id))
  return { ids, total: Number(result.count) }
}

/**
 * Project one PubMed ESummary record into the tool's record shape.
 *
 * @param {string} pmid - the identifier the record was requested under.
 * @param {Record<string, any>} summary - the ESummary record.
 * @param {string} abstract - the abstract text, empty when absent.
 * @returns {object} one literature record.
 */
function projectPubmed(pmid, summary, abstract) {
  const articleIds = Array.isArray(summary.articleids) ? summary.articleids : []
  const findId = type => articleIds.find(entry => entry?.idtype === type)?.value
  const pmcId = findId('pmc')
  const pubTypes = Array.isArray(summary.pubtype) ? summary.pubtype : []
  const authors = Array.isArray(summary.authors) ? summary.authors.map(author => author?.name).filter(Boolean) : []
  return {
    pmid,
    doi: findId('doi') ?? '',
    pmcId: pmcId ?? '',
    title: cleanText(summary.title) || '(title not indexed)',
    authors,
    journal: summary.fulljournalname || summary.source || '',
    journalAbbreviation: summary.source || '',
    publicationDate: summary.pubdate ?? '',
    onlinePublicationDate: summary.epubdate ?? '',
    issuePublicationDate: summary.volume && summary.issue ? summary.pubdate ?? '' : '',
    year: (summary.pubdate ?? '').slice(0, 4),
    volume: summary.volume ?? '',
    issue: summary.issue ?? '',
    pages: summary.pages ?? '',
    pubTypes,
    design: describeDesign(pubTypes),
    abstract,
    ...(abstract ? { abstractSource: 'PubMed', abstractUrl: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` } : {}),
    hasAbstract: abstract.length > 0,
    pubmedUrl: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    europePmcUrl: '',
    pmcUrl: pmcId === '' ? '' : `https://www.ncbi.nlm.nih.gov/pmc/articles/${pmcId}/`,
    doiUrl: findId('doi') === undefined ? '' : `https://doi.org/${findId('doi')}`,
    fullTextStatus: pmcId === '' ? 'No PMC deposit indexed' : 'PMC deposit indexed; open the PMC page to check the licence',
    licence: '',
    sources: ['PubMed'],
  }
}

/**
 * Project one Europe PMC core record into the tool's record shape.
 *
 * @param {Record<string, any>} record - a Europe PMC `core` result.
 * @returns {object} one literature record.
 */
function projectEpmc(record) {
  const isOpenAccess = record.isOpenAccess === 'Y'
  const inPmc = record.inPMC === 'Y'
  const licence = typeof record.license === 'string' ? record.license : ''
  const pubTypes = Array.isArray(record.pubTypeList?.pubType) ? record.pubTypeList.pubType : []
  const pmid = typeof record.pmid === 'string' ? record.pmid : ''
  const pmcid = typeof record.pmcid === 'string' ? record.pmcid : ''
  const doi = typeof record.doi === 'string' ? record.doi : ''
  const abstract = cleanText(record.abstractText)
  const europePmcUrl = record.source && record.id ? `https://europepmc.org/article/${encodeURIComponent(record.source)}/${encodeURIComponent(record.id)}` : ''
  let fullTextStatus
  if (inPmc && isOpenAccess) {
    fullTextStatus = licence === ''
      ? 'Open access in PMC; licence not stated by the index'
      : `Open access in PMC; licence stated as ${licence}`
  } else if (inPmc) {
    fullTextStatus = 'In PMC without an open-access flag; reuse is not established'
  } else {
    fullTextStatus = 'No PMC full text indexed'
  }
  return {
    pmid,
    doi,
    pmcId: pmcid,
    title: cleanText(record.title) || '(title not indexed)',
    authors: typeof record.authorString === 'string'
      ? record.authorString.split(',').map(name => name.trim()).filter(Boolean)
      : [],
    journal: record.journalInfo?.journal?.title ?? '',
    journalAbbreviation: record.journalInfo?.journal?.medlineAbbreviation ?? '',
    publicationDate: record.firstPublicationDate ?? String(record.pubYear ?? ''),
    onlinePublicationDate: record.journalInfo?.electronicPublicationDate ?? '',
    issuePublicationDate: record.journalInfo?.printPublicationDate ?? '',
    year: String(record.pubYear ?? ''),
    volume: record.journalInfo?.volume ?? '',
    issue: record.journalInfo?.issue ?? '',
    pages: record.pageInfo ?? '',
    pubTypes,
    design: describeDesign(pubTypes),
    abstract,
    ...(abstract ? { abstractSource: 'Europe PMC', ...(europePmcUrl ? { abstractUrl: europePmcUrl } : {}) } : {}),
    hasAbstract: abstract.length > 0,
    pubmedUrl: pmid === '' ? '' : `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    europePmcUrl,
    pmcUrl: pmcid === '' ? '' : `https://www.ncbi.nlm.nih.gov/pmc/articles/${pmcid}/`,
    doiUrl: doi === '' ? '' : `https://doi.org/${doi}`,
    fullTextStatus,
    licence,
    sources: ['Europe PMC'],
  }
}

/**
 * Merge indexed evidence for the same identity, keeping the first abstract and its actual provider.
 * PubMed keeps its identity and identifiers; Europe PMC contributes the
 * open-access and licence facts it alone publishes.
 *
 * @param {object} pubmedRecord - the record keyed by PMID.
 * @param {object} epmcRecord - a record with a matching PMID or DOI.
 * @returns {object} the merged record.
 */
function mergeRecords(pubmedRecord, epmcRecord) {
  return {
    ...pubmedRecord,
    authors: pubmedRecord.authors.length ? pubmedRecord.authors : epmcRecord.authors,
    abstract: pubmedRecord.abstract === '' && epmcRecord.abstract !== ''
      ? epmcRecord.abstract
      : pubmedRecord.abstract,
    ...(pubmedRecord.abstractSource || epmcRecord.abstractSource ? { abstractSource: pubmedRecord.abstractSource || epmcRecord.abstractSource } : {}),
    ...(pubmedRecord.abstractUrl || !pubmedRecord.abstract && epmcRecord.abstractUrl ? { abstractUrl: pubmedRecord.abstractUrl || epmcRecord.abstractUrl } : {}),
    hasAbstract: pubmedRecord.hasAbstract || epmcRecord.hasAbstract,
    pmcId: pubmedRecord.pmcId === '' ? epmcRecord.pmcId : pubmedRecord.pmcId,
    pmcUrl: pubmedRecord.pmcUrl === '' ? epmcRecord.pmcUrl : pubmedRecord.pmcUrl,
    doi: pubmedRecord.doi === '' ? epmcRecord.doi : pubmedRecord.doi,
    doiUrl: pubmedRecord.doiUrl === '' ? epmcRecord.doiUrl : pubmedRecord.doiUrl,
    onlinePublicationDate: pubmedRecord.onlinePublicationDate || epmcRecord.onlinePublicationDate,
    issuePublicationDate: pubmedRecord.issuePublicationDate || epmcRecord.issuePublicationDate,
    pubmedUrl: pubmedRecord.pubmedUrl || epmcRecord.pubmedUrl,
    pmid: pubmedRecord.pmid || epmcRecord.pmid,
    europePmcUrl: pubmedRecord.europePmcUrl || epmcRecord.europePmcUrl,
    fullTextStatus: epmcRecord.fullTextStatus.includes('Open access')
      ? epmcRecord.fullTextStatus
      : pubmedRecord.fullTextStatus,
    licence: epmcRecord.licence,
    sources: [...new Set([...pubmedRecord.sources, ...epmcRecord.sources])],
  }
}

/**
 * Collect the PMIDs a query matches.
 *
 * @param {{ query: string, pmid: string, doi: string }} criteria - search terms.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<{ ids: string[], total: number, translated: string }>}
 */
async function searchPubmedIds(criteria, signal, settings) {
  let term
  if (criteria.pmid !== '') term = `${criteria.pmid}[uid]`
  else if (criteria.doi !== '') term = `${criteria.doi}[doi]`
  else term = criteria.pubmedQuery ?? criteria.query

  const url = ncbiIdentity(new URL(`${EUTILS}/esearch.fcgi`), settings)
  url.searchParams.set('db', 'pubmed')
  url.searchParams.set('term', term)
  url.searchParams.set('retmax', String(criteria.limit))
  url.searchParams.set('retmode', 'json')
  url.searchParams.set('sort', 'relevance')
  const payload = await request(url.href, { service: 'PubMed ESearch', signal })
  const { ids, total } = readSearchIds(payload, 'PubMed ESearch')
  const translated = typeof payload?.esearchresult?.querytranslation === 'string'
    ? payload.esearchresult.querytranslation
    : ''
  return { ids, total, translated }
}

/**
 * Fetch ESummary records for a batch of PMIDs.
 *
 * @param {readonly string[]} pmids - identifiers to read.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<Record<string, any>>} records keyed by PMID.
 */
async function fetchPubmedSummaries(pmids, signal, settings) {
  const url = ncbiIdentity(new URL(`${EUTILS}/esummary.fcgi`), settings)
  url.searchParams.set('db', 'pubmed')
  url.searchParams.set('id', pmids.join(','))
  url.searchParams.set('retmode', 'json')
  const payload = await request(url.href, { service: 'PubMed ESummary', signal })
  const result = payload?.result
  if (result === undefined || result === null) {
    throw new LookupError('PubMed ESummary returned no result object.', 'unavailable', { service: 'PubMed ESummary' })
  }
  const records = {}
  for (const pmid of pmids) {
    const record = result[pmid]
    if (record !== undefined && record !== null && record.error === undefined) records[pmid] = record
  }
  return records
}

/**
 * Fetch abstracts for a batch of PMIDs through EFetch.
 *
 * Each abstract is captured under the PMID that precedes it, so a record with
 * no `<Abstract>` element reports an absent abstract instead of borrowing its
 * neighbour's text.
 *
 * @param {readonly string[]} pmids - identifiers to read.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<Map<string, string>>} abstract text keyed by PMID.
 */
async function fetchPubmedAbstracts(pmids, signal, settings) {
  const url = ncbiIdentity(new URL(`${EUTILS}/efetch.fcgi`), settings)
  url.searchParams.set('db', 'pubmed')
  url.searchParams.set('id', pmids.join(','))
  url.searchParams.set('rettype', 'abstract')
  url.searchParams.set('retmode', 'xml')
  const xml = await request(url.href, { service: 'PubMed EFetch', signal, as: 'text' })

  const abstracts = new Map()
  const articles = xml.split(/<PubmedArticle>/u).slice(1)
  const pmidPattern = /<PMID[^>]*>(\d+)<\/PMID>/u
  const abstractPattern = /<Abstract>([\s\S]*?)<\/Abstract>/u
  for (const article of articles) {
    const pmid = pmidPattern.exec(article)?.[1]
    if (pmid === undefined) continue
    const block = abstractPattern.exec(article)?.[1]
    if (block === undefined) {
      abstracts.set(pmid, '')
      continue
    }
    const parts = [...block.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/gu)]
      .map(([, attributes, body]) => {
        const label = /Label="([^"]*)"/u.exec(attributes)?.[1]
        const text = cleanText(body)
        if (text === '') return ''
        return label === undefined || label === '' ? text : `${label}: ${text}`
      })
      .filter(Boolean)
    abstracts.set(pmid, parts.join(' '))
  }
  if (!abstracts.size) throw new LookupError('PubMed EFetch did not return article XML for the requested identifiers.', 'unavailable', { service: 'PubMed EFetch' })
  return abstracts
}

function failureKind(cause) {
  return cause instanceof LookupError ? cause.kind : 'unavailable'
}

/** Retry only the failed endpoint; keep upstream rate-limit and cancellation handling intact. */
async function readStage(trace, stage, signal, operation) {
  const steps = trace.steps ??= []
  for (let attempt = 1; attempt <= 2; attempt++) {
    signal?.throwIfAborted()
    try {
      const result = await operation()
      steps.push({ stage, attempt, status: 'ok' })
      return result
    } catch (cause) {
      signal?.throwIfAborted()
      const status = failureKind(cause)
      steps.push({ stage, attempt, status })
      const transient = status === 'timeout' || status === 'unavailable' &&
        (cause?.status === undefined || cause.status === 408 || cause.status >= 500)
      if (!transient || attempt === 2) throw cause
    }
  }
}

/**
 * Query Europe PMC for the same criteria.
 *
 * @param {{ query: string, pmid: string, doi: string }} criteria - search terms.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<object[]>} projected records.
 */
async function searchEpmc(criteria, signal) {
  let query
  if (criteria.pmid !== '') query = `EXT_ID:${criteria.pmid} AND SRC:MED`
  else if (criteria.doi !== '') query = `DOI:"${criteria.doi}"`
  else query = criteria.epmcQuery ?? criteria.query

  const url = new URL(`${EPMC}/search`)
  url.searchParams.set('query', query)
  url.searchParams.set('format', 'json')
  url.searchParams.set('pageSize', String(criteria.limit))
  url.searchParams.set('resultType', 'core')
  const payload = await request(url.href, { service: 'Europe PMC', signal, timeoutMs: 12_000 })
  const results = payload?.resultList?.result
  if (!Number.isSafeInteger(payload?.hitCount) || payload.hitCount < 0 || !Array.isArray(results)) {
    throw new LookupError('Europe PMC returned an incomplete search result.', 'unavailable', { service: 'Europe PMC' })
  }
  return { query, total: payload.hitCount, records: results
    .filter(record => record !== null && typeof record === 'object')
    .map(projectEpmc) }
}

/**
 * Search medical literature across PubMed and Europe PMC.
 *
 * PubMed is queried first and owns record identity. Europe PMC then contributes
 * open-access and licence facts for records that resolve to the same PMID or
 * DOI, and contributes its own records when PubMed returned none. A failure of
 * either service is reported in `warnings`; it never becomes an empty result.
 *
 * @param {object} criteria
 * @param {string} [criteria.query] - free-text query.
 * @param {string} [criteria.pmid] - exact PMID.
 * @param {string} [criteria.doi] - exact DOI.
 * @param {number} [criteria.limit] - records to return.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<object>} records, totals, source status, and warnings.
 */
export async function searchLiterature(criteria, signal, settings = {}) {
  const query = (criteria.query ?? '').trim()
  const pmid = (criteria.pmid ?? '').trim()
  const doi = (criteria.doi ?? '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, '')
  const limit = Math.min(Math.max(Math.trunc(criteria.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1), MAX_LIMIT)

  const selected = [query !== '', pmid !== '', doi !== ''].filter(Boolean).length
  if (selected === 0) {
    throw new LookupError(
      'Provide one search criterion: a free-text query, a PMID, or a DOI.',
      'invalid',
    )
  }
  if (selected > 1) {
    throw new LookupError(
      'Provide only one criterion at a time: a query, a PMID, or a DOI.',
      'invalid',
    )
  }
  if (pmid !== '' && !/^\d{1,9}$/u.test(pmid)) {
    throw new LookupError(`"${pmid}" is not a valid PMID: a PMID is 1 to 9 digits.`, 'invalid')
  }
  if (doi !== '' && !/^10\.\d{4,9}\/\S+$/u.test(doi)) {
    throw new LookupError(`"${doi}" is not a valid DOI: a DOI looks like 10.1234/example.`, 'invalid')
  }

  const publicationWindow = query && criteria.from && criteria.to
  const searchCriteria = { query, pmid, doi, limit,
    ...(publicationWindow ? {
      pubmedQuery: `(${query}) AND ("${criteria.from.replaceAll('-', '/')}"[dp] : "${criteria.to.replaceAll('-', '/')}"[dp])`,
      epmcQuery: `(${query}) AND FIRST_PDATE:[${criteria.from} TO ${criteria.to}]`,
    } : {}),
  }
  const warnings = []
  if (!settings.email) warnings.push('NCBI contact email is not configured; configure a real contact for this application.')
  const searchedAt = new Date().toISOString()
  const trace = {
    criterion: pmid ? 'pmid' : doi ? 'doi' : 'query', query: pmid || doi || query, limit, searchedAt,
    services: [
      { name: 'PubMed', query: pmid ? `${pmid}[uid]` : doi ? `${doi}[doi]` : searchCriteria.pubmedQuery ?? query, status: 'not-run' },
      { name: 'Europe PMC', query: pmid ? `EXT_ID:${pmid} AND SRC:MED` : doi ? `DOI:"${doi}"` : searchCriteria.epmcQuery ?? query, status: 'not-run' },
    ],
  }
  const [pubmedTrace, epmcTrace] = trace.services
  let pubmedRecords = []
  let pubmedTotal = 0
  let epmcTotal = 0
  let queryTranslation = ''
  let pubmedOk = false
  let epmcRecords = []
  let epmcOk = false
  let pubmedPartial = false

  async function readPubmed() {
    try {
      const { ids, total, translated } = await readStage(pubmedTrace, 'ESearch', signal, () => searchPubmedIds(searchCriteria, signal, settings))
      pubmedTotal = total
      queryTranslation = translated
      pubmedTrace.hitCount = total
      if (translated) pubmedTrace.translated = translated
      if (ids.length > 0) {
        const summaries = await readStage(pubmedTrace, 'ESummary', signal, async () => {
          const result = await fetchPubmedSummaries(ids, signal, settings)
          if (!Object.keys(result).length) throw new LookupError('PubMed returned matching IDs but no details.', 'unavailable', { service: 'PubMed ESummary' })
          return result
        })
        let abstracts = new Map()
        try {
          abstracts = await readStage(pubmedTrace, 'EFetch', signal, () => fetchPubmedAbstracts(Object.keys(summaries), signal, settings))
        } catch (cause) {
          if (signal?.aborted === true) throw cause
          pubmedPartial = true
          warnings.push(`PubMed abstracts are unavailable: ${cause.message} Records below carry identifiers and metadata only.`)
        }
        pubmedRecords = Object.keys(summaries).map(key =>
          projectPubmed(key, summaries[key], abstracts.get(key) ?? ''))
        const missing = ids.filter(id => summaries[id] === undefined)
        if (missing.length > 0) {
          pubmedPartial = true
          warnings.push(`PubMed did not return detail records for PMID ${missing.join(', ')}; they are omitted.`)
        }
      }
      pubmedOk = true
      pubmedTrace.status = pubmedPartial ? 'partial' : 'ok'
      pubmedTrace.returned = pubmedRecords.length
      pubmedTrace.abstracts = pubmedRecords.filter(record => record.hasAbstract).length
    } catch (cause) {
      if (signal?.aborted === true) throw cause
      pubmedTrace.status = failureKind(cause)
      warnings.push(`PubMed is unavailable: ${cause.message}`)
    }
  }

  async function readEuropePmc() {
    try {
      const found = await readStage(epmcTrace, 'Search', signal, () => searchEpmc(searchCriteria, signal))
      epmcRecords = found.records
      epmcTotal = found.total
      epmcTrace.hitCount = found.total
      epmcTrace.returned = found.records.length
      epmcTrace.abstracts = found.records.filter(record => record.hasAbstract).length
      epmcTrace.status = 'ok'
      epmcOk = true
    } catch (cause) {
      if (signal?.aborted === true) throw cause
      epmcTrace.status = failureKind(cause)
      warnings.push(`Europe PMC is unavailable: ${cause.message}`)
    }
  }

  await Promise.all([readPubmed(), readEuropePmc()])

  if (!pubmedOk && !epmcOk) {
    const error = new LookupError(
      `Neither PubMed nor Europe PMC answered, so no literature could be checked. ${warnings.join(' ')}`,
      'unavailable',
      { service: 'PubMed, Europe PMC' },
    )
    error.searchTrace = trace
    throw error
  }

  // Merge Europe PMC facts into PubMed-owned records by PMID, then DOI.
  const byIdentifier = new Map()
  const all = new Set()
  for (const candidate of [...pubmedRecords, ...epmcRecords]) {
    const keys = [candidate.pmid && `pmid:${candidate.pmid}`, candidate.doi && `doi:${candidate.doi.toLowerCase()}`].filter(Boolean)
    const matches = [...new Set(keys.map(id => byIdentifier.get(id)).filter(Boolean))]
    const target = matches[0] ?? candidate
    if (target !== candidate) Object.assign(target, mergeRecords(target, candidate))
    for (const duplicate of matches.slice(1)) {
      Object.assign(target, mergeRecords(target, duplicate))
      all.delete(duplicate)
      for (const [id, record] of byIdentifier) if (record === duplicate) byIdentifier.set(id, target)
    }
    all.add(target)
    for (const id of keys) byIdentifier.set(id, target)
  }
  const records = [...all].slice(0, limit).map(record => {
    const authorCount = record.authors.length
    return {
      ...record,
      authors: record.authors.slice(0, 8),
      authorCount,
    }
  })

  const sources = []
  if (pubmedOk) sources.push('PubMed')
  if (epmcOk) sources.push('Europe PMC')

  for (const record of records) {
    if (!record.hasAbstract) {
      warnings.push(`PMID ${record.pmid || '(none)'} has no abstract in the indexes; only identifiers and metadata were returned for it.`)
    }
  }

  return {
    records,
    total: pubmedOk ? pubmedTotal : epmcTotal,
    totalSource: pubmedOk ? 'PubMed' : 'Europe PMC',
    returned: records.length,
    sources,
    queryTranslation,
    searchedAt,
    searchTrace: trace,
    warnings: [...new Set(warnings)],
    note: 'Identifiers and abstracts come from the indexes. Read the linked article for methods, results, and limitations before relying on any statement about it.',
  }
}
