// Build-time-only mirror of the registry schema constants that
// `@qvac/inference` keeps in `src/schemas/registry.ts`,
// `src/schemas/engine-addon-map.ts`, `src/schemas/translation-config.ts`
// (BERGAMOT_MODEL_RE) and `src/constants/registry.ts`
// (DEFAULT_REGISTRY_CORE_KEY).
//
// Inference does not export all of these in its public API, so we reproduce
// them here. This file lives under `models/update-models/`, which is NEVER
// bundled into the published package, so runtime stays clean. The trade-off is
// a small maintenance touch every time inference adds an engine, addon or
// legacy alias; inference's own `src/models/update-models/` is the source of
// truth and this file should be kept in lockstep with it.

// Canonical engine values. Mirrors `modelRegistryEngineSchema` from
// packages/inference/src/schemas/registry.ts: every `ModelType` from
// packages/inference/src/schemas/model-types.ts plus the registry-only
// `ggml-instance-segmentation` and `onnx-vad` engines.
export const CANONICAL_ENGINES = [
  'llamacpp-completion',
  'whispercpp-transcription',
  'bci-whispercpp-transcription',
  'llamacpp-embedding',
  'llamacpp-decision',
  'llamacpp-rerank',
  'nmtcpp-translation',
  'onnx-tts',
  'tts-ggml',
  'ggml-ocr',
  'parakeet-transcription',
  'moss-transcribe',
  'sdcpp-generation',
  'audiogen-ggml',
  'ggml-vla',
  'ggml-classification',
  'ggml-image-embedding',
  'ggml-stereo-depth',
  'ggml-object-pose',
  'ggml-instance-segmentation',
  'onnx-vad'
] as const

export type ModelRegistryEngine = (typeof CANONICAL_ENGINES)[number]

// Addon enum. Mirrors `modelRegistryEntryAddonSchema` from
// packages/inference/src/schemas/registry.ts.
export const REGISTRY_ADDONS = [
  'llm',
  'whisper',
  'bci',
  'embeddings',
  'decision',
  'nmt',
  'vad',
  'tts',
  'ocr',
  'parakeet',
  'moss-transcribe',
  'diffusion',
  'audiogen',
  'vla',
  'classification',
  'other'
] as const

export type ModelRegistryEntryAddon = (typeof REGISTRY_ADDONS)[number]

// Canonical engine → addon mapping. Mirrors `ENGINE_TO_ADDON` from
// packages/inference/src/schemas/engine-addon-map.ts.
export const ENGINE_TO_ADDON = {
  'llamacpp-completion': 'llm',
  'whispercpp-transcription': 'whisper',
  'bci-whispercpp-transcription': 'bci',
  'llamacpp-embedding': 'embeddings',
  'llamacpp-decision': 'decision',
  'llamacpp-rerank': 'embeddings',
  'nmtcpp-translation': 'nmt',
  'onnx-tts': 'tts',
  'tts-ggml': 'tts',
  'ggml-ocr': 'ocr',
  'parakeet-transcription': 'parakeet',
  'moss-transcribe': 'moss-transcribe',
  'sdcpp-generation': 'diffusion',
  'audiogen-ggml': 'audiogen',
  'ggml-vla': 'vla',
  'ggml-classification': 'classification',
  'ggml-image-embedding': 'classification',
  'ggml-stereo-depth': 'classification',
  'ggml-object-pose': 'classification',
  'ggml-instance-segmentation': 'classification',
  'onnx-vad': 'vad'
} as const satisfies Record<ModelRegistryEngine, ModelRegistryEntryAddon>

// Legacy engine names → canonical. Mirrors `LEGACY_ENGINE_TO_CANONICAL` from
// packages/inference/src/schemas/engine-addon-map.ts, plus a few addon-name
// aliases (`llm`, `whisper`, `embeddings`, `nmt`, `parakeet`) this generator
// has always accepted. Used to normalise older registry entries that still
// carry `@qvac/*` package names or tag-style strings.
const LEGACY_ENGINE_TO_CANONICAL: Record<string, ModelRegistryEngine> = {
  llm: 'llamacpp-completion',
  whisper: 'whispercpp-transcription',
  bci: 'bci-whispercpp-transcription',
  embeddings: 'llamacpp-embedding',
  nmt: 'nmtcpp-translation',
  tts: 'tts-ggml',
  ocr: 'ggml-ocr',
  parakeet: 'parakeet-transcription',
  vad: 'onnx-vad',
  generation: 'llamacpp-completion',
  transcription: 'whispercpp-transcription',
  embedding: 'llamacpp-embedding',
  decision: 'llamacpp-decision',
  translation: 'nmtcpp-translation',
  diffusion: 'sdcpp-generation',
  audiogen: 'audiogen-ggml',
  vla: 'ggml-vla',
  classification: 'ggml-classification',
  '@qvac/llm-llamacpp': 'llamacpp-completion',
  '@qvac/transcription-whispercpp': 'whispercpp-transcription',
  '@qvac/bci-whispercpp': 'bci-whispercpp-transcription',
  '@qvac/embed-llamacpp': 'llamacpp-embedding',
  '@qvac/translation-nmtcpp': 'nmtcpp-translation',
  '@qvac/translation-llamacpp': 'nmtcpp-translation',
  '@qvac/vad-silero': 'onnx-vad',
  '@qvac/tts': 'tts-ggml',
  '@qvac/tts-onnx': 'tts-ggml',
  '@qvac/tts-ggml': 'tts-ggml',
  '@qvac/ocr-ggml': 'ggml-ocr',
  // Pre-GGML package / tag names from the ONNX era — resolve to the GGML engine.
  '@qvac/ocr-onnx': 'ggml-ocr',
  'onnx-ocr': 'ggml-ocr',
  '@qvac/transcription-parakeet': 'parakeet-transcription',
  '@qvac/diffusion-cpp': 'sdcpp-generation',
  '@qvac/audiogen-ggml': 'audiogen-ggml',
  '@qvac/audiogen': 'audiogen-ggml',
  '@qvac/vla-ggml': 'ggml-vla',
  '@qvac/classification-ggml': 'ggml-classification'
}

// Shared legacy package ids that need a registry tag to identify their engine.
// Mirrors `LEGACY_REGISTRY_ENGINE_RULES` from
// packages/inference/src/schemas/engine-addon-map.ts: `@qvac/asr-ggml` hosts
// more than one ASR engine, so a row resolves only through a matching tag.
const LEGACY_REGISTRY_ENGINE_RULES: Record<
  string,
  readonly { tag: string; engine: ModelRegistryEngine }[]
> = {
  '@qvac/asr-ggml': [{ tag: 'moss-transcribe', engine: 'moss-transcribe' }]
}

export function resolveCanonicalEngine(engine: string): ModelRegistryEngine | null {
  if ((CANONICAL_ENGINES as readonly string[]).includes(engine)) {
    if (engine === 'onnx-tts') return 'tts-ggml'
    return engine as ModelRegistryEngine
  }
  if (Object.hasOwn(LEGACY_ENGINE_TO_CANONICAL, engine)) {
    return LEGACY_ENGINE_TO_CANONICAL[engine] ?? null
  }
  return null
}

// Mirrors `resolveRegistryEngine` from
// packages/inference/src/schemas/engine-addon-map.ts. Canonical and legacy
// engine names win over tags; a shared legacy package resolves only when
// exactly one of its rules matches the row's tags.
export function resolveRegistryEngine(
  engine: string,
  tags: readonly string[] = []
): ModelRegistryEngine | null {
  const canonical = resolveCanonicalEngine(engine)
  if (canonical) return canonical
  if (!Object.hasOwn(LEGACY_REGISTRY_ENGINE_RULES, engine)) return null
  const matches = new Set(
    LEGACY_REGISTRY_ENGINE_RULES[engine]
      ?.filter((rule) => tags.includes(rule.tag))
      .map((rule) => rule.engine)
  )
  return matches.size === 1 ? (matches.values().next().value ?? null) : null
}

export function getAddonFromEngine(engine: ModelRegistryEngine): ModelRegistryEntryAddon {
  return ENGINE_TO_ADDON[engine]
}

// Mirrors `BERGAMOT_MODEL_RE` from
// packages/inference/src/schemas/translation-config.ts. Identifies the primary
// model file in a Bergamot NMT companion set so the codegen can group `lex.*`,
// `vocab.*`, and `metadata.json` files with it.
export const BERGAMOT_MODEL_RE = /^(.+\/)model\.([a-z]+)\.intgemm\.alphas\.bin$/

// Mirrors `BERGAMOT_MULTILINGUAL_MODEL_RE` from
// packages/inference/src/schemas/translation-config.ts: a multilingual pack
// (TranslatePsy Nano) whose model file names no language pair.
export const BERGAMOT_MULTILINGUAL_MODEL_RE = /^(.+\/)model\.intgemm\.alphas\.bin$/

// Mirrors `DEFAULT_REGISTRY_CORE_KEY` from
// packages/inference/src/constants/registry.ts. The Hyperdrive core key for the
// production QVAC model registry. Overridable via the `QVAC_REGISTRY_CORE_KEY`
// env var when running `npm run update-models`.
export const DEFAULT_REGISTRY_CORE_KEY = 'uf1fm44uzockp6azhcdiqt1esjgm65fwtimsh946e8kwysdes9ko'

export type EndpointCategory =
  | 'chat'
  | 'embedding'
  | 'transcription'
  | 'audio-translation'
  | 'translation'
  | 'speech'
  | 'ocr'
  | 'image'

// Canonical engine → OpenAI-style endpoint category. Mirrors `ENDPOINT_CATEGORY`
// from packages/sdk-tools/src/serve/core/config/endpoint-category.ts, which
// serve keys by model type (the canonical engine), restricted to the categories
// this provider exposes through an AI SDK model. Keyed by engine rather than
// addon because one addon can serve two categories: `llamacpp-rerank` loads
// through the `embeddings` addon, but serve routes it as `rerank`, not
// `embedding`.
//
// Engines without an entry (bci, decision, rerank, audiogen, vla,
// classification, image embedding, stereo depth, vad) have no AI SDK interface
// in this provider and are filtered out at codegen time. Update this table and
// endpoint-category.ts together when an engine gains an endpoint here.
export const ENGINE_TO_ENDPOINT_CATEGORY = {
  'llamacpp-completion': 'chat',
  'whispercpp-transcription': 'transcription',
  'llamacpp-embedding': 'embedding',
  'nmtcpp-translation': 'translation',
  'onnx-tts': 'speech',
  'tts-ggml': 'speech',
  'ggml-ocr': 'ocr',
  'parakeet-transcription': 'transcription',
  'moss-transcribe': 'transcription',
  'sdcpp-generation': 'image'
} as const satisfies Partial<Record<ModelRegistryEngine, EndpointCategory>>

export function getEndpointCategory(engine: ModelRegistryEngine): EndpointCategory | null {
  return Object.hasOwn(ENGINE_TO_ENDPOINT_CATEGORY, engine)
    ? ENGINE_TO_ENDPOINT_CATEGORY[engine as keyof typeof ENGINE_TO_ENDPOINT_CATEGORY]
    : null
}
