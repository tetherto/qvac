import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { tempDir } from './tmp.js'

// A config with a single non-preloaded model. Enough to exercise every
// validation path (routing, schema, auth, CORS, 404/400) without loading
// anything.
export const MODELLESS_CONFIG = {
  serve: {
    models: {
      'fake-transcribe': {
        type: 'whispercpp-transcription',
        src: 'hyper://example.invalid/model',
        preload: false
      }
    }
  }
} as const

// Write a qvac.config.json into a throwaway dir and return its path as a
// projectRoot. Cleanup is registered on the test context.
export async function writeConfigDir(t: TestContext, config: unknown): Promise<string> {
  const dir = await tempDir(t)
  await writeFile(join(dir, 'qvac.config.json'), JSON.stringify(config))
  return dir
}

// Small real models load over P2P from the registry, with stable aliases
// the real-model tests reference.
export const E2E = {
  llm: 'test-llm',
  embed: 'test-embed',
  embedLazy: 'test-embed-lazy',
  decision: 'test-decision',
  whisper: 'test-whisper',
  whisperTranslate: 'test-whisper-translate',
  video: 'test-video'
} as const

export const MODEL_CONFIG = {
  serve: {
    models: {
      'test-llm': {
        model: 'QWEN3_600M_INST_Q4',
        preload: true,
        config: { ctxSize: 2048, tools: true }
      },
      // default:true so the vector-stores default-embedding pick stays
      // unambiguous now that a second embedding alias exists.
      'test-embed': { model: 'EMBEDDINGGEMMA_300M_Q4_0', preload: true, default: true },
      // preload:false — exercises real lazy-load on first request.
      'test-embed-lazy': { model: 'EMBEDDINGGEMMA_300M_Q4_0', preload: false },
      // Pinned like the sdk-e2e decision model until the registry has decision
      // models the decision addon loads.
      'test-decision': {
        src: 'https://huggingface.co/ggml-org/tinyopenjev-for-testing-gguf/resolve/953e44649ca8a71e5a8eee4676edebff2a45b2a2/tinyopenjev-for-testing-Q8_0.gguf',
        type: 'llamacpp-decision',
        preload: true,
        config: { device: 'cpu', threads: 2 }
      },
      'test-whisper': { model: 'WHISPER_EN_TINY_Q8_0', preload: true },
      'test-whisper-translate': {
        model: 'WHISPER_EN_TINY_Q8_0',
        type: 'whispercpp-audio-translation',
        preload: true
      },
      'test-video': { src: 'placeholder', type: 'sdcpp-video', preload: false }
    }
  }
} as const

// Just the LLM — for the spawned-server streaming/cancel fidelity tests, to
// avoid reloading the full set in a second process.
export const LLM_ONLY_CONFIG = {
  serve: {
    models: {
      'test-llm': { model: 'QWEN3_600M_INST_Q4', preload: true, config: { ctxSize: 2048 } }
    }
  }
} as const
