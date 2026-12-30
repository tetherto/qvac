import { getAddonFromEngine, type ModelRegistryEngine } from './schemas.ts'
import { detectShardedModel } from './shards.ts'
import type { ExportNameInput } from './types.ts'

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

export interface BaseExportName {
  name: string
  // True for a name built from the whole registry path (Bergamot metadata).
  // Paths are unique, so a clash between two of these means the path rule
  // itself is wrong.
  fromPath: boolean
}

// Generates a model's export name and claims it in `usedNames`. A name that
// is already taken is an error rather than a numbered variant: the order the
// registry lists files in must never decide which file a name loads.
export function generateExportName(input: ExportNameInput): string {
  const { name, fromPath } = baseExportName(input)
  if (input.usedNames.has(name)) {
    const kind = fromPath ? 'Catalog component' : 'Model export'
    throw new Error(`${kind} name collision: ${name} for ${input.path} is already taken`)
  }
  input.usedNames.add(name)
  return name
}

// Names a model from its own registry metadata, engine type, tags and
// filename, without looking at any other catalog entry.
export function baseExportName({
  path: registryPath,
  engine,
  name: modelName,
  quantization,
  params,
  tags
}: Omit<ExportNameInput, 'usedNames'>): BaseExportName {
  let addon: string = getAddonFromEngine(engine)

  // Override addon classification when tags clearly indicate a different type.
  // e.g. SmolVLM2 f16 uses translation-llamacpp engine (→nmt) but is actually a multimodal LLM.
  if (addon === 'nmt' && tags.some((t) => t === 'generation' || t === 'multimodal')) {
    addon = 'llm'
  }

  // Bergamot's metadata filename is shared by every language pack, so it is
  // named after the pack directory, as in the SDK catalog.
  if (addon === 'nmt') {
    const pack = registryPath.match(/(?:^|\/)(bergamot-[^/]+(?:\/[^/]+)*)\/metadata\.json$/i)
    if (pack) return { name: normalizeComponentName(`${pack[1]}_METADATA`), fromPath: true }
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

  return { name: exportName || 'UNKNOWN_MODEL', fromPath: false }
}

function normalizeComponentName(path: string): string {
  return path
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

// Adds the registry tags that set a file apart from the others it would share
// a name with: tags not every one of them carries (`480p` / `720p`, `flash` /
// `base`, `recognizer` / `detector`). Tags the name already spells are
// skipped. The tags go ahead of a trailing quantization, so a model's
// quantizations keep reading as one family.
export function addDistinguishingTags(
  name: string,
  quantization: string,
  tags: readonly string[],
  othersTags: readonly (readonly string[])[]
): string {
  const nameTokens = name.split('_')
  const added: string[] = []
  for (const tag of tags) {
    if (othersTags.every((other) => other.includes(tag))) continue
    for (const token of cleanPart(tag).split('_')) {
      if (token && !nameTokens.includes(token) && !added.includes(token)) added.push(token)
    }
  }
  if (added.length === 0) return name

  const quant = cleanPart(quantization)
  if (quant && name.endsWith(`_${quant}`)) {
    return `${name.slice(0, -quant.length - 1)}_${added.join('_')}_${quant}`
  }
  return `${name}_${added.join('_')}`
}

// Adds the filename tokens a name leaves out, for files whose tags do not tell
// them apart (`WHISPER_TINY_ACFT_Q8_0` / `WHISPER_TINY_EN_ACFT_Q8_0`). Each
// missing token goes after the filename token before it that the name already
// has, keeping the filename's order; tokens with none before them go ahead of
// the first one after them, or at the end. Only the file's own name is read.
export function addFilenameTokens(name: string, registryPath: string): string {
  const filename = decodeURIComponent(registryPath.split('/').pop() || registryPath)
  const fileTokens = cleanPart(filename.replace(/\.\w+$/, ''))
    .split('_')
    .filter(Boolean)
  const nameTokens = name.split('_')
  const tokens = [...nameTokens]
  const leading: string[] = []
  const added = new Set<string>()
  let cursor = -1

  for (const token of fileTokens) {
    const at = tokens.indexOf(token, cursor + 1)
    if (at >= 0 && !added.has(token)) {
      tokens.splice(at, 0, ...leading)
      cursor = at + leading.length
      leading.length = 0
      continue
    }
    if (nameTokens.includes(token) || added.has(token)) continue
    added.add(token)
    if (cursor < 0) {
      leading.push(token)
    } else {
      cursor += 1
      tokens.splice(cursor, 0, token)
    }
  }

  return [...tokens, ...leading].join('_')
}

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

  if (lowerFilename.includes('silero')) {
    return generateVadSileroName(input)
  }

  switch (addon) {
    case 'whisper':
      return generateWhisperName(input)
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
    case 'parakeet':
      return generateParakeetName(input)
    case 'diffusion':
      return generateDiffusionName(input)
    default:
      return cleanPart(input.filename.replace(/\.\w+$/, ''))
  }
}

function generateVadSileroName({ filename }: BaseNameInput): string {
  const versionMatch = filename.match(/v(\d+\.\d+\.\d+)/i)
  const version = versionMatch ? versionMatch[1]! : ''
  const nameParts = ['SILERO', version].filter((p) => p && p !== '')
  return `VAD_${nameParts.map(cleanPart).join('_')}`
}

function generateWhisperName({ filename, lowerFilename, quantization }: BaseNameInput): string {
  const langPrefixMatch = filename.match(/^([a-z]{2})-/i)
  const isEnglishOnly = /\.en[-.]/.test(lowerFilename) || lowerFilename.endsWith('.en.bin')

  const sizeMatch = filename.match(/\b(tiny|base|small|medium|large(?:-v[0-9]+)?(?:-turbo)?)\b/i)
  const modelSize = sizeMatch ? sizeMatch[1]! : ''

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
// direction and size, all with the same pair-less filenames, so the name comes
// from the path, as in the SDK catalog: TRANSLATEPSY_AFRINANO_EN_XX_BASE and
// its _VOCAB / _LEX companions.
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

  let family = filename
    .replace(/\.\w+$/, '')
    .replace(/^stable-diffusion-xl/i, 'SDXL')
    .replace(/^stable-diffusion/i, 'SD')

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
    // Later generations (`transcribepsy2-250m-eu-sub-q8_0.gguf`) keep their
    // number, or they would take the first generation's names.
    const generation = `${lower} ${lowerPath}`.match(/transcribepsy(\d+)/)?.[1] ?? ''
    variant = `TRANSCRIBEPSY${generation}`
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
    const cleanModeHint =
      variant === 'TRANSCRIBEPSY2' && lower.includes('-cleanmode-') ? 'CLEAN_MODE' : ''
    const compactHint = variant === 'MOSAIC' && lower.includes('compact') ? 'COMPACT' : ''
    // TranscribePsy publishes two 250M models: the eight-language EU-sub
    // distillation (`transcribepsy-250m-eu-sub.gguf`, plus its Core ML GGUF)
    // and the full 25-language EU model (`transcribepsy-250m-eu.gguf`). The
    // EU-sub GGUFs were named first and keep their published names, so only
    // the full model carries the region; without it both would collide into a
    // positional `_1` suffix.
    const regionHint =
      variant.startsWith('TRANSCRIBEPSY') &&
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
      cleanModeHint,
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
