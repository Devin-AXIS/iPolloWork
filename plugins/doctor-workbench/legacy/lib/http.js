/**
 * Shared HTTP access for the doctor workbench lookup tools.
 *
 * Every public medical index used here is a third-party service with its own
 * rate limits and availability behaviour, so this module owns exactly three
 * things: a minimum spacing between requests, a bounded timeout, and a
 * classified failure. Callers turn the classification into model-facing text,
 * because "the service did not answer" and "the query matched nothing" are
 * different facts and must never collapse into one.
 */

import { setTimeout as sleep } from 'node:timers/promises'

/** Leave headroom below the E-utilities limit even when multiple tasks run. */
const MIN_INTERVAL_MS = 450
const MAX_RATE_LIMIT_WAIT_MS = 4000

/**
 * Per-host request gate. Requests to one host are serialized with the minimum
 * spacing, while different hosts proceed independently.
 */
const gates = new Map()

/**
 * Wait for this host's turn, then mark the slot as taken.
 * @param {string} host - hostname whose gate to reserve.
 * @param {AbortSignal} [signal] - caller cancellation, observed while waiting.
 * @returns {Promise<void>} resolves when the caller may issue its request.
 */
export async function reserveHost(host, signal) {
  let gate = gates.get(host)
  if (gate === undefined) {
    gate = { last: 0, resumeAt: 0, tail: Promise.resolve() }
    gates.set(host, gate)
  }
  const run = gate.tail.then(async () => {
    signal?.throwIfAborted()
    for (;;) {
      const now = Date.now()
      if (gate.resumeAt - now > MAX_RATE_LIMIT_WAIT_MS) {
        throw new LookupError('该检索服务暂时触发限流（HTTP 429），请稍后再试。', 'rate-limit', { status: 429 })
      }
      const wait = Math.max(gate.last + MIN_INTERVAL_MS, gate.resumeAt) - now
      if (wait <= 0) break
      await sleep(wait, undefined, { signal })
    }
    gate.last = Date.now()
  })
  gate.tail = run.catch(() => {})
  await run
}

function retryAfter(value) {
  if (!value) return 1500
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const at = Date.parse(value)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 1500
}

/** Do not retain contact details or API keys in thrown errors and logs. */
function safeRequestUrl(value) {
  const url = new URL(value)
  url.searchParams.delete('api_key')
  url.searchParams.delete('email')
  return url.href
}

/**
 * A lookup failure with a stable kind, so a tool can report the real cause
 * instead of an empty result.
 */
export class LookupError extends Error {
  /**
   * @param {string} message - model-facing description without the kind prefix.
   * @param {'timeout'|'rate-limit'|'unavailable'|'invalid'|'not-found'} kind
   * @param {object} [details]
   * @param {string} [details.service] - upstream service name.
   * @param {number} [details.status] - HTTP status when one was received.
   * @param {string} [details.url] - request URL, for the record.
   */
  constructor(message, kind, details = {}) {
    super(message)
    this.name = 'LookupError'
    this.kind = kind
    this.service = details.service
    this.status = details.status
    this.url = details.url
  }
}

/**
 * Issue one request against an upstream index.
 *
 * @param {string} url - absolute request URL.
 * @param {object} [options]
 * @param {string} [options.service] - service name used in failure text.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @param {number} [options.timeoutMs] - request budget; defaults to 20000.
 * @param {'json'|'text'} [options.as] - response decoding; defaults to json.
 * @param {boolean} [options.accept404] - return null on HTTP 404 instead of failing.
 * @returns {Promise<unknown>} the decoded body, or null for an accepted 404.
 */
export async function request(url, options = {}) {
  const { service = 'upstream', signal, timeoutMs = 20_000, as = 'json', accept404 = false } = options
  const host = new URL(url).hostname
  const safeUrl = safeRequestUrl(url)

  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])

  let response
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await reserveHost(host, combined)
      response = await fetch(url, {
        signal: combined,
        headers: { accept: as === 'json' ? 'application/json' : 'text/plain, application/xml, */*' },
      })
      if (response.status !== 429) break
      const delay = Math.max(MIN_INTERVAL_MS, retryAfter(response.headers.get('retry-after')))
      const gate = gates.get(host)
      gate.resumeAt = Math.max(gate.resumeAt, Date.now() + delay)
      await response.body?.cancel().catch(() => {})
      if (delay > MAX_RATE_LIMIT_WAIT_MS) break
    }
  } catch (cause) {
    if (signal?.aborted === true) throw cause
    if (cause instanceof LookupError) throw cause
    if (timeout.aborted || cause?.name === 'TimeoutError') {
      throw new LookupError(
        `${service} did not respond within ${Math.round(timeoutMs / 1000)} seconds. The service may be slow or unreachable from this machine.`,
        'timeout',
        { service, url: safeUrl },
      )
    }
    throw new LookupError(
      `${service} could not be reached. This is a connection failure, not an empty search result.`,
      'unavailable',
      { service, url: safeUrl },
    )
  }

  if (response.status === 429) {
    throw new LookupError(
      `${service} refused the request because of its rate limit (HTTP 429). Wait a moment and retry with a narrower query.`,
      'rate-limit',
      { service, status: 429, url: safeUrl },
    )
  }
  if (response.status === 404 && accept404) return null
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new LookupError(
      `${service} answered HTTP ${response.status}. The query may be malformed, or the service may be having trouble.`,
      'unavailable',
      { service, status: response.status, url: safeUrl },
    )
  }

  let text
  try {
    text = await response.text()
  } catch (cause) {
    signal?.throwIfAborted()
    const kind = timeout.aborted || cause?.name === 'TimeoutError' ? 'timeout' : 'unavailable'
    throw new LookupError(`${service} did not return a readable response body.`, kind, { service, url: safeUrl })
  }
  if (as === 'text') return text
  try {
    return JSON.parse(text)
  } catch {
    throw new LookupError(
      `${service} returned a response that is not valid JSON.`,
      'unavailable',
      { service, status: response.status, url: safeUrl },
    )
  }
}

/**
 * Decode the five predefined XML entities found in PubMed's EFetch records.
 * @param {string} text - raw XML fragment.
 * @returns {string} the decoded text.
 */
export function decodeXml(text) {
  return text
    .replace(/&#x([0-9a-f]+);/giu, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gu, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, '&')
}

/**
 * Collapse whitespace and strip markup from a PubMed text fragment.
 * @param {string | undefined} text - raw fragment.
 * @returns {string} the cleaned text, or an empty string.
 */
export function cleanText(text) {
  if (text === undefined) return ''
  return decodeXml(text.replace(/<\/?[a-z][a-z0-9:_-]*(?:\s+[^<>]*?)?\s*\/?>/giu, ' ')).replace(/\s+/gu, ' ').trim()
}
