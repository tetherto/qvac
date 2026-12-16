// Says whether the SDK recognizes the tool-call format of an LLM, from its GGUF
// header. The dialect tables are imported from the SDK source (Node strips the
// types), so the check needs no build and cannot drift from the SDK.

import {
  ARCHITECTURE_SCAN_BYTES,
  classifyToolDialect
} from '../../../packages/inference/src/utils/tools/dialect-match.ts'

const GGUF_MAGIC = 0x46554747
const STRING_TYPE = 8
const ARRAY_TYPE = 9
const FIXED_SIZES = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }

export const SDK_ARCHITECTURE_WINDOW = ARCHITECTURE_SCAN_BYTES

// Tokenizer arrays put the chat template tens of MiB into the header.
export const MAX_HEADER_BYTES = 128 * 1024 * 1024

const CHUNK_BYTES = 4 * 1024 * 1024
const decoder = new TextDecoder()

// The registry's legacy and canonical names for the completion engine.
const REGISTRY_COMPLETION_ENGINES = new Set(['@qvac/llm-llamacpp', 'llamacpp-completion'])

// Vision projectors and speculative drafters: never loaded as a chat model.
export const NON_CHAT_ARCHITECTURES = new Set(['clip', 'dflash'])

/**
 * Parses a GGUF header read through `readRange(start, end)`, which may return
 * fewer bytes at the end of the file. Returns `general.architecture`, the offset
 * where its value ends, and `tokenizer.chat_template` unless `untilArchitecture`
 * stopped the parse first.
 */
export async function parseGgufHeader(readRange, { untilArchitecture = false } = {}) {
  let buffer = new Uint8Array(CHUNK_BYTES)
  let length = 0
  let view = new DataView(buffer.buffer)
  let eof = false
  let offset = 0
  let bigEndian = false

  async function ensure(bytes) {
    const need = offset + bytes
    if (need > MAX_HEADER_BYTES) throw new Error(`header is larger than ${MAX_HEADER_BYTES} bytes`)
    while (length < need) {
      if (eof) throw new Error('file ends inside the header')
      const chunk = await readRange(length, length + Math.max(CHUNK_BYTES, need - length))
      if (chunk.length === 0) eof = true
      if (length + chunk.length > buffer.length) {
        // Doubling keeps the copying linear in the header size.
        const next = new Uint8Array(Math.max(buffer.length * 2, length + chunk.length))
        next.set(buffer.subarray(0, length))
        buffer = next
        view = new DataView(buffer.buffer)
      }
      buffer.set(chunk, length)
      length += chunk.length
    }
  }
  async function u32() {
    await ensure(4)
    const value = view.getUint32(offset, !bigEndian)
    offset += 4
    return value
  }
  async function u64() {
    await ensure(8)
    const value = Number(view.getBigUint64(offset, !bigEndian))
    offset += 8
    return value
  }
  async function skip(bytes) {
    await ensure(bytes)
    offset += bytes
  }
  async function string() {
    const length = await u64()
    await ensure(length)
    const value = decoder.decode(buffer.subarray(offset, offset + length))
    offset += length
    return value
  }
  async function skipValue(type) {
    if (FIXED_SIZES[type] !== undefined) return skip(FIXED_SIZES[type])
    if (type === STRING_TYPE) return skip(await u64())
    if (type !== ARRAY_TYPE) throw new Error(`unknown GGUF value type ${type}`)
    const elementType = await u32()
    const count = await u64()
    if (FIXED_SIZES[elementType] !== undefined) return skip(count * FIXED_SIZES[elementType])
    if (elementType !== STRING_TYPE) throw new Error(`unknown GGUF array type ${elementType}`)
    for (let i = 0; i < count; i++) await skip(await u64())
  }

  if ((await u32()) !== GGUF_MAGIC) throw new Error('not a GGUF file')
  let version = await u32()
  if ((version & 0xffff) === 0) {
    bigEndian = true
    version = view.getUint32(4, false)
  }
  if (version !== 2 && version !== 3) throw new Error(`unsupported GGUF version ${version}`)
  await skip(8)
  const kvCount = await u64()

  const result = { architecture: undefined, architectureEnd: undefined, chatTemplate: undefined }
  for (let i = 0; i < kvCount; i++) {
    const key = await string()
    const type = await u32()
    if (key === 'general.architecture' && type === STRING_TYPE) {
      result.architecture = await string()
      result.architectureEnd = offset
      if (untilArchitecture) return result
    } else if (key === 'tokenizer.chat_template' && type === STRING_TYPE) {
      result.chatTemplate = await string()
    } else {
      await skipValue(type)
    }
  }
  return result
}

/** Whether a chat template renders tool definitions. */
export function templateDefinesTools(template) {
  return /\btools\b/.test(template ?? '')
}

/** The tool-call tags a chat template writes, such as `<tool_call>`, for the report. */
export function toolMarkup(template) {
  const tags = new Set()
  for (const [tag] of (template ?? '').matchAll(/<\/?[|｜]?[\w|｜ ]{0,40}[|｜]?>/g)) {
    if (/tool|call|invoke|function|arg_/i.test(tag)) tags.add(tag)
  }
  return [...tags].slice(0, 8)
}

function basename(path) {
  return path.split('/').pop() ?? path
}

function isPrimaryGguf(path) {
  const file = basename(path).toLowerCase()
  if (!file.endsWith('.gguf') || file.startsWith('mmproj')) return false
  const shard = /-(\d{5})-of-\d{5}\.gguf$/.exec(file)
  return !shard || shard[1] === '00001'
}

function huggingFaceUrl(pathOrUrl) {
  const path = pathOrUrl.replace(/^https:\/\/huggingface\.co\//, '')
  return `https://huggingface.co/${path.replace('/blob/', '/resolve/')}`
}

/** LLM entries of `models.prod.json`: one per model file, first shard only. */
export function modelsFromRegistry(entries) {
  return entries
    .filter((entry) => REGISTRY_COMPLETION_ENGINES.has(entry.engine) && isPrimaryGguf(entry.source))
    .map((entry) => {
      const hf = entry.source.startsWith('https://huggingface.co/')
      return {
        key: entry.source,
        name: undefined,
        path: basename(entry.source),
        url: hf ? huggingFaceUrl(entry.source) : undefined,
        label: entry.source
      }
    })
}

/** Completion models of the SDK constants (`models` in models.ts). */
export function modelsFromConstants(models) {
  return models
    .filter((model) => model.engine === 'llamacpp-completion' && isPrimaryGguf(model.registryPath))
    .map((model) => ({
      key: `${model.registrySource}:${model.registryPath}`,
      name: model.name,
      path: basename(model.registryPath),
      url: model.registrySource === 'hf' ? huggingFaceUrl(model.registryPath) : undefined,
      label: model.name
    }))
}

/** One entry per file; the first one wins, so list SDK constants before registry entries. */
export function uniqueByFile(models) {
  const byFile = new Map()
  for (const model of models) {
    const file = model.url ?? model.key
    if (!byFile.has(file)) byFile.set(file, model)
  }
  return [...byFile.values()]
}

/** Models in `head` that `base` lacks under the same key and name (renames count). */
export function addedModels(head, base) {
  const seen = new Set(base.map((model) => `${model.key}\u0000${model.name ?? ''}`))
  return head.filter((model) => !seen.has(`${model.key}\u0000${model.name ?? ''}`))
}

/** The `@qvac/llm-llamacpp` ranges a package.json declares, as one comparable string. */
export function llamacppVersions(manifest) {
  const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
  return sections.map((s) => manifest?.[s]?.['@qvac/llm-llamacpp'] ?? '').join('|')
}

/**
 * Checks one model: its architecture as the SDK reads it and, for an unknown
 * family, its chat template. `level` is `ok`, `notice` (nothing to act on),
 * `warning` (the SDK may misparse its tool calls) or `skipped` (not a chat model).
 * `classify` defaults to the SDK's; `added` marks a model the pull request adds,
 * for which a header that cannot be read and an unmatched name are a warning.
 */
export async function checkModel(model, readRangeFor, { classify = classifyToolDialect, added = false } = {}) {
  const base = { model }
  if (!model.url) {
    const match = classify(model.name, model.path, undefined)
    if (match.source === 'name') return { ...base, match, level: 'ok', reason: 'not on Hugging Face; matched by name' }
    return {
      ...base,
      match,
      level: added ? 'warning' : 'notice',
      reason: 'not on Hugging Face, so its header was not read, and its name matches no family: check its chat template by hand'
    }
  }

  // The template parse re-reads the chunks the architecture parse fetched.
  const fetched = new Map()
  const fetchRange = readRangeFor(model.url)
  const readRange = (start, end) => {
    const key = `${start}-${end}`
    if (!fetched.has(key)) fetched.set(key, fetchRange(start, end))
    return fetched.get(key)
  }
  let header
  try {
    header = await parseGgufHeader(readRange, { untilArchitecture: true })
  } catch (error) {
    return { ...base, level: 'warning', reason: `cannot read the GGUF header: ${error.message}` }
  }
  const { architecture, architectureEnd } = header
  if (architecture !== undefined && NON_CHAT_ARCHITECTURES.has(architecture)) {
    return { ...base, architecture, level: 'skipped', reason: `${architecture} is not a chat model` }
  }

  const visible = architectureEnd !== undefined && architectureEnd <= SDK_ARCHITECTURE_WINDOW
  const sdkArchitecture = visible ? architecture : undefined
  const match = classify(model.name, model.path, sdkArchitecture)
  const result = { ...base, architecture, match }

  if (architecture !== undefined && !visible) {
    return {
      ...result,
      level: 'warning',
      reason: `general.architecture (${architecture}) is past the first ${SDK_ARCHITECTURE_WINDOW} bytes, where the SDK stops reading`
    }
  }

  if (match.source === 'name') {
    const byArchitecture = classify(undefined, '', sdkArchitecture)
    if (byArchitecture.source === 'unknown') {
      return {
        ...result,
        level: 'warning',
        reason: `only its name selects ${match.dialect}: architecture ${architecture ?? '(none)'} is not mapped, so a renamed copy would fall back to hermes`
      }
    }
    if (byArchitecture.dialect !== match.dialect) {
      return {
        ...result,
        level: 'warning',
        reason: `its name selects ${match.dialect}, but its architecture ${architecture} selects ${byArchitecture.dialect}`
      }
    }
    return { ...result, level: 'ok' }
  }
  if (match.source !== 'unknown') return { ...result, level: 'ok' }

  let template
  try {
    template = (await parseGgufHeader(readRange)).chatTemplate
  } catch (error) {
    return {
      ...result,
      level: 'warning',
      reason: `architecture ${architecture ?? '(none)'} is not known, and the chat template cannot be read: ${error.message}`
    }
  }
  if (!templateDefinesTools(template)) {
    return {
      ...result,
      level: 'notice',
      reason: `architecture ${architecture ?? '(none)'} is not known, but its chat template defines no tool calling`
    }
  }
  const markup = toolMarkup(template)
  return {
    ...result,
    markup,
    level: 'warning',
    reason:
      `architecture ${architecture ?? '(none)'} is not known and its chat template defines tool calling` +
      (markup.length ? ` (${markup.join(' ')})` : '') +
      ', so the SDK would parse its tool calls with the default hermes dialect'
  }
}

/**
 * `readRangeFor(url)` over HTTP Range requests. Network errors, 429 and 5xx are
 * retried; other statuses fail at once. A server that ignores Range (200) is an
 * error rather than a download of the whole model.
 */
export function httpRangeReader({ fetchImpl = fetch, retries = 3, retryDelayMs = 1000, timeoutMs = 60_000 } = {}) {
  return (url) => async (start, end) => {
    for (let attempt = 0; ; attempt++) {
      let response
      try {
        response = await fetchImpl(url, {
          headers: { Range: `bytes=${start}-${end - 1}` },
          signal: AbortSignal.timeout(timeoutMs)
        })
        // A body cut off mid-read is a network error too.
        if (response.status === 206) return new Uint8Array(await response.arrayBuffer())
      } catch (error) {
        if (attempt >= retries) throw error
        response = undefined
      }
      if (response) {
        if (response.status === 416) return new Uint8Array(0)
        await response.body?.cancel()
        const retryable = response.status === 429 || response.status >= 500
        if (response.status === 200) throw new Error('HTTP 200: the server ignored the Range header')
        if (!retryable || attempt >= retries) throw new Error(`HTTP ${response.status}`)
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * 2 ** attempt))
    }
  }
}

/**
 * Turns each warning that `before` (the same model checked on the base revision)
 * also raised into a notice, so a pull request is red only for what it adds.
 */
export function withoutBaseWarnings(result, before) {
  if (result.level !== 'warning' || before?.level !== 'warning') return result
  return { ...result, level: 'notice', reason: `already on the base branch: ${result.reason}` }
}

/**
 * Checks a model, then, when it warns and `base` holds the file, checks the file
 * as the base revision named it with the base tables, or today's when the base
 * has none: a warning the base already had becomes a notice, while a rename that
 * breaks detection stays a warning.
 */
export async function checkAgainstBase(model, readRangeFor, { added = false, base } = {}) {
  const result = await checkModel(model, readRangeFor, { added })
  const before = base?.models.get(model.key)
  if (result.level !== 'warning' || !before) return result
  return withoutBaseWarnings(result, await checkModel(before, readRangeFor, { classify: base.classify }))
}

/** A GitHub annotation for a warning or notice, escaped as workflow commands require. */
export function annotation(result) {
  if (result.level !== 'warning' && result.level !== 'notice') return undefined
  const message = `${result.model.label}: ${result.reason}`
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
  return `::${result.level} title=Tool-call format::${message}`
}

const LEVEL_ORDER = { warning: 0, notice: 1, ok: 2, skipped: 3 }
const LEVEL_ICON = { warning: '⚠️', notice: 'ℹ️', ok: '✅', skipped: '⏭️' }

/** The results as a Markdown report: warnings in a table, the rest folded. */
export function formatReport(results, scope) {
  const sorted = [...results].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level])
  const count = (level) => results.filter((r) => r.level === level).length
  // Labels and template tags come from the pull request: one line per row, so
  // nothing can start a workflow command, and tags show as text, not HTML.
  const escape = (text) =>
    String(text ?? '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
  // A code span shows `<` as is; elsewhere it would open an HTML tag.
  const code = (text) => `\`${escape(text)}\``
  const cell = (text) => escape(text).replace(/</g, '&lt;')
  const row = (r) => {
    const dialect = r.match ? `${r.match.dialect} (${r.match.source})` : ''
    return `| ${LEVEL_ICON[r.level]} | ${code(r.model.label)} | ${cell(r.architecture)} | ${dialect} | ${cell(r.reason)} |`
  }
  const header = ['| | Model | Architecture | Dialect | Note |', '|---|---|---|---|---|']
  const lines = [
    '### Tool-call format check',
    '',
    `${scope}: ${results.length} model file(s), ${count('warning')} warning(s), ${count('notice')} notice(s).`
  ]
  const warnings = sorted.filter((r) => r.level === 'warning')
  const rest = sorted.filter((r) => r.level !== 'warning')
  if (warnings.length > 0) {
    lines.push(
      '',
      ...header,
      ...warnings.map(row),
      '',
      'Map the architecture in `packages/inference/src/utils/tools/dialect-match.ts`, or add a parser ' +
        'for a new format: see `packages/inference/docs/tool-dialects.md`.'
    )
  }
  if (rest.length > 0) {
    lines.push('', '<details><summary>Other models</summary>', '', ...header, ...rest.map(row), '', '</details>')
  }
  return lines.join('\n')
}
