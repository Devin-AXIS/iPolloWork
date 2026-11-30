/**
 * ClinicalTrials.gov registry lookup over the API v2.
 *
 * Registration data is submitted by study teams; a registration proves a
 * record exists, not that the study completed, was published, worked, or
 * suits a patient. This module therefore keeps three facts separate:
 * registration status, whether results are posted on the registry, and
 * whether any linked paper was read (never, here). Result pages are never
 * downloaded or analysed.
 */

import { LookupError, request } from './http.js'

const CTG = 'https://clinicaltrials.gov/api/v2'
const STUDY_URL = 'https://clinicaltrials.gov/study/'

/** Overall-status values the registry filter accepts. */
export const STATUSES = [
  'RECRUITING',
  'NOT_YET_RECRUITING',
  'ACTIVE_NOT_RECRUITING',
  'COMPLETED',
  'ENROLLING_BY_INVITATION',
  'TERMINATED',
  'WITHDRAWN',
  'UNKNOWN',
  'SUSPENDED',
  'APPROVED_FOR_MARKETING',
]

/** Render a `{ date, type }` struct as "YYYY-MM-DD (TYPE)". */
function renderDate(struct) {
  const date = struct?.date
  const type = struct?.type
  if (typeof date !== 'string') return ''
  return typeof type === 'string' ? `${date} (${type})` : date
}

/** First string of a nested field, or ''. */
function firstText(value) {
  return typeof value === 'string' ? value : ''
}

/**
 * Project one study record from the registry payload.
 *
 * @param {unknown} study - one study object from API v2.
 * @returns {object} the registration card.
 */
function projectStudy(study) {
  const protocol = study?.protocolSection ?? {}
  const identification = protocol.identificationModule ?? {}
  const status = protocol.statusModule ?? {}
  const design = protocol.designModule ?? {}
  const sponsor = protocol.sponsorCollaboratorsModule?.leadSponsor ?? {}
  const conditions = (protocol.conditionsModule?.conditions ?? [])
    .filter(condition => typeof condition === 'string')
  const interventions = (protocol.armsInterventionsModule?.interventions ?? [])
    .map(intervention => ({
      type: firstText(intervention?.type),
      name: firstText(intervention?.name),
    }))
    .filter(intervention => intervention.name !== '')
  const locations = (protocol.contactsLocationsModule?.locations ?? [])
    .map(location => firstText(location.country))
    .filter(Boolean)

  const nctId = firstText(identification.nctId)
  return {
    nctId,
    briefTitle: firstText(identification.briefTitle) || '(title not indexed)',
    officialTitle: firstText(identification.officialTitle),
    conditions,
    interventions,
    studyType: firstText(design.studyType) || '未取得',
    phases: Array.isArray(design.phases) ? design.phases : [],
    enrollment: design.enrollmentInfo?.count === undefined
      ? '未取得'
      : `${String(design.enrollmentInfo.count)} (${firstText(design.enrollmentInfo.type) || 'type unknown'})`,
    overallStatus: firstText(status.overallStatus) || '未取得',
    startDate: renderDate(status.startDateStruct),
    primaryCompletionDate: renderDate(status.primaryCompletionDateStruct),
    studyFirstPostDate: renderDate(status.studyFirstPostDateStruct),
    lastUpdatePostDate: renderDate(status.lastUpdatePostDateStruct),
    leadSponsor: firstText(sponsor.name) || '未取得',
    countries: [...new Set(locations)].slice(0, 12),
    hasResults: study?.hasResults === true,
    resultsStatus: study?.hasResults === true
      ? '登记站标示有结果入口（本次未读取结果内容）'
      : '登记站未标示已发布结果',
    resultsRead: '未实际读取结果页',
    linkedPublicationsChecked: '未核对关联论文',
    url: nctId === '' ? '' : `${STUDY_URL}${nctId}`,
  }
}

/**
 * Read the registry's data timestamp once per call.
 *
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<string>} the official `dataTimestamp`, or ''.
 */
export async function dataTimestamp(signal) {
  try {
    const version = await request(`${CTG}/version`, { service: 'ClinicalTrials.gov', signal })
    return typeof version?.dataTimestamp === 'string' ? version.dataTimestamp : ''
  } catch {
    return ''
  }
}

/**
 * Look up one study by NCT number.
 *
 * @param {string} nct - NCT number, "NCT" plus 8 digits.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<object>} matched / not-matched card.
 */
export async function lookupNct(nct, signal) {
  const payload = await request(`${CTG}/studies/${encodeURIComponent(nct)}`, {
    service: 'ClinicalTrials.gov',
    signal,
    accept404: true,
  })
  if (payload === null) {
    return { matched: false, nct, message: `官方查询无匹配：ClinicalTrials.gov 中没有登记编号 ${nct} 的记录。这与网络故障无关。` }
  }
  return { matched: true, study: projectStudy(payload), nct }
}

/**
 * Search the registry by term and optional condition, intervention, and
 * overall-status filters. The API reports no grand total unless asked;
 * `countTotal=true` is requested, and the result states its coverage.
 *
 * @param {object} criteria
 * @param {string} [criteria.term] - free-text term.
 * @param {string} [criteria.condition] - condition filter.
 * @param {string} [criteria.intervention] - intervention filter.
 * @param {string} [criteria.status] - overall status filter.
 * @param {number} [criteria.limit] - records to return.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<object>} matched studies and the reported total.
 */
export async function searchTrials(criteria, signal) {
  const term = typeof criteria.term === 'string' ? criteria.term.trim() : ''
  const condition = typeof criteria.condition === 'string' ? criteria.condition.trim() : ''
  const intervention = typeof criteria.intervention === 'string' ? criteria.intervention.trim() : ''
  const status = typeof criteria.status === 'string' ? criteria.status.trim() : ''
  const limit = criteria.limit ?? 10
  const url = new URL(`${CTG}/studies`)
  const terms = []
  if (term !== '') terms.push(['query.term', term])
  if (condition !== '') terms.push(['query.cond', condition])
  if (intervention !== '') terms.push(['query.intr', intervention])
  if (status !== '') terms.push(['filter.overallStatus', status])
  if (terms.length === 0) {
    throw new LookupError('Provide a term, condition, or intervention to search the trial registry.', 'invalid')
  }
  for (const [key, value] of terms) url.searchParams.set(key, value)
  url.searchParams.set('pageSize', String(limit))
  url.searchParams.set('countTotal', 'true')
  const payload = await request(url.href, { service: 'ClinicalTrials.gov', signal })
  const studies = Array.isArray(payload?.studies) ? payload.studies : []
  const total = Number.parseInt(payload?.totalCount ?? '', 10)
  return {
    matched: studies.length > 0,
    studies: studies.map(projectStudy),
    returned: studies.length,
    total: Number.isFinite(total) ? total : null,
    filters: { term, condition, intervention, status },
    note: '登记资料由研究负责方提交；登记存在不等于研究已完成、结果已发表、干预有效或适合某位患者。关键词结果只是候选列表，不等于全部相关试验。',
  }
}
