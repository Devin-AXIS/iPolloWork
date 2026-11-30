/**
 * Clinical guideline navigation: an official-portal directory plus a live
 * WHO IRIS metadata search.
 *
 * This module follows the navigation skill's boundary exactly: the directory
 * lists official entry points with their access and licensing notes, and the
 * WHO search returns only metadata the IRIS repository actually published
 * (title, publisher, issue date, type, subject, handle). It never invents
 * guideline titles, versions, dates, or recommendation content, and it never
 * claims a recommendation was read. When a portal blocks programmatic access,
 * the entry says so instead of pretending it was checked.
 */

import { LookupError, request } from './http.js'

const IRIS_SEARCH = 'https://iris.who.int/server/api/discover/search/objects'

/**
 * Curated official guideline portals. `programmaticProbe` records what a
 * server-side request from the developer machine observed on 2026-11-19
 * (Asia/Shanghai); a 403/412/406 against a bot does not mean a browser
 * cannot open the page, so the note says which case applies.
 */
const DIRECTORY = [
  {
    name: 'WHO Guidelines (世界卫生组织指南目录)',
    region: '全球',
    url: 'https://www.who.int/publications/who-guidelines',
    programmaticProbe: 'HTTP 200 (2026-11-19 实测)',
    accessNote: '官方目录页可访问；本工具可通过 WHO IRIS 检索其已收录文档的元数据。目录中可能包含计划中的指南，须以条目发布状态为准。',
    licenceNote: 'WHO 材料商业复用、改编及第三方图表按 WHO 版权与许可政策处理；未获授权不建立全文库。',
  },
  {
    name: 'NICE Guidance (英国国家健康与临床优化研究所)',
    region: '英国',
    url: 'https://www.nice.org.uk/guidance',
    programmaticProbe: 'HTTP 403（反爬拦截；浏览器可正常访问，程序化接入被拒）',
    accessNote: '仅提供网页入口，本工具不抓取 NICE 页面。',
    licenceNote: '程序化接入或 AI 复用须先按 NICE syndication API 与许可说明申请授权；公开网页可访问不等于取得复用许可。',
  },
  {
    name: '中国国家卫生健康委员会',
    region: '中国',
    url: 'https://www.nhc.gov.cn/',
    programmaticProbe: 'HTTP 412（服务器端程序化请求被拦截；浏览器访问为准）',
    accessNote: '按主题检索正式发布的诊疗规范、指导文件；须逐条核对发文机构与发布日期。',
    licenceNote: '以原发布机构页面为准；未获授权不转载正文。',
  },
  {
    name: 'USPSTF (美国预防服务工作组)',
    region: '美国',
    url: 'https://www.uspreventiveservicestaskforce.org/uspstf/topic_search_results?topic_status=P',
    programmaticProbe: 'HTTP 200 (2026-11-19 实测)',
    accessNote: '按主题检索建议声明，核对发布日期与状态。',
    licenceNote: '复用与转载按其网站版权说明处理。',
  },
  {
    name: 'SIGN (苏格兰院际指南网络)',
    region: '苏格兰',
    url: 'https://www.sign.ac.uk/our-guidelines/',
    programmaticProbe: 'HTTP 301（跳转，需跟进跳转后页面）',
    accessNote: '仅提供入口；以最终页面内容为准。',
    licenceNote: '按 SIGN 版权说明处理。',
  },
  {
    name: 'ESC Clinical Practice Guidelines (欧洲心脏病学会)',
    region: '欧洲',
    url: 'https://www.escardio.org/Guidelines',
    programmaticProbe: 'HTTP 200 (2026-11-19 实测)',
    accessNote: '按主题检索指南，核对版本与更新日期。',
    licenceNote: '按 ESC 版权说明处理。',
  },
  {
    name: 'GOLD (慢性阻塞性肺疾病全球倡议)',
    region: '全球',
    url: 'https://goldcopd.org/',
    programmaticProbe: 'HTTP 200 (2026-11-19 实测)',
    accessNote: '每年发布 GOLD 报告，须核对当年版本。',
    licenceNote: '按 GOLD 网站版权说明处理。',
  },
  {
    name: 'IDSA Practice Guidelines (美国感染病学会)',
    region: '美国',
    url: 'https://www.idsociety.org/practice-guideline/practice-guidelines/',
    programmaticProbe: 'HTTP 200 (2026-11-19 实测)',
    accessNote: '按主题检索实践指南，核对发布状态与更新。',
    licenceNote: '按 IDSA 版权说明处理。',
  },
]

/** Read one metadata field from a WHO IRIS DSpace object. */
function readField(metadata, key) {
  const values = metadata?.[key]
  if (!Array.isArray(values)) return undefined
  const texts = values.map(entry => typeof entry?.value === 'string' ? entry.value.trim() : '').filter(Boolean)
  return texts.length === 0 ? undefined : texts.join('; ')
}

/**
 * Live-search WHO IRIS for documents whose metadata mentions the topic.
 * Only indexed metadata is returned; recommendation content is never read.
 *
 * @param {string} topic - free-text topic.
 * @param {number} limit - records to return (1..10).
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<object>} matched documents plus the reported total.
 */
export async function searchWhoIris(topic, limit, signal) {
  const url = new URL(IRIS_SEARCH)
  url.searchParams.set('query', topic)
  url.searchParams.set('size', String(limit))
  url.searchParams.set('dsoType', 'item')
  const payload = await request(url.href, { service: 'WHO IRIS', signal })
  const objects = payload?._embedded?.searchResult?._embedded?.objects
  const total = Number.parseInt(payload?._embedded?.searchResult?.page?.totalElements ?? '0', 10)
  const records = []
  if (Array.isArray(objects)) {
    for (const object of objects) {
      const item = object?._embedded?.indexableObject ?? {}
      const metadata = item.metadata ?? {}
      const issued = readField(metadata, 'dc.date.issued')
      records.push({
        title: typeof item.name === 'string' ? item.name : '(title not indexed)',
        publisher: readField(metadata, 'dc.publisher') ?? '未确认',
        type: readField(metadata, 'dc.type') ?? '未确认',
        issueDate: issued ?? '未确认',
        subjects: (metadata?.['dc.subject'] ?? []).map(entry => entry?.value).filter(value => typeof value === 'string').slice(0, 6),
        handle: typeof item.handle === 'string' ? `https://iris.who.int/handle/${item.handle}` : '',
      })
    }
  }
  return {
    records,
    total: Number.isFinite(total) ? total : records.length,
    searched: topic,
    note: 'WHO IRIS 检索只返回官方仓库已收录的元数据（标题、出版机构、收录日期、类型、主题）。版本状态与推荐意见一律未读取，需打开原文页逐条核对。',
  }
}

/**
 * Return the curated official portal directory. This never claims any
 * specific guideline was verified; it states which access path each portal
 * allows and what licensing governs reuse.
 *
 * @returns {object} the directory and its standing caveat.
 */
export function guidelineDirectory() {
  return {
    entries: DIRECTORY,
    note: '指南核验状态：仅提供官方目录／未核验具体指南。以上为官方入口与访问、许可说明，不含任何具体指南名称、版本或推荐意见；需医生打开原发布页逐条核对后使用。',
  }
}
