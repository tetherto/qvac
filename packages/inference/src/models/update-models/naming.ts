import { getAddonFromEngine } from '../../surface'
import type { ModelRegistryEngine } from '../../surface'
import { COREML_BUNDLE_COMPONENT_RE } from './companions'
import { detectShardedModel } from './shards'
import type { ExportNameInput } from './types'

// Normalizes a name part to a valid JS export name fragment.
// Strips ggml/gguf prefixes, shortens "instruct" to "inst",
// and uppercases with underscore separators.
export function cleanPart(p: string): string {
  if (!p) return ''
  return p
    .replace(/ggml-?/gi, '')
    .replace(/gguf-?/gi, '')
    .replace(/instruct/gi, 'inst')
    .replace(/^-+|-+$/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
}

// Generates a unique export constant name for a model based on its
// registry metadata, engine type, tags, and filename.
export function generateExportName({
  path: registryPath,
  engine,
  name: modelName,
  quantization,
  params,
  tags,
  usedNames
}: ExportNameInput): string {
  let addon = getAddonFromEngine(engine)

  // Override addon classification when tags clearly indicate a different type.
  // e.g. SmolVLM2 f16 uses translation-llamacpp engine (→nmt) but is actually a multimodal LLM.
  if (addon === 'nmt' && tags.some((t) => t === 'generation' || t === 'multimodal')) {
    addon = 'llm'
  }

  const componentName = getStableComponentName(addon, registryPath)
  if (componentName) {
    if (usedNames.has(componentName)) {
      throw new Error(`Catalog component name collision: ${componentName} for ${registryPath}`)
    }
    usedNames.add(componentName)
    return componentName
  }

  let exportName = ''

  const filename = decodeURIComponent(registryPath.split('/').pop() || registryPath)
  const lowerFilename = filename.toLowerCase()
  const lowerPath = registryPath.toLowerCase()

  // Extract structured info from tags array.
  // Tags typically contain: [function, type, modelName, langPair/other]
  const tagType = tags[1] || ''
  const tagName = tags[2] || ''
  const tagExtra = tags[3] || ''

  exportName = generateBaseName({
    addon,
    engine,
    filename,
    lowerFilename,
    lowerPath,
    modelName,
    quantization,
    params,
    tagType,
    tagName,
    tagExtra,
    tags
  })

  exportName = exportName.replace(/^_+|_+$/g, '').replace(/_+/g, '_')

  // Models QVAC trained carry the shared `qvac` tag. Prefix their names so they
  // stay apart from the upstream builds they were tuned from.
  if (tags.includes('qvac')) {
    exportName = exportName.startsWith('MMPROJ_')
      ? `MMPROJ_QVAC_${exportName.slice('MMPROJ_'.length)}`
      : `QVAC_${exportName}`
  }

  // Add suffix for metadata files (tensors.txt are shard metadata, not actual models)
  if (lowerFilename.endsWith('.tensors.txt')) {
    exportName = `${exportName}_TENSORS`
  }

  // Add SHARD suffix for sharded models
  if (detectShardedModel(filename).isSharded) {
    exportName = `${exportName}_SHARD`
  }

  return resolveCollision(exportName, quantization, usedNames)
}

function getStableComponentName(addon: string, registryPath: string): string {
  if (addon === 'nmt') {
    // Bergamot's metadata filename is shared by every language pack.
    const pack = registryPath.match(/(?:^|\/)(bergamot-[^/]+(?:\/[^/]+)*)\/metadata\.json$/i)
    return pack ? normalizeComponentName(`${pack[1]}_METADATA`) : ''
  }

  if (addon !== 'diffusion' && addon !== 'parakeet' && addon !== 'audiogen') return ''
  const bundle = COREML_BUNDLE_COMPONENT_RE.exec(registryPath)
  if (!bundle) return ''

  const [, stem, kind, component] = bundle
  // Preserve the existing TranscribePsy EU component names.
  if (
    addon === 'parakeet' &&
    kind?.toLowerCase() === 'mlmodelc' &&
    /^transcribepsy-250m-eu-(?:decoder|encoder-shared)$/i.test(stem!)
  ) {
    return normalizeComponentName(`parakeet_${stem}_${component}`)
  }

  // A date or pinned revision distinguishes builds without tying their names
  // to the storage prefix. Use the raw path because S3 keys can contain '%'.
  const parent = `/${registryPath.slice(0, bundle.index)}`
  const versionedPrefix =
    parent.match(/^.*\/(\d{4}-\d{2}-\d{2}(?:\/.*)?)$/)?.[1] ??
    parent.match(/\/(resolve\/[^/]+(?:\/.*)?)$/)?.[1]
  // The addon leads so families stay apart and no name starts with a digit.
  return normalizeComponentName(
    [addon, versionedPrefix, stem, kind, component].filter(Boolean).join('/')
  )
}

function normalizeComponentName(path: string): string {
  return path
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

// Resolves name collisions by appending quantization or a sequential counter.
function resolveCollision(
  exportName: string,
  quantization: string,
  usedNames: Set<string>
): string {
  let finalName = exportName || 'UNKNOWN_MODEL'

  if (usedNames.has(finalName) && quantization) {
    const cleanedQuant = cleanPart(quantization)
    // Only append quantization if it's not already at the end of the name
    if (cleanedQuant && !exportName.endsWith(cleanedQuant)) {
      const withQuant = `${exportName}_${cleanedQuant}`
      if (!usedNames.has(withQuant)) {
        finalName = withQuant
      }
    }
  }

  let counter = 1
  while (usedNames.has(finalName)) {
    finalName = `${exportName}_${counter++}`
  }
  if (counter > 1) {
    console.warn(
      `⚠️  Name collision: ${exportName} → ${finalName} (positional counter; the source entries need distinguishing tags)`
    )
  }

  usedNames.add(finalName)
  return finalName
}

// --- Per-addon naming strategies ---

interface BaseNameInput {
  addon: string
  engine: ModelRegistryEngine
  filename: string
  lowerFilename: string
  lowerPath: string
  modelName: string
  quantization: string
  params: string
  tagType: string
  tagName: string
  tagExtra: string
  tags: string[]
}

function generateBaseName(input: BaseNameInput): string {
  const { addon, lowerFilename } = input

  // Detect VAD Silero before whisper (same engine, different model type)
  if (lowerFilename.includes('silero')) {
    return generateVadSileroName(input)
  }

  switch (addon) {
    case 'whisper':
      return generateWhisperName(input)
    case 'bci':
      return generateBciName(input)
    case 'vad':
      return generateVadName(input)
    case 'nmt':
      return generateNmtName(input)
    case 'llm':
      return generateLlmName(input)
    case 'embeddings':
      return generateEmbeddingsName(input)
    case 'tts':
      return generateTtsName(input)
    case 'ocr':
      return generateOcrName(input)
    case 'moss-transcribe':
      return cleanPart(input.filename.replace(/\.gguf$/, ''))
    case 'parakeet':
      return generateParakeetName(input)
    case 'diffusion':
      return generateDiffusionName(input)
    case 'audiogen':
      return generateAudioGenName(input)
    case 'vla':
      return generateVlaName(input)
    default:
      return cleanPart(input.filename.replace(/\.\w+$/, ''))
  }
}

function generateAudioGenName({ filename }: BaseNameInput): string {
  const modelName = cleanPart(filename.replace(/\.\w+$/, ''))
  return `AUDIOGEN_${modelName}`
}

// VLA filenames alone don't always identify the model: the single- and
// multi-embodiment GR00T conversions ship the same `groot-<quant>.gguf`
// filename and differ only in `params`/tags, which the default filename-based
// name can't see (it would collide into a positional `_1` suffix). Mark
// multi-embodiment models by splicing MULTI after the family token
// (GROOT_Q8_VF16 → GROOT_MULTI_Q8_VF16); everything else keeps the exact
// default-case name so existing VLA constants don't rename.
function generateVlaName({ filename, tags }: BaseNameInput): string {
  const base = cleanPart(filename.replace(/\.\w+$/, ''))
  if (!tags.includes('multi-embodiment') || base.includes('MULTI')) {
    return base
  }
  const [family, ...rest] = base.split('_')
  return [family, 'MULTI', ...rest].join('_')
}

function generateVadSileroName({ filename }: BaseNameInput): string {
  const versionMatch = filename.match(/v(\d+\.\d+\.\d+)/i)
  const version = versionMatch ? versionMatch[1]! : ''
  const nameParts = ['SILERO', version].filter((p) => p && p !== '')
  return `VAD_${nameParts.map(cleanPart).join('_')}`
}

function generateWhisperName({ filename, lowerFilename, quantization }: BaseNameInput): string {
  // Extract language from filename prefix (e.g. "de-tiny-ggml-model-f16.bin")
  const langPrefixMatch = filename.match(/^([a-z]{2})-/i)
  // Detect English-only models from ".en" or ".en-" in filename
  const isEnglishOnly = /\.en[-.]/.test(lowerFilename) || lowerFilename.endsWith('.en.bin')

  // Extract size from filename
  const sizeMatch = filename.match(/\b(tiny|base|small|medium|large(?:-v[0-9]+)?(?:-turbo)?)\b/i)
  const modelSize = sizeMatch ? sizeMatch[1]! : ''

  // Extract quant from filename (f16, q8_0, etc.)
  const quantMatch = filename.match(/[-_](f16|q[0-9]+[_][0-9]+|q8)\b/i)
  const fileQuant = quantMatch ? quantMatch[1]! : quantization

  const nameParts: string[] = []

  if (langPrefixMatch) {
    const langCode = langPrefixMatch[1]!.toLowerCase()
    const langMap: Record<string, string> = {
      de: 'GERMAN',
      es: 'SPANISH',
      fr: 'FRENCH',
      it: 'ITALIAN',
      ja: 'JAPANESE',
      pt: 'PORTUGUESE',
      ru: 'RUSSIAN',
      nb: 'NORWEGIAN',
      en: 'ENGLISH'
    }
    const langName = langMap[langCode] || langCode.toUpperCase()
    nameParts.push(langName)
  } else if (isEnglishOnly) {
    nameParts.push('EN')
  }

  if (modelSize) nameParts.push(modelSize)
  if (fileQuant) nameParts.push(fileQuant)

  return `WHISPER_${nameParts.map(cleanPart).join('_')}`
}

function generateBciName({ filename, quantization }: BaseNameInput): string {
  // Strip the engine/format prefix and a leading "BCI" token so role names
  // like "bci-embedder.bin" / "ggml-bci-windowed.bin" become EMBEDDER /
  // WINDOWED before we re-prefix with BCI_.
  const role = cleanPart(filename.replace(/\.\w+$/, '')).replace(/^BCI_?/, '')
  const nameParts = [role, quantization].filter((p) => p && p !== '')
  return `BCI_${nameParts.map(cleanPart).join('_')}`
}

function generateVadName({ filename, tagType, tagName }: BaseNameInput): string {
  const versionMatch = filename.match(/v(\d+\.\d+\.\d+)/i)
  const version = versionMatch ? versionMatch[1]! : ''
  const typeName = tagType || tagName || 'SILERO'
  const nameParts = [typeName, version].filter((p) => p && p !== '')
  return `VAD_${nameParts.map(cleanPart).join('_')}`
}

function generateNmtName(input: BaseNameInput): string {
  const { lowerPath, lowerFilename } = input

  const translatePsyNano = generateNmtTranslatePsyNanoName(input)
  if (translatePsyNano) return translatePsyNano

  if (lowerPath.includes('salamandra') || lowerFilename.includes('salamandra')) {
    return generateNmtSalamandraName(input)
  }
  if (lowerPath.includes('indictrans') || lowerFilename.includes('indictrans')) {
    return generateNmtIndictransName(input)
  }
  if (lowerPath.includes('bergamot') || lowerFilename.includes('bergamot')) {
    return generateNmtBergamotName(input)
  }

  const nameParts = [input.modelName, input.quantization].filter((p) => p && p !== '')
  return `NMT_${nameParts.map(cleanPart).join('_')}`
}

// TranslatePsy-AfriNano / -EuroNano publish one multilingual Bergamot pack per
// direction and size, all with the same pair-less filenames
// (`<repo>/resolve/<sha>/<en-xx|xx-en>/<Base|BaseMemory|Tiny>/intgemm/model.intgemm.alphas.bin`
// beside `vocab.spm` and `lex.50.50.<enxx|xxen>.s2t.bin`), so the name comes from
// the path: TRANSLATEPSY_AFRINANO_EN_XX_BASE, its _VOCAB / _LEX companions, etc.
const TRANSLATEPSY_NANO_PATH_RE =
  /(?:^|\/)translatepsy-(afrinano|euronano)\/(?:.+\/)?(en-xx|xx-en)\/(base|basememory|tiny)\/intgemm\/[^/]+$/
const TRANSLATEPSY_NANO_SIZES: Record<string, string> = {
  base: 'BASE',
  basememory: 'BASE_MEMORY',
  tiny: 'TINY'
}

function generateNmtTranslatePsyNanoName({ lowerPath, lowerFilename }: BaseNameInput): string {
  const match = lowerPath.match(TRANSLATEPSY_NANO_PATH_RE)
  if (!match?.[1] || !match[2] || !match[3]) return ''

  let suffix = ''
  if (lowerFilename === 'vocab.spm') {
    suffix = '_VOCAB'
  } else if (lowerFilename.startsWith('lex.')) {
    suffix = '_LEX'
  } else if (lowerFilename !== 'model.intgemm.alphas.bin') {
    suffix = `_${cleanPart(lowerFilename.replace(/\.\w+$/, ''))}`
  }

  const direction = match[2] === 'en-xx' ? 'EN_XX' : 'XX_EN'
  return `TRANSLATEPSY_${match[1].toUpperCase()}_${direction}_${TRANSLATEPSY_NANO_SIZES[match[3]]}${suffix}`
}

function generateNmtSalamandraName({ filename }: BaseNameInput): string {
  const base = filename.replace(/\.\w+$/, '').replace(/-\d{5}-of-\d{5}/, '')
  return cleanPart(base)
}

function generateNmtIndictransName({ filename, quantization }: BaseNameInput): string {
  const langMatch = filename.match(/(en-indic|indic-en|indic-indic)/i)
  const langDir = langMatch ? langMatch[1]! : ''
  const langMap: Record<string, string> = {
    'en-indic': 'EN_HI',
    'indic-en': 'HI_EN',
    'indic-indic': 'HI_HI'
  }
  const langPair = langMap[langDir.toLowerCase()] || cleanPart(langDir)

  const sizeMatch = filename.match(/(\d+[MB])/i)
  const size = sizeMatch ? sizeMatch[1]! : ''

  const nameParts = [langPair, 'INDIC', size, quantization].filter((p) => p && p !== '')
  return `MARIAN_${nameParts.map(cleanPart).join('_')}`
}

function generateNmtBergamotName({ filename }: BaseNameInput): string {
  const langMatch = filename.match(/[.]([a-z]{2,4})[.]/i)
  let langPair = ''
  if (langMatch) {
    const code = langMatch[1]!
    if (code.length === 4) {
      langPair = `${code.slice(0, 2).toUpperCase()}_${code.slice(2).toUpperCase()}`
    } else {
      langPair = code.toUpperCase()
    }
  }

  let suffix = ''
  if (filename.startsWith('model.')) {
    suffix = ''
  } else if (filename.match(/^vocab\./)) {
    suffix = '_VOCAB'
  } else if (filename.match(/^srcvocab\./)) {
    suffix = '_SRCVOCAB'
  } else if (filename.match(/^trgvocab\./)) {
    suffix = '_TRGVOCAB'
  } else if (filename.startsWith('lex.')) {
    suffix = '_LEX'
  } else if (filename === 'metadata.json') {
    suffix = '_METADATA'
  }

  return `BERGAMOT_${langPair}${suffix}`
}

function generateLlmName({
  filename,
  tagType,
  tagName,
  modelName,
  quantization,
  params
}: BaseNameInput): string {
  const type = tagType || ''
  const name = tagName || modelName || ''
  const isMMProj = filename.includes('mmproj')

  // Try to extract model family from filename to recover version info
  // that tags may omit (e.g., tag "qwen" but filename "Qwen3-1.7B-...")
  let familyName = name
  if (params) {
    const parseFn = filename
      .replace(/^mmproj[-_]/i, '')
      .replace(/\.tensors\.txt$/, '')
      .replace(/\.\w+$/, '')
      .replace(/-\d{5}-of-\d{5}/, '')
    const paramsEsc = params.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const familyMatch = parseFn.match(new RegExp(`^(.+?)[-_]${paramsEsc}`, 'i'))
    if (familyMatch?.[1]) {
      const candidate = familyMatch[1]
      // Use filename family only if it extends the tag name
      // Strip common engine/format suffixes from tag before comparing
      const tagCore = name.replace(/[-_](ggml|cpp|onnx|llamacpp|metal)$/i, '')
      const cleanedCandidate = candidate.replace(/[-_.]/g, '').toLowerCase()
      const cleanedTagCore = tagCore.replace(/[-_.]/g, '').toLowerCase()
      if (
        cleanedCandidate.startsWith(cleanedTagCore) &&
        cleanedCandidate.length >= cleanedTagCore.length
      ) {
        familyName = candidate
      }
    }
  }

  const familyTokens = cleanPart(familyName).split('_')
  // Avoid duplicating params when the registry model name already ends with
  // the same size (for example, Qwen3-4B + 4B).
  const paramsAlreadyIncluded =
    params !== '' && familyTokens[familyTokens.length - 1] === cleanPart(params)
  const nameParts = [familyName, paramsAlreadyIncluded ? '' : params, type, quantization].filter(
    (p) => p && p !== ''
  )
  let exportName = nameParts.map(cleanPart).join('_')

  if (isMMProj) {
    exportName = 'MMPROJ_' + exportName
  }

  return exportName
}

function generateEmbeddingsName({
  tagName,
  modelName,
  params,
  quantization
}: BaseNameInput): string {
  const name = tagName || modelName || ''
  const nameParts = [name, params, quantization].filter((p) => p && p !== '')
  return nameParts.map(cleanPart).join('_')
}

function generateTtsName({
  filename,
  tagName,
  modelName,
  tagExtra,
  tagType,
  quantization,
  tags
}: BaseNameInput): string {
  const name = tagName || modelName || ''
  const language = tagExtra || ''
  const type = tagType || ''
  const variant = tags.includes('fused') ? 'fused' : ''
  const nameParts = [name, language, type, variant, quantization].filter((p) => p && p !== '')
  let exportName = `TTS_${nameParts.map(cleanPart).join('_')}`
  if (filename.endsWith('.onnx.json') || filename.includes('config.json')) {
    exportName = exportName + '_CONFIG'
  }
  if (filename.endsWith('.onnx_data')) {
    exportName = exportName + '_DATA'
  }
  return exportName
}

function generateOcrName({ filename, tagName, modelName, tagExtra }: BaseNameInput): string {
  const name = tagName || modelName || ''
  const language = tagExtra || ''
  let fileType = ''
  if (filename.includes('detector')) {
    fileType = 'DETECTOR'
  } else if (filename.includes('recognizer')) {
    fileType = 'RECOGNIZER'
  }
  const nameParts = [name, language, fileType].filter((p) => p && p !== '')
  return `OCR_${nameParts.map(cleanPart).join('_')}`
}

function generateDiffusionName({
  filename,
  modelName,
  quantization,
  params,
  tags
}: BaseNameInput): string {
  // VAE / auxiliary models (tagged "vae" instead of "generation")
  if (tags.includes('vae')) {
    const name = cleanPart(modelName || 'SD')
    // Related VAEs can share a model name (LTX ships audio + video VAEs), so
    // splice in a type tag. Tag order is a convention, not a contract, so take
    // the first non-'vae' tag that isn't included in the family name.
    for (const tag of tags) {
      const type = cleanPart(tag)
      if (!type || type === 'VAE' || `_${name}_`.includes(`_${type}_`)) continue
      return `${name}_${type}_VAE`
    }
    return `${name}_VAE`
  }

  // A tokenizer (tagged 'tokenizer') is named after its model like a VAE,
  // since its filename is generic
  if (tags.includes('tokenizer')) return `${cleanPart(modelName)}_TOKENIZER`

  // Extract family name from filename
  let family = filename
    .replace(/\.\w+$/, '')
    .replace(/^stable-diffusion-xl/i, 'SDXL')
    .replace(/^stable-diffusion/i, 'SD')

  // Strip trailing params (e.g. "-4b") and quant (e.g. "-Q8_0") from family
  // to avoid duplication since they're appended separately
  if (params) {
    const paramsEsc = params.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    family = family.replace(new RegExp(`[-_]${paramsEsc}[-_].*$`, 'i'), '')
  }
  if (quantization) {
    const quantEsc = quantization.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    family = family.replace(new RegExp(`[-_]${quantEsc}$`, 'i'), '')
  }

  const nameParts = [family, params, quantization].filter((p) => p && p !== '')
  return nameParts.map(cleanPart).join('_')
}

function isIndicConformer(filename: string, lowerPath: string) {
  const haystack = `${filename.toLowerCase()} ${lowerPath}`
  return haystack.includes('indic-conformer') || haystack.includes('indic_conformer')
}

function generateParakeetName({ filename, lowerPath, quantization }: BaseNameInput): string {
  const lower = filename.toLowerCase()
  const family = isIndicConformer(filename, lowerPath) ? 'INDIC_CONFORMER' : ''

  if (lower.includes('nemotron-3-diarization') && lower.endsWith('.gguf')) {
    return `PARAKEET_NEMOTRON_3_DIARIZATION_${cleanPart(quantization)}`
  }

  let variant = ''
  if (lower.includes('transcribepsy') || lowerPath.includes('transcribepsy')) {
    variant = 'TRANSCRIBEPSY'
  } else if (lower.includes('mosaic')) {
    variant = 'MOSAIC'
  } else if (lower.includes('sortformer') || lower.includes('diar_streaming')) {
    variant = 'SORTFORMER'
  } else if (lower.includes('nemotron') || lowerPath.includes('nemotron')) {
    variant = 'NEMOTRON'
  } else if (lower.includes('ctc') || lowerPath.includes('parakeet-ctc')) {
    variant = 'CTC'
  } else if (lower.includes('eou') || lowerPath.includes('parakeet-rs')) {
    variant = 'EOU'
  } else if (lower.includes('tdt') || lowerPath.includes('parakeet-tdt')) {
    variant = 'TDT'
  } else if (lower.includes('unified') || lowerPath.includes('parakeet-unified')) {
    variant = 'UNIFIED'
  }

  if (lower.endsWith('.gguf')) {
    const paramsMatch = filename.match(/(?:^|[-_])(\d+(?:\.\d+)?[mb])(?=[-_.])/i)
    const versionMatch = filename.match(/[-_]v(\d+(?:\.\d+)?)/i)
    const speakerMatch = filename.match(/(\d+spk)/i)
    const paramsHint = paramsMatch ? paramsMatch[1]! : ''
    const versionHint = versionMatch ? `V${versionMatch[1]!}` : ''
    const speakerHint = speakerMatch ? speakerMatch[1]! : ''
    const coremlHint = lower.includes('coreml') ? 'COREML' : ''
    const compactHint = variant === 'MOSAIC' && lower.includes('compact') ? 'COMPACT' : ''
    // TranscribePsy publishes two 250M models: the eight-language EU-sub
    // distillation (`transcribepsy-250m-eu-sub.gguf`, plus its Core ML GGUF)
    // and the full 25-language EU model (`transcribepsy-250m-eu.gguf`). The
    // EU-sub GGUFs were named first and keep their published names, so only
    // the full model carries the region; without it both would collide into a
    // positional `_1` suffix.
    const regionHint =
      variant === 'TRANSCRIBEPSY' &&
      /[-_]eu(?=[-_.])/.test(lower) &&
      !/[-_]eu-sub(?=[-_.])/.test(lower)
        ? 'EU'
        : ''

    const nameParts = [
      family,
      variant,
      compactHint,
      paramsHint,
      regionHint,
      speakerHint,
      versionHint,
      coremlHint,
      quantization
    ].filter((p) => p && p !== '')
    return `PARAKEET_${nameParts.map(cleanPart).join('_')}`
  }

  let fileRole = ''
  if (lower.includes('encoder') && (lower.endsWith('.data') || lower.endsWith('.onnx.data'))) {
    fileRole = 'ENCODER_DATA'
  } else if (lower.includes('encoder')) {
    fileRole = 'ENCODER'
  } else if (lower.includes('decoder')) {
    fileRole = 'DECODER'
  } else if (lower.includes('vocab')) {
    fileRole = 'VOCAB'
  } else if (lower.includes('tokenizer')) {
    fileRole = 'TOKENIZER'
  } else if (lower.includes('preprocessor') || lower.includes('nemo')) {
    fileRole = 'PREPROCESSOR'
  } else if (lower === 'config.json') {
    fileRole = 'CONFIG'
  } else if (lower.endsWith('.onnx.data') || lower.endsWith('.onnx_data')) {
    fileRole = 'DATA'
  } else if (lower.includes('sortformer')) {
    fileRole = ''
  } else if (lower.endsWith('.onnx') || lower.endsWith('.int8.onnx')) {
    fileRole = ''
  } else {
    fileRole = cleanPart(filename.replace(/\.\w+$/, ''))
  }

  const nameParts = [family, variant, fileRole, quantization].filter((p) => p && p !== '')
  return `PARAKEET_${nameParts.map(cleanPart).join('_')}`
}
