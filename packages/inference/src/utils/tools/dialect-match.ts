import type { ToolDialect } from '@/schemas/index'

// Type imports only: `.github/scripts/check-tool-dialects.mjs` runs this file
// under Node without a build.

// GGUF writers put `general.architecture` first, ahead of the tokenizer arrays
// that make a header large, so a key past this point is not worth the read.
export const ARCHITECTURE_SCAN_BYTES = 1024 * 1024

/**
 * The tool-call dialect a model's registry name or file name points to, or
 * undefined when neither matches a known pattern.
 */
export function matchToolDialectFromName(
  name: string | undefined,
  path: string
): ToolDialect | undefined {
  const basename = path.toLowerCase().split(/[/\\]/).pop() ?? ''
  const tag = `${(name ?? '').toLowerCase()}|${basename}`

  if (/qwen3[._-]?[568](?![a-z0-9])/.test(tag)) return 'qwen35'
  if (/gemma[-_]?4(?=[^a-z0-9]|$)/.test(tag)) return 'gemma4'
  if (/gpt[_-]?oss/.test(tag)) return 'harmony'
  if (/deepseek[-_. ]?v(?:4|3[._-]?2)(?![0-9])/.test(tag)) return 'dsml'
  if (/lfm[_-]?\d/.test(tag)) return 'pythonic'
  if (/inkling/.test(tag)) return 'inkling'
  if (/glimmer/.test(tag)) return 'glimmer'
  // Not a size: `glm-4-9b` is GLM-4, whose calls are not key/value pairs.
  if (/glm[-_.]?(?:4[._-]?[5-9]|5)(?![0-9]|b(?![a-z]))/.test(tag)) return 'glm'
  return undefined
}

const ARCHITECTURE_DIALECTS = new Map<string, ToolDialect>([
  ['qwen35', 'qwen35'],
  ['qwen35moe', 'qwen35'],
  ['qwen4exp', 'qwen35'],
  ['gemma4', 'gemma4'],
  ['gpt-oss', 'harmony'],
  ['deepseek32', 'dsml'],
  ['deepseek4', 'dsml'],
  ['deepseek41', 'dsml'],
  ['lfm2', 'pythonic'],
  ['lfm2moe', 'pythonic'],
  ['inkling2', 'inkling'],
  ['inkling2_loop', 'inkling'],
  ['muse-glimmer', 'glimmer'],
  ['glm4moe', 'glm'],
  ['glm5-next', 'glm']
])

/**
 * Architectures whose chat templates write calls the default "hermes" chain
 * parses: `<tool_call>{"name": …, "arguments": …}</tool_call>`, or Llama 3.x's
 * bare `{"name": …, "parameters": …}`. Mistral models also use `llama` and write
 * `[TOOL_CALLS]`, which no dialect parses.
 */
export const DEFAULT_DIALECT_ARCHITECTURES: ReadonlySet<string> = new Set([
  'llama',
  'qwen2',
  'qwen3',
  'qwen3moe',
  'qwen3vl',
  'smollm3'
])

/** The tool-call dialect mapped to a GGUF `general.architecture`, if any. */
export function matchToolDialectFromArchitecture(
  architecture: string | undefined
): ToolDialect | undefined {
  return architecture === undefined ? undefined : ARCHITECTURE_DIALECTS.get(architecture)
}

/**
 * What decided the dialect. `unknown`: neither the name nor the architecture
 * is known, so "hermes" is a guess.
 */
export type ToolDialectSource = 'name' | 'architecture' | 'default' | 'unknown'

export type ToolDialectMatch = {
  dialect: ToolDialect
  source: ToolDialectSource
}

/** Resolves the dialect from the name, the file name, then the architecture. */
export function classifyToolDialect(
  name: string | undefined,
  path: string,
  architecture: string | undefined
): ToolDialectMatch {
  const byName = matchToolDialectFromName(name, path)
  if (byName) return { dialect: byName, source: 'name' }
  const byArchitecture = matchToolDialectFromArchitecture(architecture)
  if (byArchitecture) return { dialect: byArchitecture, source: 'architecture' }
  if (architecture !== undefined && DEFAULT_DIALECT_ARCHITECTURES.has(architecture)) {
    return { dialect: 'hermes', source: 'default' }
  }
  return { dialect: 'hermes', source: 'unknown' }
}
