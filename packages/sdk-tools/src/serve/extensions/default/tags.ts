/**
 * Tag-level descriptions shown as section headers in Swagger UI.
 * Per-route descriptions live next to each route's Fastify schema.
 */
export const TAG_DESCRIPTIONS: Record<string, string> = {
  'Chat Batch':
    'Several chat prompts decoded together on one LLM via SDK `batchCompletion()`. Each prompt takes the `/v1/chat/completions` fields.',
  'KV Cache':
    'Reclaim the automatic KV cache that chat requests build up on disk. It is bounded already (4 GiB LRU on desktop, 512 MiB on mobile, 24h idle TTL); this frees it on demand. Caller-owned named caches are never touched — those stay SDK-managed via `deleteCache({ kvCacheKey })`.',
  System:
    "The host's capacity, and whether models are likely to fit in its memory before they are loaded. Advisory: nothing is reserved, and no load is refused on this basis.",
  Runtime:
    'The SDK runtime behind this server: lifecycle state and loaded models, open to every client, plus suspend and resume, which need `--enable-admin`.',
  Translation:
    'Text translation via SDK `translate()` backed by an NMT model. Each alias under `serve.models` configures its own engine and language direction.',
  OCR: 'Text recognition via SDK `ocr()`. Each alias under `serve.models` configures its own pipeline and languages.',
  Classification:
    "Image classification via SDK `classify()`. An alias without `src` uses the addon's bundled model.",
  Registry:
    'Read-only view of the live QVAC model registry via SDK `modelRegistrySearch()` and `modelRegistryGetModel()`. Entries become callable once a `serve.models` alias points at them.',
  Upscale:
    'Image upscaling via SDK `upscale()` backed by an ESRGAN model loaded with `config.mode: "upscale"`. Returns the `/v1/images` response shape.',
  Music:
    'Music generation, editing and description via SDK `audioGen()`, `audioEdit()` and `audioUnderstand()`, backed by an `audiogen` model. Generations and edits run as async jobs, like `/v1/videos`.',
  World:
    'Experimental. Interactive world generation via SDK `worldCreateScene()` and `worldStep()`, backed by an ABot-World model loaded with `config.mode: "world"`. A model holds one live scene; creating one replaces the last.',
  VLA: 'Experimental. Robot action prediction via SDK `vla()`, `vlaHparams()` and `vlaSetEmbodiment()`, backed by a SmolVLA, π₀.₅ or GR00T model. Clients tokenize the instruction; the server preprocesses camera frames and pads the buffers.',
  BCI: 'Experimental. Neural-signal transcription via SDK `bciTranscribe()` and `bciTranscribeStream()`, backed by a BCI whisper.cpp model. Shaped like `/v1/audio/transcriptions`.',
  'Audio streams':
    'Speech-to-text and text-to-speech over a WebSocket, via SDK `transcribeStream()` and `textToSpeechStream()`. JSON events reuse the SSE event names; audio travels as binary frames.',
  Plugins:
    'Handlers of custom plugins registered in the worker, via SDK `invokePlugin()` and `invokePluginStream()`. Admin-only: needs `--enable-admin`.'
}
