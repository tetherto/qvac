import { isCoremlBundleComponent } from './companions.ts'
import { getEndpointCategory, type EndpointCategory } from './schemas.ts'
import { addDistinguishingTags, addFilenameTokens, baseExportName } from './naming.ts'
import type { DeprecationNotice, ProcessedModel } from './types.ts'

// Published names that were renamed, each mapped to the constant for the file
// it loaded before the rename. Generated as deprecated exports. No catalog
// entry may take one of these names, so an old name never moves to a
// different file.
export const MODEL_EXPORT_COMPATIBILITY_ALIASES: Readonly<Record<string, string>> = {
  // Clashing names that used to be told apart by registry order.
  WAN2_1_I2V_14B_Q4_K_M: 'WAN2_1_I2V_14B_480P_Q4_K_M',
  WAN2_1_I2V_14B_Q4_K_M_1: 'WAN2_1_I2V_14B_720P_Q4_K_M',
  MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0: 'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0',
  VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M: 'VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M',
  VISIONPSY_NANO_460M_MULTIMODAL_Q8_0: 'VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0',
  MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1: 'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0',
  VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M_1: 'VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M',
  VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1: 'VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0',
  OCR_DOCTR: 'OCR_DOCTR_RECOGNIZER',
  OCR_DOCTR_1: 'OCR_DOCTR_DETECTOR',
  TTS_COSYVOICE3_TOKENIZER_COSYVOICE: 'TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES',
  TTS_COSYVOICE3_TOKENIZER_COSYVOICE_1: 'TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB',
  TTS_COSYVOICE3_VOICE_COSYVOICE: 'TTS_COSYVOICE3_VOICE_COSYVOICE_EN',
  TTS_COSYVOICE3_VOICE_COSYVOICE_1: 'TTS_COSYVOICE3_VOICE_COSYVOICE_ZH',
  TTS_COSYVOICE3_VOICE_COSYVOICE_2: 'TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE',
  WHISPER_Q8_0: 'WHISPER_TINY_ACFT_Q8_0',
  WHISPER_Q8_0_1: 'WHISPER_TINY_EN_ACFT_Q8_0',
  // Dictionary files the provider used to export on their own; they now load
  // as one MeCab set through TTS_MECAB_IPADIC_CHATTERBOX, as in the SDK.
  TTS_MECAB_IPADIC_CHATTERBOX_1: 'TTS_MECAB_IPADIC_CHATTERBOX_DICRC',
  TTS_MECAB_IPADIC_CHATTERBOX_2: 'TTS_MECAB_IPADIC_CHATTERBOX_MATRIX',
  TTS_MECAB_IPADIC_CHATTERBOX_3: 'TTS_MECAB_IPADIC_CHATTERBOX_MECABRC',
  TTS_MECAB_IPADIC_CHATTERBOX_4: 'TTS_MECAB_IPADIC_CHATTERBOX_SYS',
  TTS_MECAB_IPADIC_CHATTERBOX_5: 'TTS_MECAB_IPADIC_CHATTERBOX_UNK'
}

const RETIRED_EXPORT_NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries(MODEL_EXPORT_COMPATIBILITY_ALIASES)
)

interface NamedEntry {
  name: string
  fromPath: boolean
}

/**
 * Names every catalog entry. Exported entries are named first, so a
 * companion-only file never takes or blocks a public name. When entries of
 * the same kind would share a name, each takes the registry tags that set it
 * apart (`addDistinguishingTags`) or, when its tags do not, its filename
 * tokens (`addFilenameTokens`). Anything still shared, or a retired name, is
 * an error that names the registry paths involved. Mirrors the SDK catalog.
 */
export function nameCatalogModels(models: ProcessedModel[]): (ProcessedModel & { name: string })[] {
  const named = new Map<ProcessedModel, NamedEntry>()
  const retained = models.filter(isRetainedDeprecated)
  const exported = models.filter((m) => !m.isCompanionOnly && !isRetainedDeprecated(m))

  nameTier(exported, new Set(), named, retained)
  keepRetainedNames(retained, named)
  nameTier(
    models.filter((m) => m.isCompanionOnly),
    new Set([...exported, ...retained].map((m) => named.get(m)!.name)),
    named
  )

  assertDistinctNames(models, named)
  return models.map((m) => ({ ...m, name: named.get(m)!.name }))
}

export function nameActiveExports(
  activeCatalog: ProcessedModel[],
  retained: readonly ProcessedModel[]
): Map<ProcessedModel, string> {
  const named = new Map<ProcessedModel, NamedEntry>()
  nameTier(
    activeCatalog.filter((m) => !m.isCompanionOnly),
    new Set(),
    named,
    retained
  )
  return new Map([...named].map(([model, entry]) => [model, entry.name]))
}

function isRetainedDeprecated(model: ProcessedModel): boolean {
  return model.deprecation !== undefined && model.name !== undefined
}

function keepRetainedNames(
  retained: ProcessedModel[],
  named: Map<ProcessedModel, NamedEntry>
): void {
  for (const model of retained) {
    named.set(model, { name: model.name!, fromPath: false })
  }
}

function docText(value: string): string {
  return value.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim()
}

export function deprecationDoc(notice: DeprecationNotice | undefined): string {
  if (!notice) return ''
  const instead = notice.replacement
    ? `Use \`${notice.replacement}\`.`
    : 'Deprecated in the model registry.'
  const reason = notice.reason ? ` ${docText(notice.reason)}` : ''
  return `/** @deprecated ${instead}${reason} */\n`
}

function baseNameOf(model: ProcessedModel): { name: string; fromPath: boolean } {
  return baseExportName({
    path: model.registryPath,
    engine: model.engine,
    name: model.modelName,
    quantization: model.quantization,
    params: model.params,
    tags: model.tags
  })
}

function shareCatalogName(a: ProcessedModel, b: ProcessedModel): boolean {
  const { name } = baseNameOf(a)
  return (
    a.modelId === b.modelId &&
    baseNameOf(b).name === name &&
    addDistinguishingTags(name, a.quantization, a.tags, [b.tags]) === name &&
    addDistinguishingTags(name, b.quantization, b.tags, [a.tags]) === name
  )
}

function groupSharers(
  bases: readonly { model: ProcessedModel; name: string }[]
): Map<string, ProcessedModel[]> {
  const sharersByName = new Map<string, ProcessedModel[]>()
  for (const { model, name } of bases) {
    sharersByName.set(name, [...(sharersByName.get(name) ?? []), model])
  }
  return sharersByName
}

function sharersThatTagApart(
  model: ProcessedModel,
  sharers: readonly ProcessedModel[],
  unnamedSharers: readonly ProcessedModel[]
): ProcessedModel[] {
  return sharers.filter(
    (other) => !unnamedSharers.includes(other) || !shareCatalogName(model, other)
  )
}

function nameTier(
  tier: ProcessedModel[],
  taken: ReadonlySet<string>,
  named: Map<ProcessedModel, NamedEntry>,
  unnamedSharers: readonly ProcessedModel[] = []
): void {
  const bases = tier.map((m) => ({ model: m, ...baseNameOf(m) }))
  const sharerBases = unnamedSharers.map((m) => ({ model: m, ...baseNameOf(m) }))
  const sharersByName = groupSharers([...bases, ...sharerBases])

  for (const { model, name, fromPath } of bases) {
    const sharers = sharersThatTagApart(model, sharersByName.get(name)!, unnamedSharers)
    if (fromPath || (sharers.length === 1 && !taken.has(name))) {
      named.set(model, { name, fromPath })
      continue
    }
    const othersTags = sharers.filter((other) => other !== model).map((other) => other.tags)
    const tagged = addDistinguishingTags(name, model.quantization, model.tags, othersTags)
    const distinct = tagged !== name ? tagged : addFilenameTokens(name, model.registryPath)
    if (distinct === name) {
      const paths = sharers.map((other) => other.registryPath)
      const others = taken.has(name) ? [...paths, 'an exported model'] : paths
      throw new Error(
        `Model export name collision: ${name} for ${others.join(', ')}. ` +
          `Neither the tags nor the filename of ${model.registryPath} tell it apart; ` +
          'tag it in the registry or give it a naming rule in update-models/naming.ts.'
      )
    }
    named.set(model, { name: distinct, fromPath })
  }
}

// A renamed constant's aliases must follow it: an alias of an alias names
// nothing the catalog exports, so it would silently stop being generated.
export function assertAliasesPointAtConstants(aliases: Readonly<Record<string, string>>): void {
  for (const [legacyName, canonicalName] of Object.entries(aliases)) {
    const next = aliases[canonicalName]
    if (next) {
      throw new Error(
        `Compatibility alias ${legacyName} points to ${canonicalName}, which is itself an ` +
          `alias; point it at ${next}.`
      )
    }
  }
}

function assertDistinctNames(
  models: ProcessedModel[],
  named: Map<ProcessedModel, NamedEntry>
): void {
  assertAliasesPointAtConstants(MODEL_EXPORT_COMPATIBILITY_ALIASES)

  const byName = new Map<string, ProcessedModel[]>()
  for (const model of models) {
    const { name } = named.get(model)!
    const canonical = RETIRED_EXPORT_NAMES.get(name)
    if (canonical) {
      throw new Error(
        `Model export name ${name} for ${model.registryPath} is retired: it stays an alias ` +
          `of ${canonical}, the file it named before. Give this entry another name.`
      )
    }
    byName.set(name, [...(byName.get(name) ?? []), model])
  }

  for (const [name, clashing] of byName) {
    if (clashing.length < 2) continue
    const kind = clashing.some((m) => named.get(m)!.fromPath) ? 'Catalog component' : 'Model export'
    throw new Error(
      `${kind} name collision: ${name} for ${clashing.map((m) => m.registryPath).join(', ')}`
    )
  }
}

export function generateModelsFileContent(models: ProcessedModel[]): string {
  const named = new Map(nameCatalogModels(models).map((m, i) => [models[i]!, m.name]))

  // Derive endpointCategory for every model. Models whose engine has no
  // OpenAI-shaped endpoint in this provider (vad, bci, rerank, …) are excluded
  // from the generated file so consumers can't accidentally pass them to a
  // chat / embedding / transcription / etc. factory. They still exist in the
  // P2P registry and remain reachable via the SDK directly.
  const withCategory: (ProcessedModel & { name: string; endpointCategory: EndpointCategory })[] = []
  const dropped: { name: string; addon: string }[] = []
  let skippedBundleComponents = 0
  for (const m of models) {
    const name = named.get(m)!
    if (isCoremlBundleComponent(m.registryPath)) {
      skippedBundleComponents += 1
      continue
    }
    const endpointCategory = getEndpointCategory(m.engine)
    if (endpointCategory === null) {
      dropped.push({ name, addon: m.addon })
      continue
    }
    withCategory.push({ ...m, name, endpointCategory })
  }

  if (skippedBundleComponents > 0) {
    console.log(`\n⏭️  Skipped ${skippedBundleComponents} Core ML bundle component(s)`)
  }

  if (dropped.length > 0) {
    console.log(`\n⏭️  Skipped ${dropped.length} model(s) with no OpenAI-shaped endpoint:`)
    for (const d of dropped.slice(0, 10)) {
      console.log(`  - ${d.name} (addon=${d.addon})`)
    }
    if (dropped.length > 10) {
      console.log(`  ... and ${dropped.length - 10} more`)
    }
  }

  return generateFileContentWithNames(withCategory)
}

function generateFileContentWithNames(
  modelsWithNames: (ProcessedModel & { name: string; endpointCategory: EndpointCategory })[]
): string {
  const entries = modelsWithNames
    .map((m) => {
      let entry = `  {
    name: "${m.name}",
    src: \`registry://${m.registrySource}/${m.registryPath}\`,
    registryPath: "${m.registryPath}",
    registrySource: "${m.registrySource}",
    blobCoreKey: "${m.blobCoreKey}",
    blobBlockOffset: ${m.blobBlockOffset},
    blobBlockLength: ${m.blobBlockLength},
    blobByteOffset: ${m.blobByteOffset},
    modelId: "${m.modelId}",
    addon: "${m.addon}",
    expectedSize: ${m.expectedSize},
    sha256Checksum: "${m.sha256Checksum}",
    engine: "${m.engine}",
    quantization: "${m.quantization || ''}",
    params: "${m.params || ''}",
    endpointCategory: "${m.endpointCategory}"`

      if (m.shardMetadata) {
        entry += `,\n    shardMetadata: ${JSON.stringify(m.shardMetadata)}`
      }

      if (m.companionSet) {
        entry += `,\n    companionSet: ${JSON.stringify(m.companionSet)}`
      }

      entry += '\n  } as const'
      return entry
    })
    .join(',\n')

  const exported = modelsWithNames.filter((m) => !m.isCompanionOnly)
  const exports = exported
    .map((m) => {
      const i = modelsWithNames.indexOf(m)
      return `${deprecationDoc(m.deprecation)}export const ${m.name}: ModelConstant<"${m.endpointCategory}"> = allModels[${i}];`
    })
    .join('\n')

  // An alias keeps an old export loading the same file. A file that is now
  // part of a model set has no export of its own to point to.
  const aliases = Object.entries(MODEL_EXPORT_COMPATIBILITY_ALIASES)
    .flatMap(([legacyName, canonicalName]) => {
      const i = modelsWithNames.findIndex((m) => m.name === canonicalName)
      const canonical = modelsWithNames[i]
      if (!canonical) return []
      const notice = canonical.isCompanionOnly
        ? 'This file loads as part of a model set, not on its own.'
        : `Use \`${canonicalName}\`. Loads the same model.`
      return [
        `/** @deprecated ${notice} */
export const ${legacyName}: ModelConstant<"${canonical.endpointCategory}"> = { ...allModels[${i}], name: "${legacyName}" };`
      ]
    })
    .join('\n\n')

  return `// THIS FILE IS AUTO-GENERATED BY models/update-models
// DO NOT MODIFY MANUALLY
//
// Run \`npm run update-models\` from the package root to regenerate.

import type { ModelConstant } from './types.js'

export const allModels = [
${entries}
] as const

${exports}
${aliases ? `\n${aliases}\n` : ''}`
}
