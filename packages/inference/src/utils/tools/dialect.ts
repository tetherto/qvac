import type { ToolDialect } from '@/schemas/index'
import { readGgufArchitecture } from '@/utils/gguf-architecture'
import {
  classifyToolDialect,
  matchToolDialectFromName,
  type ToolDialectMatch
} from '@/utils/tools/dialect-match'

export {
  DEFAULT_DIALECT_ARCHITECTURES,
  classifyToolDialect,
  matchToolDialectFromArchitecture,
  matchToolDialectFromName,
  type ToolDialectMatch,
  type ToolDialectSource
} from '@/utils/tools/dialect-match'

/**
 * Resolves a model's tool-call dialect and what decided it. The GGUF header is
 * read only when the name does not match; `architecture` is set when it was.
 */
export async function resolveToolDialectMatch(
  name: string | undefined,
  path: string
): Promise<ToolDialectMatch & { architecture?: string }> {
  const byName = matchToolDialectFromName(name, path)
  if (byName) return { dialect: byName, source: 'name' }
  const architecture = await readGgufArchitecture(path)
  const match = classifyToolDialect(name, path, architecture)
  return architecture === undefined ? match : { ...match, architecture }
}

/** The tool-call dialect for a model. Bypass with `completion({ toolDialect })`. */
export async function resolveToolDialect(
  name: string | undefined,
  path: string
): Promise<ToolDialect> {
  return (await resolveToolDialectMatch(name, path)).dialect
}
