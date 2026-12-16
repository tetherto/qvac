import type { ModelConstant } from '@qvac/inference/models'
import * as registry from '@qvac/inference/models'

/**
 * One models.json entry. A compatibility alias (a renamed model's constant
 * kept exported under its old name) also carries `deprecated` and the export
 * name of the constant that replaced it.
 */
export type ModelsRegistryEntry = ModelConstant & {
  deprecated?: true
  replacedBy?: string
}

function isModelConstant(value: unknown): value is ModelConstant {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as ModelConstant).src === 'string'
  )
}

function catalogNames(namespace: Record<string, unknown>): Set<string> {
  const models = namespace['models']
  if (!Array.isArray(models)) {
    throw new Error('@qvac/inference/models does not export its `models` catalog array')
  }
  return new Set(models.map((model: { name: string }) => model.name))
}

function fileKey(constant: ModelConstant): string {
  return `${constant.registrySource}/${constant.registryPath}`
}

/**
 * JSON export of every named model constant in `@qvac/inference/models`
 * (`QWEN3_600M_INST_Q4`, `BCI_EMBEDDER`, ...) — the same constants JS
 * consumers import directly and pass as `modelSrc`
 * (`loadModel({ modelSrc: QWEN3_600M_INST_Q4, ... })`). Only the ~440
 * promoted-to-a-named-export entries are included, not the full ~780-entry
 * `models` array — entries without a name aren't meant for direct import in
 * JS either.
 *
 * A named constant whose `name` is not a `models[].name` is a compatibility
 * alias: `{ ...NEW_NAME, name: 'OLD_NAME' }`, kept after a rename. Its entry
 * is marked `deprecated` and `replacedBy` the canonical constant for the same
 * registry file, so generated clients can deprecate it. An alias with no such
 * constant, or more than one, fails the export.
 *
 * This is a separate artifact from schema.json/manifest.json: it's a static
 * data catalog, not part of the RPC wire contract, but it lives alongside
 * them in contract/ for the same reason — a language-neutral build artifact
 * downstream client generators (starting with Python) consume.
 */
export function buildModelsRegistry(
  namespace: Record<string, unknown> = registry as Record<string, unknown>
): Record<string, ModelsRegistryEntry> {
  const entries = Object.entries(namespace).filter(function (entry): entry is [
    string,
    ModelConstant
  ] {
    return isModelConstant(entry[1])
  })
  entries.sort(function (a, b) {
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
  })

  const canonicalNames = catalogNames(namespace)
  const canonicalByFile = new Map<string, string[]>()
  for (const [exportName, constant] of entries) {
    if (!canonicalNames.has(constant.name)) continue
    const key = fileKey(constant)
    canonicalByFile.set(key, [...(canonicalByFile.get(key) ?? []), exportName])
  }

  return Object.fromEntries(
    entries.map(function ([exportName, constant]): [string, ModelsRegistryEntry] {
      if (canonicalNames.has(constant.name)) return [exportName, constant]
      const replacements = canonicalByFile.get(fileKey(constant)) ?? []
      const replacement = replacements.length === 1 ? replacements[0] : undefined
      if (replacement === undefined) {
        throw new Error(
          `${exportName} is a compatibility alias (its name is not in the models catalog), so ` +
            `exactly one canonical constant must load ${fileKey(constant)}; found ` +
            (replacements.length === 0 ? 'none' : replacements.join(', '))
        )
      }
      return [exportName, { ...constant, deprecated: true, replacedBy: replacement }]
    })
  )
}
