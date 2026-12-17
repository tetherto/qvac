import { addDistinguishingTags, addFilenameTokens, baseExportName } from './naming'
import type { DeprecationNotice, ProcessedModel } from './types'

// Published names that were renamed, each mapped to the constant for the file
// it loaded before the rename. Generated as deprecated exports. No catalog
// entry may take one of these names, so an old name never moves to a
// different file.
export const MODEL_EXPORT_COMPATIBILITY_ALIASES = {
  PARAKEET_0_6B_F16: 'PARAKEET_NEMOTRON_0_6B_F16',
  PARAKEET_0_6B_Q4_0: 'PARAKEET_NEMOTRON_0_6B_Q4_0',
  PARAKEET_0_6B_Q8_0: 'PARAKEET_NEMOTRON_0_6B_Q8_0',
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
  WHISPER_Q8_0_1: 'WHISPER_TINY_EN_ACFT_Q8_0'
} as const

const RETIRED_EXPORT_NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries(MODEL_EXPORT_COMPATIBILITY_ALIASES)
)

// tsc-alias rewrites `@/…` specifiers in this file's compiled output,
// including inside the catalog template string. Build the alias at runtime
// so generated catalogs keep source `@/` imports (what Prettier expects).
function catalogAliasSpecifier(modulePath: string) {
  return ['@', '/', modulePath].join('')
}

function docText(value: string): string {
  return value.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim()
}

export function deprecationDoc(notice: DeprecationNotice | undefined): string {
  if (!notice) return ''
  const instead = notice.replacement
    ? `Use \`${assertExportName(notice.replacement)}\`.`
    : 'Deprecated in the model registry.'
  const reason = notice.reason ? ` ${docText(notice.reason)}` : ''
  return `/** @deprecated ${instead}${reason} */\n`
}

function jsString(value: string): string {
  return JSON.stringify(value)
}

function assertExportName(name: string): string {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
    throw new Error(`Invalid model export name: ${JSON.stringify(name)}`)
  }
  return name
}

export function generateModelsFileContent(models: ProcessedModel[]): string {
  return generateFileContentWithNames(nameCatalogModels(models))
}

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
 * an error that names the registry paths involved.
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

function generateFileContentWithNames(
  modelsWithNames: (ProcessedModel & { name: string })[]
): string {
  const entries = modelsWithNames
    .map((m) => {
      const addonAlias = m.addon
      let entry = `  {
    name: ${jsString(m.name)},
    registryPath: ${jsString(m.registryPath)},
    registrySource: ${jsString(m.registrySource)},
    blobCoreKey: ${jsString(m.blobCoreKey)},
    blobBlockOffset: ${m.blobBlockOffset},
    blobBlockLength: ${m.blobBlockLength},
    blobByteOffset: ${m.blobByteOffset},
    modelId: ${jsString(m.modelId)},
    addon: ${jsString(addonAlias)},
    expectedSize: ${m.expectedSize},
    sha256Checksum: ${jsString(m.sha256Checksum)},
    engine: ${jsString(m.engine)},
    quantization: ${jsString(m.quantization || '')},
    params: ${jsString(m.params || '')}`

      if (m.shardMetadata) {
        entry += `,\n    shardMetadata: ${JSON.stringify(m.shardMetadata)}`
      }

      if (m.companionSet) {
        entry += `,\n    companionSet: ${JSON.stringify(m.companionSet)}`
      }

      entry += '\n  }'
      return entry
    })
    .join(',\n')

  const exports = modelsWithNames
    .filter((m) => !m.isCompanionOnly)
    .map((m) => {
      const i = modelsWithNames.indexOf(m)
      const exportName = assertExportName(m.name)
      return `${deprecationDoc(m.deprecation)}export const ${exportName} = {
  name: ${jsString(exportName)},
  src: \`registry://\${models[${i}].registrySource}/\${models[${i}].registryPath}\`,
  registryPath: models[${i}].registryPath,
  registrySource: models[${i}].registrySource,
  blobCoreKey: models[${i}].blobCoreKey,
  blobBlockOffset: models[${i}].blobBlockOffset,
  blobBlockLength: models[${i}].blobBlockLength,
  blobByteOffset: models[${i}].blobByteOffset,
  modelId: models[${i}].modelId,
  expectedSize: models[${i}].expectedSize,
  sha256Checksum: models[${i}].sha256Checksum,
  addon: models[${i}].addon,
  engine: models[${i}].engine,
  quantization: models[${i}].quantization,
  params: models[${i}].params,
} as const;`
    })
    .join('\n\n')

  // An alias spreads its canonical export, so only exported targets qualify.
  const liveAliases = Object.entries(MODEL_EXPORT_COMPATIBILITY_ALIASES).filter(
    ([, canonicalName]) =>
      modelsWithNames.some((model) => model.name === canonicalName && !model.isCompanionOnly)
  )

  const compatibilityAliases = liveAliases
    .map(
      ([
        legacyName,
        canonicalName
      ]) => `/** @deprecated Use \`${assertExportName(canonicalName)}\`. Loads the same model. */
export const ${assertExportName(legacyName)} = {
  ...${assertExportName(canonicalName)},
  name: ${jsString(legacyName)},
} as const;`
    )
    .join('\n\n')

  const compatibilityAliasLookupEntries = liveAliases
    .map(([legacyName]) => `  ${jsString(legacyName)}: ${assertExportName(legacyName)},`)
    .join('\n')

  return `// THIS FILE IS AUTO-GENERATED BY models/update-models
// DO NOT MODIFY MANUALLY

import type {
  ModelRegistryEngine,
  ModelRegistryEntryAddon,
} from "${catalogAliasSpecifier('schemas/registry')}";
import type { ENGINE_TO_ADDON } from "${catalogAliasSpecifier('schemas/engine-addon-map')}";

type AddonOfEngine<E extends ModelRegistryEngine> = (typeof ENGINE_TO_ADDON)[E];

export type RegistryItem = {
  name: string;
  registryPath: string;
  registrySource: string;
  blobCoreKey: string;
  blobBlockOffset: number;
  blobBlockLength: number;
  blobByteOffset: number;
  modelId: string;
  addon: ModelRegistryEntryAddon;
  expectedSize: number;
  sha256Checksum: string;
  engine: ModelRegistryEngine;
  quantization: string;
  params: string;
  shardMetadata?: readonly {
    filename: string;
    expectedSize: number;
    sha256Checksum: string;
    blobCoreKey: string;
    blobBlockOffset: number;
    blobBlockLength: number;
    blobByteOffset: number;
  }[];
  companionSet?: {
    setKey: string;
    primaryKey: string;
    files: readonly {
      key: string;
      registryPath: string;
      registrySource: string;
      targetName: string;
      expectedSize: number;
      sha256Checksum: string;
      blobCoreKey: string;
      blobBlockOffset: number;
      blobBlockLength: number;
      blobByteOffset: number;
      primary?: boolean;
    }[];
  };
};

/** Generic so callers can preserve per-constant literals: \`ModelConstant<"llamacpp-completion">\`. */
export type ModelConstant<
  TEngine extends ModelRegistryEngine = ModelRegistryEngine,
> = {
  name: string;
  src: string;
  registryPath: string;
  registrySource: string;
  blobCoreKey: string;
  blobBlockOffset: number;
  blobBlockLength: number;
  blobByteOffset: number;
  modelId: string;
  expectedSize: number;
  sha256Checksum: string;
  addon: AddonOfEngine<TEngine>;
  engine: TEngine;
  quantization: string;
  params: string;
};

export const models = [
${entries}
] as const satisfies readonly RegistryItem[];

// Individual model constants for direct import/use with loadModel
// These contain all metadata and can be used directly: loadModel({ modelSrc: WHISPER_TINY, ... })
${exports}

${compatibilityAliases}

/**
 * The built-in catalog as \`readonly RegistryItem[]\`. Search this instead of
 * \`models\`: past about 1000 entries, combining a \`find\` over the const
 * tuple with another type, as in \`find(...) ?? fallback\`, makes TypeScript
 * reduce one object type per entry and fail with TS2590 ("union type that is
 * too complex").
 */
export const catalog: readonly RegistryItem[] = models;

const modelNameCompatibilityAliases: Readonly<Record<string, RegistryItem>> = {
${compatibilityAliasLookupEntries}
};

/**
 * Looks up a model in the built-in catalog by its constant name.
 *
 * @param name - The model constant name (e.g. \`"WHISPER_TINY"\`) to look up.
 * @returns The matching \`RegistryItem\`, or \`undefined\` when no catalog entry has that name.
 */
export function getModelByName(name: string): RegistryItem | undefined {
  return catalog.find((model) => model.name === name) ?? modelNameCompatibilityAliases[name];
}

/**
 * Looks up a model in the built-in catalog by its registry path.
 *
 * @param registryPath - Registry-relative path of the model to look up.
 * @returns The matching \`RegistryItem\`, or \`undefined\` when no catalog entry has that registry path.
 */
export function getModelByPath(registryPath: string): RegistryItem | undefined {
  return catalog.find((model) => model.registryPath === registryPath);
}

/**
 * Looks up a model in the built-in catalog by model file ID and blob core key.
 *
 * @param modelId - The model file ID to match against the catalog.
 * @param blobCoreKey - The Hyperdrive blob core key to match against the catalog.
 * @returns The matching \`RegistryItem\`, or \`undefined\` when no catalog entry has both the given \`modelId\` and \`blobCoreKey\`.
 */
export function getModelBySrc(modelId: string, blobCoreKey: string): RegistryItem | undefined {
  return catalog.find((model) => model.modelId === modelId && model.blobCoreKey === blobCoreKey);
}
`
}
