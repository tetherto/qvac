import { worldGround3DFiles } from '../worldground3d'
import { createHash } from 'bare-crypto'
import type { ProcessedModel, CompanionSetMetadata, CompanionSetMetadataEntry } from './types'
import { BERGAMOT_MODEL_RE, BERGAMOT_MULTILINGUAL_MODEL_RE } from '../../surface'

/**
 * Detects companion file relationships among processed models and
 * attaches `companionSet` metadata to each primary entry.
 * Companion-only entries are marked with `isCompanionOnly` so
 * codegen can exclude them from exported model constants.
 *
 * Detection families:
 *   ONNX pairs:
 *     Primary: registryPath ends with `.onnx`
 *     Companion: `${primaryPath}_data` or `${primaryPath}.data`
 *
 *   Bergamot NMT sets (directory-based):
 *     Primary: `model.<langPair>.intgemm.alphas.bin`
 *     Companions in same directory: lex, vocab/srcvocab+trgvocab, metadata
 *     Multilingual packs (TranslatePsy Nano) drop the pair: `model.intgemm.alphas.bin`
 *     with `vocab.spm` and a direction-named `lex.50.50.<enxx|xxen>.s2t.bin`. Their
 *     vocab and lex files are byte-identical across pack sizes, so each set claims
 *     its own directory's copies, which also keeps them through checksum dedup.
 *
 *   BCI whisper.cpp sets (directory-based):
 *     Primary: `ggml-bci-windowed.bin`
 *     Companion in same directory: `bci-embedder.bin`
 *     The addon resolves the embedder by exact filename next to the model
 *     (`dirname(model)/bci-embedder.bin`), so the two files must be
 *     physically co-located — which the companion-set cache layout guarantees.
 *
 *   Chatterbox MeCab/IPAdic sets (directory-based):
 *     Primary: `char.bin`
 *     Companions in same directory: dicrc, matrix.bin, mecabrc, sys.dic, unk.dic
 *     The TTS addon receives the containing directory for Japanese tokenization.
 *
 *   CosyVoice3 TTS sets (directory-based):
 *     Primary: `cosyvoice3-llm-*.gguf` under a `/cosy_voice/` path
 *     Companions: flow, HiFT, vocab.json, merges.txt, voice-en.gguf.
 *     The published Q4 set reuses the original tokenizer and baked English voice
 *     across registry directories; weight variants are paired explicitly.
 *     `voice-en.gguf` is written as `voice.gguf` so the addon finds it next to the LLM.
 *     Companion files stay as standalone catalog entries (same as the original
 *     hand-patch); only the LLM primary carries `companionSet` for directory load.
 *
 *   Apple Core ML bundles:
 *     Every file under a `<name>.mlmodelc/` or `<name>.mlpackage/` directory
 *     is a bundle component. The loader stages supported compiled bundles beside
 *     their GGUFs on macOS and iOS (`handlers/load-model/coreml-sidecars.ts`).
 *     No component is a model on its own, so all of them are companion-only.
 */
export function groupCompanionSets(models: ProcessedModel[]): ProcessedModel[] {
  const bySourcePath = new Map<string, ProcessedModel>()
  for (const model of models) {
    bySourcePath.set(sourceKey(model.registrySource, model.registryPath), model)
  }

  const companionKeys = new Set<string>()

  groupOnnxCompanions(models, bySourcePath, companionKeys)
  groupBergamotCompanions(models, bySourcePath, companionKeys)
  groupBciCompanions(models, bySourcePath, companionKeys)
  groupMecabCompanions(models, bySourcePath, companionKeys)
  groupCosyvoiceCompanions(models, bySourcePath)
  groupWorldGround3D(models, bySourcePath, companionKeys)
  markCoremlBundleComponents(models, companionKeys)

  return models.map((model) => {
    const key = sourceKey(model.registrySource, model.registryPath)
    if (companionKeys.has(key)) {
      return { ...model, isCompanionOnly: true }
    }
    return model
  })
}

// A partial conversion cannot be loaded. Only export a head when both
// companions come from the same directory and registry source.
function groupWorldGround3D(
  models: ProcessedModel[],
  bySourcePath: Map<string, ProcessedModel>,
  companionKeys: Set<string>
): void {
  for (const model of models) {
    if (model.engine !== 'ggml-object-pose') continue
    const { registryPath, registrySource } = model
    const dir = registryPath.slice(0, registryPath.lastIndexOf('/') + 1)
    const location = sourceKey(registrySource, registryPath)
    const filename = registryPath.slice(dir.length)
    if (
      filename === worldGround3DFiles.textModelPath ||
      filename === worldGround3DFiles.mmprojPath
    ) {
      companionKeys.add(location)
      continue
    }
    if (filename !== worldGround3DFiles.modelPath) continue
    const files: CompanionSetMetadataEntry[] = []
    for (const [key, targetName] of Object.entries(worldGround3DFiles)) {
      const file = bySourcePath.get(sourceKey(registrySource, dir + targetName))
      if (file?.engine !== model.engine) break
      const {
        expectedSize,
        sha256Checksum,
        blobCoreKey,
        blobBlockOffset,
        blobBlockLength,
        blobByteOffset
      } = file
      files.push({
        key,
        targetName,
        registrySource,
        registryPath: file.registryPath,
        expectedSize,
        sha256Checksum,
        blobCoreKey,
        blobBlockOffset,
        blobBlockLength,
        blobByteOffset,
        ...(key === 'modelPath' && { primary: true })
      })
    }
    if (files.length === Object.keys(worldGround3DFiles).length) {
      model.companionSet = { setKey: shortHash(location), primaryKey: 'modelPath', files }
    } else {
      companionKeys.add(location)
    }
  }
}

export const COREML_BUNDLE_COMPONENT_RE = /(?:^|\/)([^/]+)\.(mlmodelc|mlpackage)\/(.+)$/i

function markCoremlBundleComponents(models: ProcessedModel[], companionKeys: Set<string>): void {
  for (const model of models) {
    if (COREML_BUNDLE_COMPONENT_RE.test(model.registryPath)) {
      companionKeys.add(sourceKey(model.registrySource, model.registryPath))
    }
  }
}

function groupOnnxCompanions(
  models: ProcessedModel[],
  bySourcePath: Map<string, ProcessedModel>,
  companionKeys: Set<string>
): void {
  for (const model of models) {
    if (!model.registryPath.endsWith('.onnx')) continue

    const dataKey = findOnnxCompanionKey(model.registrySource, model.registryPath, bySourcePath)
    if (!dataKey) continue

    const companion = bySourcePath.get(dataKey)!
    const primaryFilename = model.registryPath.split('/').pop() || model.registryPath
    const dataFilename = companion.registryPath.split('/').pop() || companion.registryPath

    const setKey = shortHash(`${model.registrySource}:${model.registryPath}`)

    const primaryEntry: CompanionSetMetadataEntry = {
      key: 'modelPath',
      registryPath: model.registryPath,
      registrySource: model.registrySource,
      targetName: primaryFilename,
      expectedSize: model.expectedSize,
      sha256Checksum: model.sha256Checksum,
      blobCoreKey: model.blobCoreKey,
      blobBlockOffset: model.blobBlockOffset,
      blobBlockLength: model.blobBlockLength,
      blobByteOffset: model.blobByteOffset,
      primary: true
    }

    const dataEntry: CompanionSetMetadataEntry = {
      key: 'dataPath',
      registryPath: companion.registryPath,
      registrySource: companion.registrySource,
      targetName: dataFilename,
      expectedSize: companion.expectedSize,
      sha256Checksum: companion.sha256Checksum,
      blobCoreKey: companion.blobCoreKey,
      blobBlockOffset: companion.blobBlockOffset,
      blobBlockLength: companion.blobBlockLength,
      blobByteOffset: companion.blobByteOffset
    }

    const companionSetMetadata: CompanionSetMetadata = {
      setKey,
      primaryKey: 'modelPath',
      files: [primaryEntry, dataEntry]
    }

    model.companionSet = companionSetMetadata
    companionKeys.add(dataKey)
  }
}

function groupBergamotCompanions(
  models: ProcessedModel[],
  bySourcePath: Map<string, ProcessedModel>,
  companionKeys: Set<string>
): void {
  for (const model of models) {
    const paired = model.registryPath.match(BERGAMOT_MODEL_RE)
    const dirPrefix = paired?.[1] ?? model.registryPath.match(BERGAMOT_MULTILINGUAL_MODEL_RE)?.[1]
    if (!dirPrefix) continue

    // Empty for a multilingual pack.
    const langPair = paired?.[2] ?? ''
    const source = model.registrySource

    const companions = findBergamotCompanions(source, dirPrefix, langPair, bySourcePath)
    if (companions.length === 0) continue

    const primaryFilename = model.registryPath.split('/').pop()!
    const setKey = shortHash(`${source}:${model.registryPath}`)

    const primaryEntry: CompanionSetMetadataEntry = {
      key: 'modelPath',
      registryPath: model.registryPath,
      registrySource: source,
      targetName: primaryFilename,
      expectedSize: model.expectedSize,
      sha256Checksum: model.sha256Checksum,
      blobCoreKey: model.blobCoreKey,
      blobBlockOffset: model.blobBlockOffset,
      blobBlockLength: model.blobBlockLength,
      blobByteOffset: model.blobByteOffset,
      primary: true
    }

    const companionEntries: CompanionSetMetadataEntry[] = []
    for (const { key: entryKey, model: comp } of companions) {
      const filename = comp.registryPath.split('/').pop()!
      companionEntries.push({
        key: entryKey,
        registryPath: comp.registryPath,
        registrySource: comp.registrySource,
        targetName: filename,
        expectedSize: comp.expectedSize,
        sha256Checksum: comp.sha256Checksum,
        blobCoreKey: comp.blobCoreKey,
        blobBlockOffset: comp.blobBlockOffset,
        blobBlockLength: comp.blobBlockLength,
        blobByteOffset: comp.blobByteOffset
      })
      companionKeys.add(sourceKey(comp.registrySource, comp.registryPath))
    }

    model.companionSet = {
      setKey,
      primaryKey: 'modelPath',
      files: [primaryEntry, ...companionEntries]
    }
  }
}

const BCI_PRIMARY_FILENAME = 'ggml-bci-windowed.bin'
const BCI_EMBEDDER_FILENAME = 'bci-embedder.bin'

function groupBciCompanions(
  models: ProcessedModel[],
  bySourcePath: Map<string, ProcessedModel>,
  companionKeys: Set<string>
): void {
  for (const model of models) {
    const filename = model.registryPath.split('/').pop()
    if (filename !== BCI_PRIMARY_FILENAME) continue

    const lastSep = model.registryPath.lastIndexOf('/')
    const dirPrefix = lastSep >= 0 ? model.registryPath.slice(0, lastSep + 1) : ''
    const source = model.registrySource

    const embedderPath = `${dirPrefix}${BCI_EMBEDDER_FILENAME}`
    const embedder = bySourcePath.get(sourceKey(source, embedderPath))
    if (!embedder) continue

    const setKey = shortHash(`${source}:${model.registryPath}`)

    const primaryEntry: CompanionSetMetadataEntry = {
      key: 'modelPath',
      registryPath: model.registryPath,
      registrySource: source,
      targetName: BCI_PRIMARY_FILENAME,
      expectedSize: model.expectedSize,
      sha256Checksum: model.sha256Checksum,
      blobCoreKey: model.blobCoreKey,
      blobBlockOffset: model.blobBlockOffset,
      blobBlockLength: model.blobBlockLength,
      blobByteOffset: model.blobByteOffset,
      primary: true
    }

    const embedderEntry: CompanionSetMetadataEntry = {
      key: 'embedderPath',
      registryPath: embedder.registryPath,
      registrySource: embedder.registrySource,
      targetName: BCI_EMBEDDER_FILENAME,
      expectedSize: embedder.expectedSize,
      sha256Checksum: embedder.sha256Checksum,
      blobCoreKey: embedder.blobCoreKey,
      blobBlockOffset: embedder.blobBlockOffset,
      blobBlockLength: embedder.blobBlockLength,
      blobByteOffset: embedder.blobByteOffset
    }

    model.companionSet = {
      setKey,
      primaryKey: 'modelPath',
      files: [primaryEntry, embedderEntry]
    }
    companionKeys.add(sourceKey(embedder.registrySource, embedder.registryPath))
  }
}

const MECAB_PRIMARY_FILENAME = 'char.bin'
const MECAB_REQUIRED_FILENAMES = ['dicrc', 'matrix.bin', 'mecabrc', 'sys.dic', 'unk.dic'] as const
const MECAB_IPADIC_DIR_SUFFIX = '/mecab-ipadic/'

function groupMecabCompanions(
  models: ProcessedModel[],
  bySourcePath: Map<string, ProcessedModel>,
  companionKeys: Set<string>
): void {
  for (const model of models) {
    if (!model.registryPath.includes(MECAB_IPADIC_DIR_SUFFIX)) continue

    const lastSep = model.registryPath.lastIndexOf('/')
    const filename = lastSep >= 0 ? model.registryPath.slice(lastSep + 1) : model.registryPath
    if (filename !== MECAB_PRIMARY_FILENAME) continue

    const dirPrefix = lastSep >= 0 ? model.registryPath.slice(0, lastSep + 1) : ''
    const source = model.registrySource
    const companions = findMecabCompanions(source, dirPrefix, bySourcePath)
    if (companions.length !== MECAB_REQUIRED_FILENAMES.length) continue

    const setKey = shortHash(`${source}:${dirPrefix}`)
    const primaryEntry: CompanionSetMetadataEntry = {
      key: 'mecabDictPath',
      registryPath: model.registryPath,
      registrySource: source,
      targetName: MECAB_PRIMARY_FILENAME,
      expectedSize: model.expectedSize,
      sha256Checksum: model.sha256Checksum,
      blobCoreKey: model.blobCoreKey,
      blobBlockOffset: model.blobBlockOffset,
      blobBlockLength: model.blobBlockLength,
      blobByteOffset: model.blobByteOffset,
      primary: true
    }

    const companionEntries = companions.map(({ filename, model: comp }) => {
      companionKeys.add(sourceKey(comp.registrySource, comp.registryPath))
      return {
        key: `mecab:${filename}`,
        registryPath: comp.registryPath,
        registrySource: comp.registrySource,
        targetName: filename,
        expectedSize: comp.expectedSize,
        sha256Checksum: comp.sha256Checksum,
        blobCoreKey: comp.blobCoreKey,
        blobBlockOffset: comp.blobBlockOffset,
        blobBlockLength: comp.blobBlockLength,
        blobByteOffset: comp.blobByteOffset
      }
    })

    model.companionSet = {
      setKey,
      primaryKey: 'mecabDictPath',
      files: [primaryEntry, ...companionEntries]
    }
  }
}

const COSYVOICE_DIR_MARKER = '/cosy_voice/'
const COSYVOICE_COMPANIONS = [
  { filename: 'cosyvoice3-flow-f32.gguf', key: 'flowPath', targetName: 'cosyvoice3-flow-f32.gguf' },
  { filename: 'cosyvoice3-hift-f32.gguf', key: 'hiftPath', targetName: 'cosyvoice3-hift-f32.gguf' },
  { filename: 'vocab.json', key: 'vocabPath', targetName: 'vocab.json' },
  { filename: 'merges.txt', key: 'mergesPath', targetName: 'merges.txt' },
  { filename: 'voice-en.gguf', key: 'voicePath', targetName: 'voice.gguf' }
] as const

function isCosyvoiceLlmFilename(filename: string): boolean {
  return filename.startsWith('cosyvoice3-llm-') && filename.endsWith('.gguf')
}

function groupCosyvoiceCompanions(
  models: ProcessedModel[],
  bySourcePath: Map<string, ProcessedModel>
): void {
  for (const model of models) {
    if (!model.registryPath.includes(COSYVOICE_DIR_MARKER)) continue

    const lastSep = model.registryPath.lastIndexOf('/')
    const filename = lastSep >= 0 ? model.registryPath.slice(lastSep + 1) : model.registryPath
    if (!isCosyvoiceLlmFilename(filename)) continue

    const dirPrefix = lastSep >= 0 ? model.registryPath.slice(0, lastSep + 1) : ''
    const source = model.registrySource
    const companions = findCosyvoiceCompanions(source, dirPrefix, filename, bySourcePath)
    if (companions.length !== COSYVOICE_COMPANIONS.length) continue

    const setKey = shortHash(`${source}:${model.registryPath}`)
    const primaryEntry: CompanionSetMetadataEntry = {
      key: 'modelPath',
      registryPath: model.registryPath,
      registrySource: source,
      targetName: filename,
      expectedSize: model.expectedSize,
      sha256Checksum: model.sha256Checksum,
      blobCoreKey: model.blobCoreKey,
      blobBlockOffset: model.blobBlockOffset,
      blobBlockLength: model.blobBlockLength,
      blobByteOffset: model.blobByteOffset,
      primary: true
    }

    const companionEntries = companions.map(({ key, targetName, model: comp }) => ({
      key,
      registryPath: comp.registryPath,
      registrySource: comp.registrySource,
      targetName,
      expectedSize: comp.expectedSize,
      sha256Checksum: comp.sha256Checksum,
      blobCoreKey: comp.blobCoreKey,
      blobBlockOffset: comp.blobBlockOffset,
      blobBlockLength: comp.blobBlockLength,
      blobByteOffset: comp.blobByteOffset
    }))

    model.companionSet = {
      setKey,
      primaryKey: 'modelPath',
      files: [primaryEntry, ...companionEntries]
    }
  }
}

function findCosyvoiceCompanions(
  source: string,
  dirPrefix: string,
  filename: string,
  bySourcePath: Map<string, ProcessedModel>
): { key: string; targetName: string; model: ProcessedModel }[] {
  const found: { key: string; targetName: string; model: ProcessedModel }[] = []

  // These releases share the Fun-CosyVoice3-0.5B-2512 tokenizer and baked
  // voice. Pin the compatible asset directory instead of choosing an arbitrary
  // same-named file from another release (or registry source).
  const familyPrefix = dirPrefix.slice(
    0,
    dirPrefix.indexOf(COSYVOICE_DIR_MARKER) + COSYVOICE_DIR_MARKER.length
  )
  const isLightSet =
    dirPrefix === `${familyPrefix}2026-09-21/` && filename === 'cosyvoice3-llm-q4_0.gguf'

  for (const companion of COSYVOICE_COMPANIONS) {
    const companionFilename = isLightSet
      ? companion.filename.replace('flow-f32', 'flow-q4_0').replace('hift-f32', 'hift-f16')
      : companion.filename
    const assetDir =
      isLightSet && ['vocabPath', 'mergesPath', 'voicePath'].includes(companion.key)
        ? `${familyPrefix}2026-07-23/`
        : dirPrefix
    const model = bySourcePath.get(sourceKey(source, `${assetDir}${companionFilename}`))
    if (!model) return []
    found.push({
      key: companion.key,
      targetName: companion.key === 'voicePath' ? companion.targetName : companionFilename,
      model
    })
  }

  return found
}

const BERGAMOT_VOCAB_ROLE = 'vocab'
const COMPANION_ROLES: Readonly<Record<string, string>> = {
  sharedVocabPath: BERGAMOT_VOCAB_ROLE,
  srcVocabPath: BERGAMOT_VOCAB_ROLE,
  dstVocabPath: BERGAMOT_VOCAB_ROLE
}

export function companionRoleOf(key: string): string {
  return COMPANION_ROLES[key] ?? key
}

function findBergamotCompanions(
  source: string,
  dirPrefix: string,
  langPair: string,
  bySourcePath: Map<string, ProcessedModel>
): { key: string; model: ProcessedModel }[] {
  const found: { key: string; model: ProcessedModel }[] = []
  const infix = langPair ? `.${langPair}` : ''

  const lexModel = langPair
    ? bySourcePath.get(sourceKey(source, `${dirPrefix}lex.50.50.${langPair}.s2t.bin`))
    : findMultilingualLex(source, dirPrefix, bySourcePath)
  if (lexModel) {
    found.push({ key: 'lexPath', model: lexModel })
  }

  const sharedVocabPath = `${dirPrefix}vocab${infix}.spm`
  const sharedVocab = bySourcePath.get(sourceKey(source, sharedVocabPath))
  if (sharedVocab) {
    found.push({ key: 'sharedVocabPath', model: sharedVocab })
  } else {
    const srcVocabPath = `${dirPrefix}srcvocab${infix}.spm`
    const trgVocabPath = `${dirPrefix}trgvocab${infix}.spm`
    const srcVocab = bySourcePath.get(sourceKey(source, srcVocabPath))
    const trgVocab = bySourcePath.get(sourceKey(source, trgVocabPath))
    if (srcVocab && trgVocab) {
      found.push({ key: 'srcVocabPath', model: srcVocab })
      found.push({ key: 'dstVocabPath', model: trgVocab })
    }
  }

  const metadataPath = `${dirPrefix}metadata.json`
  const metadata = bySourcePath.get(sourceKey(source, metadataPath))
  if (metadata) {
    found.push({ key: 'metadataPath', model: metadata })
  }

  return found
}

// A multilingual pack names its shortlist after the direction, not a pair.
const MULTILINGUAL_LEX_RE = /^lex\.50\.50\.[a-z]+\.s2t\.bin$/

function findMultilingualLex(
  source: string,
  dirPrefix: string,
  bySourcePath: Map<string, ProcessedModel>
): ProcessedModel | undefined {
  const prefix = sourceKey(source, dirPrefix)
  for (const [key, model] of bySourcePath) {
    if (key.startsWith(prefix) && MULTILINGUAL_LEX_RE.test(key.slice(prefix.length))) return model
  }
  return undefined
}

function findMecabCompanions(
  source: string,
  dirPrefix: string,
  bySourcePath: Map<string, ProcessedModel>
): { filename: string; model: ProcessedModel }[] {
  const found: { filename: string; model: ProcessedModel }[] = []

  for (const filename of MECAB_REQUIRED_FILENAMES) {
    const model = bySourcePath.get(sourceKey(source, `${dirPrefix}${filename}`))
    if (!model) return []
    found.push({ filename, model })
  }

  return found
}

function sourceKey(source: string, path: string): string {
  return `${source}:${path}`
}

function findOnnxCompanionKey(
  source: string,
  primaryPath: string,
  bySourcePath: Map<string, ProcessedModel>
): string | undefined {
  const candidates = [`${primaryPath}_data`, `${primaryPath}.data`]

  for (const candidate of candidates) {
    const key = sourceKey(source, candidate)
    if (bySourcePath.has(key)) return key
  }

  return undefined
}

function shortHash(input: string): string {
  return createHash('sha-256').update(input).digest('hex').substring(0, 16)
}
