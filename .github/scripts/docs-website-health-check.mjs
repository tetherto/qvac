#!/usr/bin/env node
/**
 * Daily production health-check for the QVAC docs site
 * (https://docs.qvac.tether.io). Collects the set of URLs a reader or crawler
 * is expected to reach and probes each one, failing the process if any returns
 * a 404 (or other >= 400 status / network error). Transient failures
 * (network error, timeout, 429, 5xx) are retried before a URL is reported broken.
 *
 * URL set (per QVAC-20429):
 *   1. Every page `<loc>` the live `/sitemap.xml` lists. It is a sitemap
 *      index, so each child sitemap it names is fetched and its pages are read.
 *   2. The Markdown sibling of each sitemap page (`/` -> `/index.md`,
 *      `/quickstart/` -> `/quickstart.md`), mirroring the content-negotiation
 *      mapping in `docs/website/public/_redirects` and the file layout produced
 *      by `docs/website/scripts/generate-llm-md-files.ts`.
 *   3. Every literal permanent-redirect (`301`) source in `_redirects`
 *      (placeholder / splat / content-negotiation rules are skipped — they
 *      cannot be probed as a concrete URL).
 *   4. `/llms.txt`. The full corpora are per collection and per line, and
 *      `/llms-full.txt` only redirects to `/llms.txt`.
 *
 * Requests follow redirects, so a `301` source that ultimately resolves to a
 * live page passes, while one whose target 404s fails. Uses GET (not HEAD):
 * static CDNs frequently mishandle HEAD.
 *
 * The list of broken URLs is written to stdout and the GitHub Actions step
 * summary — never to Slack or an issue body (see the ticket's security
 * discussion: a Slack webhook in a public repo is a leak risk).
 *
 * Zero runtime dependencies (Node 20+ global `fetch`). Pure helpers are
 * exported for unit testing.
 *
 * Usage:
 *   node .github/scripts/docs-website-health-check.mjs \
 *     [--origin https://docs.qvac.tether.io] \
 *     [--redirects-url <raw _redirects URL>] \
 *     [--redirects-file docs/website/public/_redirects] \
 *     [--timeout-ms 15000] [--concurrency 10]
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export const DEFAULT_ORIGIN = 'https://docs.qvac.tether.io'
export const DEFAULT_REDIRECTS_URL =
  'https://raw.githubusercontent.com/tetherto/qvac/docs-production/docs/website/public/_redirects'
const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_CONCURRENCY = 10
const DEFAULT_RETRIES = 2
const DEFAULT_RETRY_DELAY_MS = 1000
const USER_AGENT = 'qvac-docs-health-check (+https://github.com/tetherto/qvac)'

/** True for a sitemap index, whose `<loc>`s name sitemaps rather than pages. */
export function isSitemapIndex (xml) {
  return typeof xml === 'string' && /<sitemapindex[\s>]/.test(xml)
}

/** Extract every `<loc>` value from a sitemap XML string. */
export function parseSitemapLocs (xml) {
  if (typeof xml !== 'string') return []
  const locs = []
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/g
  let match
  while ((match = re.exec(xml)) !== null) {
    locs.push(decodeXmlEntities(match[1]))
  }
  return locs
}

function decodeXmlEntities (value) {
  // `&amp;` is decoded LAST so a decoded `&` cannot recombine with following
  // characters into another entity that then gets decoded again (double
  // unescaping): e.g. `&amp;lt;` must yield literal `&lt;`, not `<`.
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Rebase any absolute URL onto `origin`, preserving only its path. */
export function rebaseToOrigin (url, origin) {
  const path = new URL(url).pathname
  return new URL(path, origin).toString()
}

/**
 * Map a page URL to its Markdown sibling, matching
 * `urlToMarkdownRelativePath` in `generate-llm-md-files.ts`:
 *   `/`             -> `/index.md`
 *   `/quickstart/`  -> `/quickstart.md`
 *   `/a/b/`         -> `/a/b.md`
 */
export function toMarkdownSibling (pageUrl) {
  const u = new URL(pageUrl)
  const trimmed = u.pathname.replace(/^\/+/, '').replace(/\/+$/, '')
  u.pathname = trimmed.length === 0 ? '/index.md' : `/${trimmed}.md`
  u.search = ''
  u.hash = ''
  return u.toString()
}

/**
 * Parse literal permanent-redirect (`301`) source paths from a Sevalla-style
 * `_redirects` file. Skips comments, blank lines, non-301 rules, and any source
 * containing a `:placeholder` or `*` splat (not a concrete, probeable URL).
 */
export function parseRedirectSources (text) {
  if (typeof text !== 'string') return []
  const sources = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    if (parts.length < 3) continue
    const [source, , status] = parts
    if (status !== '301') continue
    if (source.includes(':') || source.includes('*')) continue
    sources.push(source)
  }
  return sources
}

/**
 * Build the deduplicated set of `{ url, category }` entries to probe. First
 * category wins on collision. Pure — inputs are already-fetched strings.
 */
export function buildUrlSet ({ origin, sitemapXml, redirectsText }) {
  const seen = new Map()
  const add = (url, category) => {
    if (!seen.has(url)) seen.set(url, category)
  }

  for (const loc of parseSitemapLocs(sitemapXml)) {
    const page = rebaseToOrigin(loc, origin)
    add(page, 'sitemap')
    add(toMarkdownSibling(page), 'markdown')
  }

  for (const source of parseRedirectSources(redirectsText || '')) {
    add(new URL(source, origin).toString(), 'redirect')
  }

  add(new URL('/llms.txt', origin).toString(), 'llms')

  return [...seen.entries()].map(([url, category]) => ({ url, category }))
}

/**
 * Describe a thrown fetch error, including the underlying `cause` as
 * `code: message` (undici hides it behind "fetch failed"), e.g.
 * `fetch failed (UND_ERR_SOCKET: other side closed)`.
 */
export function describeError (err, timeoutMs) {
  if (err?.name === 'AbortError') return `timeout after ${timeoutMs}ms`
  const message = err?.message || String(err)
  const { code, message: causeMessage } = err?.cause || {}
  const cause = [code, causeMessage].filter(Boolean).join(': ')
  return cause && !message.includes(cause) ? `${message} (${cause})` : message
}

/** Transient outcomes worth retrying: network errors, timeouts, 429 and 5xx. 404 and other 4xx are real. */
function isTransient (result) {
  if (result.status === null) return true
  return result.status === 429 || result.status >= 500
}

async function probeOnce (url, { timeoutMs, fetchImpl }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': USER_AGENT }
    })
    // Free the socket without downloading the full body (llms-full.txt is large).
    try { await res.body?.cancel() } catch {}
    return { url, status: res.status, ok: res.status < 400, error: null }
  } catch (err) {
    return { url, status: null, ok: false, error: describeError(err, timeoutMs) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Probe a single URL. Never throws — failures are returned as data. Transient
 * failures (network error, timeout, 429, 5xx) are retried with linear backoff
 * so a one-off connection reset does not raise a false alarm; a 404 is never
 * retried. `onRetry(result, attempt)` fires before each retry with the failed
 * attempt, so absorbed failures stay visible in the log.
 */
export async function probeUrl (url, { timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, retries = DEFAULT_RETRIES, retryDelayMs = DEFAULT_RETRY_DELAY_MS, onRetry } = {}) {
  let result = await probeOnce(url, { timeoutMs, fetchImpl })
  for (let attempt = 1; attempt <= retries && !result.ok && isTransient(result); attempt++) {
    onRetry?.(result, attempt)
    await new Promise((resolveDelay) => setTimeout(resolveDelay, retryDelayMs * attempt))
    result = await probeOnce(url, { timeoutMs, fetchImpl })
  }
  return result
}

/**
 * Probe every entry with a bounded worker pool, preserving input order.
 * `onResult` fires as each probe settles, so callers can report failures
 * before the whole run finishes (a job killed by its timeout keeps its log).
 */
export async function runProbes (entries, { concurrency = DEFAULT_CONCURRENCY, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, retries, retryDelayMs, onResult, onRetry } = {}) {
  const results = new Array(entries.length)
  let next = 0
  async function worker () {
    while (next < entries.length) {
      const index = next++
      const { url, category } = entries[index]
      const result = await probeUrl(url, {
        timeoutMs,
        fetchImpl,
        retries,
        retryDelayMs,
        onRetry: onRetry && ((failed, attempt) => onRetry({ ...failed, category }, attempt))
      })
      results[index] = { ...result, category }
      onResult?.(results[index])
    }
  }
  const size = Math.max(1, Math.min(concurrency, entries.length))
  await Promise.all(Array.from({ length: size }, worker))
  return results
}

function countByCategory (results) {
  const counts = new Map()
  for (const { category } of results) {
    counts.set(category, (counts.get(category) || 0) + 1)
  }
  return counts
}

/** Render a Markdown report for the GitHub Actions step summary. */
export function formatSummary ({ origin, results, redirectsSource }) {
  const failures = results.filter((r) => !r.ok)
  const counts = countByCategory(results)
  const lines = []
  lines.push('# Docs site health check')
  lines.push('')
  lines.push(`- Origin: ${origin}`)
  lines.push(`- Redirects source: ${redirectsSource || 'none'}`)
  lines.push(`- URLs probed: ${results.length}`)
  lines.push(`- Failures: ${failures.length}`)
  lines.push('')
  lines.push('| Category | Probed |')
  lines.push('| --- | ---: |')
  for (const category of [...counts.keys()].sort()) {
    lines.push(`| ${category} | ${counts.get(category)} |`)
  }
  lines.push('')
  if (failures.length === 0) {
    lines.push('All pages returned a healthy status. No broken URLs detected.')
  } else {
    lines.push('## Broken URLs')
    lines.push('')
    lines.push('| Status | Category | URL |')
    lines.push('| --- | --- | --- |')
    for (const f of failures) {
      lines.push(`| ${f.status ?? f.error} | ${f.category} | ${f.url} |`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

function parseArgs (argv) {
  const args = {
    origin: DEFAULT_ORIGIN,
    redirectsUrl: DEFAULT_REDIRECTS_URL,
    redirectsFile: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    concurrency: DEFAULT_CONCURRENCY
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--origin') args.origin = argv[++i]
    else if (arg === '--redirects-url') args.redirectsUrl = argv[++i]
    else if (arg === '--redirects-file') args.redirectsFile = argv[++i]
    else if (arg === '--timeout-ms') args.timeoutMs = Number(argv[++i])
    else if (arg === '--concurrency') args.concurrency = Number(argv[++i])
    else throw new Error(`unknown argument: ${arg}`)
  }
  args.origin = args.origin.replace(/\/+$/, '')
  return args
}

async function fetchTextOnce (url, { timeoutMs, fetchImpl }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': USER_AGENT }
    })
    if (res.status >= 400) {
      const err = new Error(`HTTP ${res.status}`)
      err.status = res.status
      throw err
    }
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fetch a text resource (sitemap, `_redirects`) with the same retry policy as
 * `probeUrl`: network errors, timeouts, 429 and 5xx are retried; any other
 * HTTP error (e.g. a 404 sitemap) throws on the first attempt.
 */
export async function fetchText (url, { timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, retries = DEFAULT_RETRIES, retryDelayMs = DEFAULT_RETRY_DELAY_MS, onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchTextOnce(url, { timeoutMs, fetchImpl })
    } catch (err) {
      if (attempt >= retries || !isTransient({ status: err.status ?? null })) throw err
      onRetry?.(err, attempt + 1)
      await new Promise((resolveDelay) => setTimeout(resolveDelay, retryDelayMs * (attempt + 1)))
    }
  }
}

function logFetchRetry (url, timeoutMs) {
  return (err, attempt) => console.warn(`  retry ${attempt}: ${url} -> ${describeError(err, timeoutMs)}`)
}

async function loadRedirects (args) {
  if (args.redirectsUrl) {
    try {
      const text = await fetchText(args.redirectsUrl, { timeoutMs: args.timeoutMs, onRetry: logFetchRetry(args.redirectsUrl, args.timeoutMs) })
      return { text, source: args.redirectsUrl }
    } catch (err) {
      console.warn(`warning: could not fetch _redirects from ${args.redirectsUrl} (${describeError(err, args.timeoutMs)})`)
    }
  }
  if (args.redirectsFile) {
    try {
      const path = resolve(process.cwd(), args.redirectsFile)
      return { text: readFileSync(path, 'utf8'), source: args.redirectsFile }
    } catch (err) {
      console.warn(`warning: could not read _redirects file ${args.redirectsFile} (${err.message})`)
    }
  }
  console.warn('warning: proceeding without redirect coverage (no _redirects source available)')
  return { text: '', source: '' }
}

function writeStepSummary (markdown) {
  const path = process.env.GITHUB_STEP_SUMMARY
  if (!path) return
  try {
    appendFileSync(path, `${markdown}\n`)
  } catch {
    // Best-effort: never fail the check because the summary could not be written.
  }
}

async function main () {
  const args = parseArgs(process.argv.slice(2))

  console.log(`Docs health check against ${args.origin}`)

  let sitemapXml
  try {
    const sitemapUrl = new URL('/sitemap.xml', args.origin).toString()
    sitemapXml = await fetchText(sitemapUrl, { timeoutMs: args.timeoutMs, onRetry: logFetchRetry(sitemapUrl, args.timeoutMs) })
  } catch (err) {
    console.error(`error: could not fetch sitemap from ${args.origin}/sitemap.xml (${describeError(err, args.timeoutMs)})`)
    process.exit(1)
  }

  // The sitemap is an index: the pages are in the sitemaps it names.
  if (isSitemapIndex(sitemapXml)) {
    const children = parseSitemapLocs(sitemapXml).map((loc) => rebaseToOrigin(loc, args.origin))
    try {
      const texts = await Promise.all(children.map((url) =>
        fetchText(url, { timeoutMs: args.timeoutMs, onRetry: logFetchRetry(url, args.timeoutMs) })))
      sitemapXml = texts.join('\n')
    } catch (err) {
      console.error(`error: could not fetch a child sitemap of ${args.origin}/sitemap.xml (${describeError(err, args.timeoutMs)})`)
      process.exit(1)
    }
  }

  const { text: redirectsText, source: redirectsSource } = await loadRedirects(args)

  const entries = buildUrlSet({ origin: args.origin, sitemapXml, redirectsText })
  if (entries.length === 0) {
    console.error('error: no URLs collected — sitemap parsing likely failed')
    process.exit(1)
  }

  console.log(`Probing ${entries.length} URL(s) with concurrency ${args.concurrency}…`)
  const results = await runProbes(entries, {
    concurrency: args.concurrency,
    timeoutMs: args.timeoutMs,
    onRetry: (r, attempt) => {
      console.warn(`  retry ${attempt}: [${r.category}] ${r.url} -> ${r.status ?? r.error}`)
    },
    onResult: (r) => {
      if (!r.ok) console.error(`  broken: [${r.category}] ${r.url} -> ${r.status ?? r.error}`)
    }
  })

  const failures = results.filter((r) => !r.ok)
  const summary = formatSummary({ origin: args.origin, results, redirectsSource })
  writeStepSummary(summary)

  if (failures.length === 0) {
    console.log(`OK — all ${results.length} URL(s) healthy.`)
    return
  }

  // Each broken URL was already logged as a `broken:` line when its probe
  // settled, and the step summary lists them all; only the total goes here.
  console.error(`FAILED — ${failures.length} of ${results.length} URL(s) broken (see the \`broken:\` lines above).`)
  process.exit(1)
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  main().catch((err) => {
    console.error(`docs-website-health-check: ${err.stack || err.message}`)
    process.exit(2)
  })
}
