import type { HistoryContent } from '@/schemas/completion-stream'
import {
  DEFAULT_TOOL_SEARCH_LIMIT,
  MAX_TOOL_SEARCH_LIMIT,
  toolSearchOptionsSchema,
  type Tool,
  type ToolSearchOptions
} from '@/schemas/tools'
import { InvalidToolSchemaError } from '@/errors/index'
import type { McpClientInput } from '@/schemas/mcp-adapter'
import { getMcpTools } from '@/utils/mcp-adapter'
import { validateTools, type ToolInput } from '@/utils/tool-helpers'

/**
 * Reserved name of the built-in search tool. A caller cannot register a tool
 * under this name, and it is never itself deferred — the model needs one
 * callable entry point to reach everything else.
 */
export const TOOL_SEARCH_NAME = 'tool_search'

const EXACT_NAME_SCORE = 1000

// Ceiling on the definitions one search may declare. A query matching a dozen
// large schemas would otherwise undo the saving the catalog just made.
const MAX_DEFINITION_BYTES = 8 * 1024

export type HistoryMessage = {
  role: string
  content: HistoryContent
}

/**
 * Envelope written as the `tool` result of a `tool_search` call. It is also
 * what a later turn reads back to learn which definitions this conversation
 * has loaded, so the field order is fixed: the same search on the same
 * inventory must produce byte-identical content or the KV prefix diverges.
 *
 * It names the loaded tools but carries no schemas; those are declared in the
 * tools block. Results from earlier versions also carried a `tools` array,
 * which is ignored.
 */
type ToolSearchResult = {
  tool_search: {
    query: string
    loaded: string[]
    already_loaded: string[]
    hint?: string
  }
}

// Fixed text, so a repeated no-match search stays byte-identical and cannot
// move the KV divergence point.
const NO_MATCH_HINT =
  'No tool matched. Search again with a different capability word, or answer without a tool.'

export type ToolSearchLimits = { defaultLimit: number; maxLimit: number }

/**
 * The limits a request's `toolSearch` options resolve to. Both the prompt and
 * the search read them from here, so what the model is told is what applies.
 */
export function resolveToolSearchLimits(options?: ToolSearchOptions): ToolSearchLimits {
  const parsed = toolSearchOptionsSchema.safeParse(options ?? {})
  if (!parsed.success) {
    throw new InvalidToolSchemaError(`toolSearch: ${parsed.error.message}`, parsed.error)
  }
  const maxLimit = parsed.data.maxLimit ?? MAX_TOOL_SEARCH_LIMIT
  return {
    defaultLimit: parsed.data.defaultLimit ?? Math.min(DEFAULT_TOOL_SEARCH_LIMIT, maxLimit),
    maxLimit
  }
}

export function isDeferred(tool: Tool): boolean {
  return tool.deferLoading === true
}

export function partitionTools(tools: readonly Tool[]): {
  alwaysLoaded: Tool[]
  deferred: Tool[]
} {
  const alwaysLoaded: Tool[] = []
  const deferred: Tool[] = []
  for (const tool of tools) {
    if (isDeferred(tool)) deferred.push(tool)
    else alwaysLoaded.push(tool)
  }
  return { alwaysLoaded, deferred }
}

/** Strip the registration-only fields so what reaches the model is a plain definition. */
export function toWireTool(tool: Tool): Tool {
  const { deferLoading: _deferLoading, group: _group, ...wire } = tool
  return wire
}

/**
 * Compact listing of the deferred inventory: one line per tool, name and
 * description only, grouped by `group` where present.
 *
 * Caller order is preserved and groups appear in first-use order, because this
 * text sits in the prompt prefix — a reordering between turns would move the
 * divergence point and cost a re-prefill.
 */
export function buildCatalog(deferred: readonly Tool[]): string {
  const ungrouped: Tool[] = []
  const groups = new Map<string, Tool[]>()

  for (const tool of deferred) {
    if (tool.group === undefined) {
      ungrouped.push(tool)
      continue
    }
    const existing = groups.get(tool.group)
    if (existing) existing.push(tool)
    else groups.set(tool.group, [tool])
  }

  const lines: string[] = []
  const describe = (tool: Tool) => `- ${tool.name}: ${tool.description}`
  for (const tool of ungrouped) lines.push(describe(tool))
  for (const [group, tools] of groups) {
    lines.push(`[${group}]`)
    for (const tool of tools) lines.push(describe(tool))
  }
  return lines.join('\n')
}

/**
 * The built-in search tool, carrying the catalog in its description.
 *
 * The catalog is deliberately not a set of parameterless tool entries: those
 * render into the same native block and the grammar would accept a call to a
 * tool whose schema the model has never seen. Description text cannot be
 * called, which is the whole point.
 */
export function buildToolSearchTool(deferred: readonly Tool[], options?: ToolSearchOptions): Tool {
  const { defaultLimit, maxLimit } = resolveToolSearchLimits(options)
  return {
    type: 'function',
    name: TOOL_SEARCH_NAME,
    description:
      'Find tools by capability and load their full definitions into the conversation. ' +
      'The tools below are registered but their parameter schemas are not here yet — search ' +
      'for one by capability or by exact name, then call it on your next step.\n\n' +
      `Available tools:\n${buildCatalog(deferred)}`,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'A capability to search for, or the exact name of a tool to load.'
        },
        limit: {
          type: 'integer',
          description: `Maximum definitions to load (default ${defaultLimit}, max ${maxLimit}).`
        }
      },
      required: ['query']
    }
  }
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1)
}

/**
 * Whether a query word matches a haystack word. A prefix so "repo" finds
 * "repository", but anchored at a word start: a bare substring test scores
 * "at" against "create_issue" and every query ends up matching everything.
 */
function matchesWord(words: readonly string[], token: string): boolean {
  return words.some((word) => word.startsWith(token))
}

function scoreTool(tool: Tool, query: string, tokens: readonly string[]): number {
  const name = tool.name.toLowerCase()
  const normalizedQuery = query.trim().toLowerCase()

  // Exact name wins outright: the model asking for a tool by name is not a
  // capability search and must not be outranked by a wordier description.
  if (name === normalizedQuery) return EXACT_NAME_SCORE

  let score = 0
  if (normalizedQuery.length > 2 && name.includes(normalizedQuery)) score += 100

  const nameWords = tokenize(tool.name)
  const descriptionWords = tokenize(tool.description)
  const groupWords = tokenize(tool.group ?? '')
  for (const token of tokens) {
    if (matchesWord(nameWords, token)) score += 50
    if (matchesWord(descriptionWords, token)) score += 10
    if (matchesWord(groupWords, token)) score += 5
  }
  return score
}

type Scored = { tool: Tool; score: number }

// Names score case-insensitively, so `GetWeather` and `getWeather` both score as
// exact; the one spelled as asked wins, and with neither, both load.
function namedBy(scored: readonly Scored[], query: string): Scored[] {
  const exact = scored.filter(({ score }) => score === EXACT_NAME_SCORE)
  const literal = exact.filter(({ tool }) => tool.name === query.trim())
  return literal.length > 0 ? literal : exact
}

/**
 * Rank the deferred inventory against a query. Exact name first, then text
 * match. Ties keep registration order so repeated searches are deterministic.
 *
 * An exact name loads that tool alone. Otherwise a match scoring under half of
 * the best is left out: one query word in a description or group is not enough
 * to load a tool beside a strong match, while tools tied at the top load together.
 */
export function searchDeferredTools(
  deferred: readonly Tool[],
  query: string,
  limit?: number,
  options?: ToolSearchOptions
): Tool[] {
  const { defaultLimit, maxLimit } = resolveToolSearchLimits(options)
  const tokens = tokenize(query)
  const scored = deferred
    .map((tool, index) => ({ tool, index, score: scoreTool(tool, query, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
  const best = scored[0]?.score ?? 0
  const matches =
    best === EXACT_NAME_SCORE
      ? namedBy(scored, query)
      : scored.filter(({ score }) => score >= best / 2)

  const requested = limit !== undefined && Number.isFinite(limit) ? Math.trunc(limit) : defaultLimit
  const cap = Math.min(Math.max(requested, 1), maxLimit)

  const picked: Tool[] = []
  let bytes = 0
  for (const { tool } of matches) {
    if (picked.length >= cap) break
    const size = JSON.stringify(toWireTool(tool)).length
    // Always let the top match through, however large; past that, stop rather
    // than truncate, so what the model receives is always a complete schema.
    if (picked.length > 0 && bytes + size > MAX_DEFINITION_BYTES) break
    picked.push(tool)
    bytes += size
  }
  return picked
}

export function buildToolSearchResult(
  query: string,
  matches: readonly Tool[],
  alreadyLoaded: readonly string[]
): string {
  const loaded = matches.map((tool) => tool.name)
  const result: ToolSearchResult = {
    tool_search: {
      query,
      loaded,
      already_loaded: [...alreadyLoaded],
      // Without this the model reads an empty result as "try again" and burns
      // rounds rephrasing the same query.
      ...(loaded.length === 0 && alreadyLoaded.length === 0 ? { hint: NO_MATCH_HINT } : {})
    }
  }
  return JSON.stringify(result)
}

function readSearchResult(content: string): ToolSearchResult['tool_search'] | null {
  if (!content.includes(`"${TOOL_SEARCH_NAME}"`)) return null
  try {
    const parsed: unknown = JSON.parse(content)
    if (typeof parsed !== 'object' || parsed === null) return null
    const envelope = (parsed as Record<string, unknown>)[TOOL_SEARCH_NAME]
    if (typeof envelope !== 'object' || envelope === null) return null
    const loaded = (envelope as Record<string, unknown>)['loaded']
    if (!Array.isArray(loaded)) return null
    return {
      query: '',
      loaded: loaded.filter((name): name is string => typeof name === 'string'),
      already_loaded: []
    }
  } catch {
    // A tool result that isn't ours, or isn't JSON at all.
    return null
  }
}

/**
 * Which deferred definitions this conversation already carries.
 *
 * Read back from the history rather than held in the session, so `completion()`
 * stays stateless: a reopened chat replaying the same messages resolves the
 * same loaded set, and two concurrent conversations cannot see each other's.
 */
export function loadedToolNames(history: readonly HistoryMessage[]): Set<string> {
  const loaded = new Set<string>()
  for (const message of history) {
    if (message.role !== 'tool' || typeof message.content !== 'string') continue
    const envelope = readSearchResult(message.content)
    if (!envelope) continue
    for (const name of envelope.loaded) loaded.add(name)
  }
  return loaded
}

// `toolChoice` mode words and the empty name: the addon rejects a prompt that
// declares a tool under one of these, since it could never be selected by name.
const UNSELECTABLE_NAMES = new Set(['', 'auto', 'none', 'required'])

// The rule name a tool's call grammar is built under: fabric's `rule_name()`
// turns every run of characters outside [A-Za-z0-9-] into one '-'.
function grammarRuleName(name: string): string {
  return name.replace(/[^A-Za-z0-9-]+/g, '-')
}

/**
 * The deferred tools the prompt could declare once loaded. The addon rejects a
 * prompt whose tool names it cannot select or whose names fold to one grammar
 * rule, so a deferred tool with such a name, or one whose rule an always-loaded
 * tool, `tool_search` or an earlier deferred tool already holds, is left out of
 * the catalog and the search: the model is never pointed at a tool it cannot
 * call, and the block does not depend on the order tools were loaded in.
 */
function declarableDeferred(alwaysLoaded: readonly Tool[], deferred: readonly Tool[]): Tool[] {
  const taken = new Set(
    [...alwaysLoaded.map((tool) => tool.name), TOOL_SEARCH_NAME].map(grammarRuleName)
  )
  return deferred.filter((tool) => {
    const rule = grammarRuleName(tool.name)
    if (UNSELECTABLE_NAMES.has(tool.name) || taken.has(rule)) return false
    taken.add(rule)
    return true
  })
}

export type DeferredResolution = {
  /**
   * Definitions that go into the prompt and the parser: always-loaded tools,
   * `tool_search`, and whatever history has loaded.
   */
  toolsToRender: Tool[]
  /** The deferred tools `tool_search` searches over. */
  deferred: Tool[]
}

/**
 * Split a registered tool list into what the prompt carries and what
 * `tool_search` searches over.
 *
 * A loaded definition is declared in the tools block like any other tool, in
 * registration order. A schema that sits only in a `tool` result, outside the
 * block and the tool-call grammar, is not reliably called by small models: they
 * search for it again instead. Declaring it changes the block at the front of
 * the prompt, so the turn after a search re-prefills from there.
 *
 * Returns `null` when nothing defers, so the existing path is untouched.
 */
export function resolveDeferredTools(
  tools: readonly Tool[] | undefined,
  history: readonly HistoryMessage[],
  options?: ToolSearchOptions
): DeferredResolution | null {
  if (!tools || tools.length === 0) return null
  const partitioned = partitionTools(tools)
  if (partitioned.deferred.length === 0) return null
  const { alwaysLoaded } = partitioned
  const deferred = declarableDeferred(alwaysLoaded, partitioned.deferred)

  const loaded = loadedToolNames(history)
  return {
    toolsToRender: [
      ...alwaysLoaded.map(toWireTool),
      buildToolSearchTool(deferred, options),
      ...deferred.filter((tool) => loaded.has(tool.name)).map(toWireTool)
    ],
    deferred
  }
}

/** What `executeToolSearch` searches: the params passed to `completion()`. */
export type ToolSearchSource = {
  tools?: readonly Tool[] | readonly ToolInput[] | undefined
  toolSearch?: ToolSearchOptions | undefined
  mcp?: readonly McpClientInput[] | undefined
}

/**
 * Resolve completion params into a source `executeToolSearch` can search,
 * listing MCP tools first as `completion()` does. Needed only when the params
 * carry `mcp`; resolve once per conversation and reuse the result.
 */
export async function resolveToolSearchSource(params: ToolSearchSource): Promise<ToolSearchSource> {
  const { tools: wire } = validateTools([...(params.tools ?? [])] as Tool[] | ToolInput[])
  const mcpTools = params.mcp?.length ? await getMcpTools([...params.mcp], wire) : []
  return { tools: [...mcpTools, ...wire], toolSearch: params.toolSearch }
}

/**
 * Run a `tool_search` call and produce the `tool` message that carries its
 * result. Pure over the history it is given; the caller appends the message.
 *
 * Pass the same params given to `completion()`, so the search applies the
 * `toolSearch` limits the model was told; with `mcp`, pass
 * `resolveToolSearchSource(params)` instead. A bare tool list applies the default
 * limits. Tools may be wire `Tool`s or the Zod-schema `ToolInput` form; both
 * are converted to wire form first, so the size cap measures the JSON schemas
 * the prompt will declare, not Zod objects.
 */
export function executeToolSearch(
  source: readonly Tool[] | readonly ToolInput[] | ToolSearchSource,
  args: Record<string, unknown>,
  history: readonly HistoryMessage[]
): string {
  const {
    tools = [],
    toolSearch,
    mcp
  } = Array.isArray(source)
    ? { tools: source as readonly Tool[] | readonly ToolInput[], toolSearch: undefined, mcp: [] }
    : (source as ToolSearchSource)
  // MCP tools are listed asynchronously; searching without them would find
  // nothing the model was shown from those servers.
  if (mcp && mcp.length > 0) {
    throw new InvalidToolSchemaError(
      'executeToolSearch cannot list MCP tools. Pass the result of `await resolveToolSearchSource(params)` instead.'
    )
  }
  const { tools: wire } = validateTools([...tools] as Tool[] | ToolInput[])
  const { alwaysLoaded, deferred: registered } = partitionTools(wire)
  const deferred = declarableDeferred(alwaysLoaded, registered)
  const query = typeof args['query'] === 'string' ? args['query'] : ''
  const limit = typeof args['limit'] === 'number' ? args['limit'] : undefined

  const loaded = loadedToolNames(history)
  const matches = searchDeferredTools(deferred, query, limit, toolSearch)

  // A tool the history already loaded is not reported as loaded again; naming
  // it back tells the model it can call the tool without searching again.
  const alreadyLoaded = matches.filter((tool) => loaded.has(tool.name)).map((tool) => tool.name)
  const fresh = matches.filter((tool) => !loaded.has(tool.name))

  return buildToolSearchResult(query, fresh, alreadyLoaded)
}
