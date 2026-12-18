import type { ResourceTable } from './resource-table-types.js'

/** The resource table, as data. */
export const RESOURCE_TABLE: ResourceTable = {
  llm: {
    constant: { $const: 'LLAMA_3_2_1B_INST_Q4_0' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048 }
  },

  'llm-shared-cache': {
    constant: { $const: 'LLAMA_3_2_1B_INST_Q4_0' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048, cacheShareAcrossKeys: true }
  },

  'llm-small-ctx': {
    constant: { $const: 'LLAMA_3_2_1B_INST_Q4_0' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 512 }
  },

  // Keeps its multi-token-prediction layers, for speculative decoding.
  'llm-mtp': {
    constant: { $const: 'QWEN3_5_0_8B_MTP_Q4_K_M' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048 }
  },

  // The same model without its MTP layers, drafted for by `llm-mtp`'s head.
  'llm-no-mtp': {
    constant: { $const: 'QWEN3_5_0_8B_MULTIMODAL_Q4_K_M' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048 }
  },

  // The DSpark pair the addon's own tests use, pinned until the pair is in the registry.
  'llm-dspark': {
    modelSrc:
      'https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/resolve/8ed288026e23958ad9dfa92d53ed773a8eee7125/LFM2.5-1.2B-Instruct-Q4_K_M.gguf',
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048 }
  },

  // The DSpark drafter for `llm-dspark`. Only ever loaded as its `draftModelSrc`.
  'llm-dspark-draft': {
    modelSrc:
      'https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-DSpark-GGUF/resolve/9235d674d3bbda8a775ca42a4275d11a8c0ab008/LFM2.5-1.2B-Instruct-DSpark-Q8_0.gguf',
    type: 'llamacpp-completion'
  },

  'llm-batch': {
    constant: { $const: 'LLAMA_3_2_1B_INST_Q4_0' },
    type: 'llm',
    config: { verbosity: 0, ctxSize: 4096, parallel: 4 }
  },

  'tools-batch': {
    constant: { $const: 'QWEN3_1_7B_INST_Q4' },
    type: 'llm',
    config: { ctxSize: 4096, tools: true, parallel: 2 }
  },

  'finetune-llm': {
    on: ['desktop'],
    constant: { $const: 'QWEN3_1_7B_INST_Q4' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048 }
  },

  'finetune-llm-qwen35': {
    on: ['desktop'],
    constant: { $const: 'QWEN3_5_0_8B_MULTIMODAL_Q8_0' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048 }
  },

  decision: {
    constant: { $const: 'LAYA_MULTILINGUAL_322M_Q8_0' },
    type: 'llamacpp-decision'
  },

  'decision-parity': {
    constant: { $const: 'LAYA_MULTILINGUAL_322M_Q8_0' },
    type: 'llamacpp-decision',
    // One slot runs a batch's states one after another, as separate calls do.
    config: { device: 'cpu', parallel: 1 }
  },

  // The registry has no causal decision model that takes images, so these tests
  // pin openjev and its projector, as the addon's own image tests do.
  'decision-image': {
    modelSrc:
      'https://huggingface.co/ggml-org/tinyopenjev-for-testing-gguf/resolve/953e44649ca8a71e5a8eee4676edebff2a45b2a2/tinyopenjev-for-testing-Q8_0.gguf',
    type: 'llamacpp-decision',
    config: {
      projectionModelSrc:
        'https://huggingface.co/ggml-org/tinyopenjev-for-testing-gguf/resolve/953e44649ca8a71e5a8eee4676edebff2a45b2a2/mmproj-tinyopenjev-for-testing-Q8_0.gguf'
    }
  },

  embeddings: {
    constant: { $const: 'GTE_LARGE_FP16' },
    type: 'llamacpp-embedding'
  },

  embeddinggemma2: {
    constant: { $const: 'EMBEDDINGGEMMA_2_Q8_0' },
    type: 'llamacpp-embedding',
    config: {
      projectionModelSrc: { $const: 'MMPROJ_EMBEDDINGGEMMA_2_Q8_0' },
      ctxSize: 2048,
      batchSize: 2048
    },
    configOn: { 'mobile-android': { flashAttention: 'off' } }
  },

  // Keep the elephant score and box checks on the CPU used to measure them.
  'instance-segmentation': {
    on: ['desktop-macos', 'desktop-linux', 'desktop-windows', 'mobile', 'electron', 'snap'],
    constant: { $const: 'RTMDET_INS_M_COCO_F16' },
    type: 'ggml-instance-segmentation',
    config: { backend: 'CPU', threads: 4 }
  },

  'instance-segmentation-auto': {
    on: ['desktop-macos', 'desktop-linux', 'desktop-windows'],
    constant: { $const: 'RTMDET_INS_M_COCO_F16' },
    type: 'ggml-instance-segmentation'
  },

  'image-embedding': {
    on: ['desktop-macos', 'desktop-linux', 'desktop-windows', 'mobile', 'electron', 'snap'],
    constant: { $const: 'MEGALOC_MIXED' },
    type: 'ggml-image-embedding',
    config: { backend: 'CPU', threads: 4 }
  },

  // The reranker the addon's own tests use, pinned until a reranker is in the registry.
  rerank: {
    modelSrc:
      'https://huggingface.co/ggml-org/models/resolve/499bc8821c6b12b4e53c5bffcb21ec206f212d81/jina-reranker-v1-tiny-en/ggml-model-f16.gguf',
    type: 'llamacpp-rerank'
  },

  whisper: {
    constant: { $const: 'WHISPER_TINY_Q8_0' },
    type: 'whispercpp-transcription',
    config: {
      vadModelSrc: { $const: 'VAD_SILERO_5_1_2' },
      audioFormat: 'f32le',
      strategy: 'greedy',
      language: 'en',
      translate: false,
      noTimestamps: false,
      singleSegment: false,
      temperature: 0.0,
      suppressBlank: true,
      suppressNst: true,
      vadParams: {
        threshold: 0.35,
        minSpeechDurationMs: 200,
        minSilenceDurationMs: 150,
        maxSpeechDurationS: 30.0,
        speechPadMs: 600,
        samplesOverlap: 0.3
      }
    }
  },

  tools: {
    constant: { $const: 'QWEN3_1_7B_INST_Q4' },
    type: 'llamacpp-completion',
    config: { ctxSize: 4096, tools: true }
  },

  'prefill-llm': {
    constant: { $const: 'QWEN3_5_0_8B_MULTIMODAL_Q4_K_M' },
    type: 'llamacpp-completion',
    config: { ctxSize: 4096, tools: true, parallel: 1 }
  },

  'prefill-llm-parallel': {
    constant: { $const: 'QWEN3_5_0_8B_MULTIMODAL_Q4_K_M' },
    type: 'llamacpp-completion',
    config: { ctxSize: 4096, tools: true, parallel: 2 }
  },

  // A prefill needs a message; this one comes from `systemPrompt`.
  'prefill-llm-system-prompt': {
    constant: { $const: 'QWEN3_5_0_8B_MULTIMODAL_Q4_K_M' },
    type: 'llamacpp-completion',
    config: {
      ctxSize: 4096,
      tools: true,
      parallel: 1,
      systemPrompt: 'Follow the user instructions. Be brief.'
    }
  },

  'tools-qwen35': {
    on: ['desktop', 'electron', 'snap'],
    constant: { $const: 'QWEN3_5_0_8B_MULTIMODAL_Q4_K_M' },
    type: 'llamacpp-completion',
    config: { ctxSize: 4096, tools: true }
  },

  // Pythonic tool calls (LFM2): the `llm-dspark` file, so no leg downloads more.
  'tools-pythonic': {
    on: ['desktop-linux', 'desktop-python', 'desktop-kotlin'],
    modelSrc:
      'https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/resolve/8ed288026e23958ad9dfa92d53ed773a8eee7125/LFM2.5-1.2B-Instruct-Q4_K_M.gguf',
    type: 'llamacpp-completion',
    config: { ctxSize: 4096, tools: true }
  },

  'tools-gemma4': {
    on: ['desktop-linux', 'desktop-python', 'desktop-kotlin'],
    constant: { $const: 'GEMMA4_2B_MULTIMODAL_Q4_K_M' },
    type: 'llamacpp-completion',
    config: { ctxSize: 4096, tools: true }
  },

  ocr: {
    constant: { $const: 'OCR_LATIN' },
    type: 'ggml-ocr',

    config: { langList: ['en'], detectorModelSrc: { $const: 'OCR_CRAFT' } }
  },

  // Index 0 selects a GPU or falls back to CPU, so the text is the same everywhere; only the
  // backend follows the hardware.
  'ocr-main-gpu': {
    on: ['desktop', 'electron', 'snap'],
    constant: { $const: 'OCR_LATIN' },
    type: 'ggml-ocr',
    config: {
      langList: ['en'],
      detectorModelSrc: { $const: 'OCR_CRAFT' },
      backendDevice: 'vulkan',
      mainGpu: 0
    },
    configOn: {
      'desktop-macos': { backendDevice: 'metal' },
      'electron-macos': { backendDevice: 'metal' }
    }
  },

  doctr: {
    on: ['desktop', 'electron', 'snap'],
    constant: { $const: 'OCR_DOCTR_RECOGNIZER' },
    type: 'ggml-ocr'
  },

  vla: {
    on: ['desktop', 'mobile'],
    constant: { $const: 'SMOLVLA_LIBERO_VISION_Q8' },
    type: 'ggml-vla',
    config: { backend: ['cpu'] }
  },

  'vla-pi05': {
    on: ['desktop'],
    constant: { $const: 'PI05_BASE_Q_AGGRESSIVE' },
    type: 'ggml-vla',
    config: { backend: ['cpu'] }
  },

  'vla-groot': {
    on: ['desktop'],
    constant: { $const: 'GROOT_MULTI_Q5_VF16' },
    type: 'ggml-vla',
    config: { backend: ['cpu'] }
  },

  'vla-groot-multi': {
    on: ['desktop'],
    constant: { $const: 'GROOT_MULTI_Q5_VF16' },
    type: 'ggml-vla',
    config: { backend: ['cpu'] }
  },

  classification: {
    constant: { $const: 'MOBILENETV3_3CLASS_V3_FP16' },
    type: 'ggml-classification'
  },

  echo: {
    type: 'echo',
    modelSrc: '',
    skipPreDownload: true
  },

  // The rag-e2e-plugin fixture: @qvac/rag in the worker, no weights of its own.
  'rag-e2e': {
    type: 'rag-e2e',
    modelSrc: '',
    skipPreDownload: true
  },

  'sharded-embeddings': {
    constant: { $const: 'GTE_LARGE_335M_FP16_SHARD' },
    type: 'llamacpp-embedding',
    skipPreDownload: true
  },

  'sharded-llm': {
    constant: { $const: 'LLAMA_3_2_1B_INST_Q4_0_SHARD' },
    type: 'llamacpp-completion',
    config: { verbosity: 0, ctxSize: 2048 },
    skipPreDownload: true
  },

  'indictrans-en-hi': {
    constant: { $const: 'MARIAN_EN_HI_INDIC_200M_Q4_0' },
    type: 'nmtcpp-translation',
    config: {
      engine: 'IndicTrans',
      from: 'eng_Latn',
      to: 'hin_Deva'
    }
  },

  'indictrans-hi-en': {
    constant: { $const: 'MARIAN_HI_EN_INDIC_200M_Q4_0' },
    type: 'nmtcpp-translation',
    config: {
      engine: 'IndicTrans',
      from: 'hin_Deva',
      to: 'eng_Latn'
    }
  },

  'bergamot-en-fr': {
    constant: { $const: 'BERGAMOT_EN_FR' },
    type: 'nmtcpp-translation',
    config: {
      engine: 'Bergamot',
      from: 'en',
      to: 'fr'
    }
  },

  /** The reverse pair, used only by the cache-reload test. */
  'bergamot-fr-en': {
    constant: { $const: 'BERGAMOT_FR_EN' },
    type: 'nmtcpp-translation',
    config: { engine: 'Bergamot', from: 'fr', to: 'en' },
    skipPreDownload: true
  },

  'bergamot-en-es': {
    constant: { $const: 'BERGAMOT_EN_ES' },
    type: 'nmtcpp-translation',
    config: {
      engine: 'Bergamot',
      from: 'en',
      to: 'es'
    }
  },

  'bergamot-es-it-pivot': {
    constant: { $const: 'BERGAMOT_ES_EN' },
    type: 'nmtcpp-translation',
    config: {
      engine: 'Bergamot',
      from: 'es',
      to: 'it',
      pivotModel: {
        modelSrc: { $const: 'BERGAMOT_EN_IT' },
        beamSize: 4,
        temperature: 0.3
      }
    }
  },

  'tts-chatterbox': {
    constant: { $const: 'TTS_T3_TURBO_EN_CHATTERBOX_Q4_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'chatterbox',
      language: 'en',
      useGpu: true,
      s3genModelSrc: { $const: 'TTS_S3GEN_EN_CHATTERBOX_Q4_0' },
      streamChunkTokens: 25,
      streamFirstChunkTokens: 10,
      cfmSteps: 1,
      referenceAudioSrc: { $asset: { kind: 'audio', file: 'transcription-short-wav.wav' } }
    }
  },

  'tts-parler': {
    // Every leg defines it for `model-fit-tts-parler`; mobile never loads it.
    skipPreDownloadOn: ['mobile'],
    constant: { $const: 'TTS_MINI_V1_EN_PARLER_TTS_Q8_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'parler',
      useGpu: true,
      seed: 42,
      topK: 1,
      maxFrames: 430,
      streamChunkTokens: 43,
      streamFirstChunkTokens: 20
    }
  },

  'tts-parler-indic': {
    constant: { $const: 'TTS_INDIC_MULTILINGUAL_PARLER_TTS_Q8_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'parler',
      useGpu: true,
      seed: 42,
      topK: 1,
      maxFrames: 430,
      normalizeNumbers: true
    }
  },

  'tts-cosyvoice3': {
    constant: { $const: 'TTS_COSYVOICE3_LLM_COSYVOICE_Q4_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'cosyvoice3',
      useGpu: true,
      seed: 42
    }
  },

  'tts-cosyvoice3-native-stream': {
    constant: { $const: 'TTS_COSYVOICE3_LLM_COSYVOICE_Q4_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'cosyvoice3',
      useGpu: true,
      seed: 42,
      streamChunkTokens: 25,
      streamFirstChunkTokens: 10
    }
  },

  'tts-moss-sfx': {
    on: ['desktop-linux'],
    constant: { $const: 'AUDIOGEN_MOSS_SFX_V2_Q8_0' },
    constantSourceOnly: true,
    type: 'tts-ggml',
    config: { ttsEngine: 'moss-sfx', useGpu: true, seed: 42 }
  },

  'tts-moss-speech': {
    on: ['desktop'],
    constant: { $const: 'TTS_MOSS_SPEECH_Q8_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'moss-speech',
      useGpu: true,
      mossSpeechCodecModelSrc: { $const: 'TTS_CODEC_MOSS_SPEECH_F16' }
    }
  },

  'tts-qwen3-tts': {
    on: ['desktop'],
    constant: { $const: 'TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'qwen3-tts',
      language: 'en',
      useGpu: true,
      qwen3TtsCodecModelSrc: { $const: 'TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0' },
      referenceAudioSrc: { $asset: { kind: 'audio', file: 'transcription-short-wav.wav' } }
    }
  },

  'tts-audio8': {
    constant: { $const: 'TTS_LM_MULTILINGUAL_AUDIO8_Q8_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'audio8',
      audio8CodecDecoderModelSrc: { $const: 'TTS_CODEC_DECODER_AUDIO8_Q8_0' },
      greedy: true,
      maxFrames: 130,
      seed: 42
    }
  },

  'tts-supertonic': {
    constant: { $const: 'TTS_EN_SUPERTONIC_Q4_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'supertonic',
      language: 'en',
      voice: 'F1',
      useGpu: true
    }
  },

  'tts-supertonic-multilingual': {
    constant: { $const: 'TTS_MULTILINGUAL_SUPERTONIC3_Q4_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'supertonic',
      language: 'es',
      voice: 'F1',
      useGpu: true
    }
  },

  // Same model with 8 kHz output, for the sample-rate ratio test.
  'tts-supertonic-8k': {
    constant: { $const: 'TTS_EN_SUPERTONIC_Q4_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'supertonic',
      language: 'en',
      voice: 'F1',
      useGpu: true,
      outputSampleRate: 8000
    }
  },

  'tts-supertonic-enhanced': {
    constant: { $const: 'TTS_EN_SUPERTONIC_Q4_0' },
    type: 'tts-ggml',
    config: {
      ttsEngine: 'supertonic',
      language: 'en',
      voice: 'F1',
      useGpu: true,
      lavasrDenoiserModelSrc: { $const: 'TTS_DENOISER_LAVASR_FP16' },
      lavasrEnhancerModelSrc: { $const: 'TTS_ENHANCER_LAVASR_FP16' }
    }
  },

  'parakeet-tdt': {
    constant: { $const: 'PARAKEET_TDT_0_6B_V3_Q4_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  'parakeet-ctc': {
    constant: { $const: 'PARAKEET_CTC_0_6B_Q4_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  'parakeet-unified': {
    constant: { $const: 'PARAKEET_UNIFIED_0_6B_Q4_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  'parakeet-indic-conformer': {
    on: ['desktop', 'electron', 'snap'],
    constant: { $const: 'PARAKEET_INDIC_CONFORMER_600M_Q4_0' },
    type: 'parakeet-transcription',
    config: { language: 'hi' }
  },

  'parakeet-sortformer': {
    constant: { $const: 'PARAKEET_SORTFORMER_4SPK_V2_1_Q4_0' },
    type: 'parakeet-transcription',
    config: {}
  },
  'moss-transcribe': {
    constant: { $const: 'MOSS_TRANSCRIBE_DIARIZE_Q8_0' },
    type: 'moss-transcribe',
    config: { useGpu: false, threads: 4 }
  },
  'nemotron-diarization': {
    constant: { $const: 'PARAKEET_NEMOTRON_3_DIARIZATION_Q8_0' },
    type: 'parakeet-transcription',
    config: { useGpu: false, threads: 4 }
  },

  'parakeet-eou': {
    constant: { $const: 'PARAKEET_EOU_120M_V1_Q4_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  'parakeet-transcribepsy': {
    constant: { $const: 'PARAKEET_TRANSCRIBEPSY_250M_Q8_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  // The same GGUF with explicit 15 s long-form windows (188 encoder frames) and
  // 1.28 s of context on each side, so a fixture longer than one window is
  // encoded in pieces and stitched back together.
  'parakeet-transcribepsy-windowed': {
    constant: { $const: 'PARAKEET_TRANSCRIBEPSY_250M_Q8_0' },
    type: 'parakeet-transcription',
    config: { longFormWindowFrames: 188, longFormContextFrames: 16 }
  },

  // The Core ML distribution: an encoder-less GGUF whose encoder and decoder
  // bundles the loader stages beside it on macOS and iOS. Anywhere else the
  // load is refused, so the key exists only where it can load.
  'parakeet-transcribepsy-coreml': {
    on: ['desktop-macos', 'electron-macos', 'mobile-ios'],
    constant: { $const: 'PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  // The full 25-language TranscribePsy-250M-EU: one GGUF with its CAFE language
  // adapters and gate embedded. ggml on every platform (no Core ML
  // distribution); without `language` the gate routes each recording itself.
  'parakeet-transcribepsy-eu': {
    constant: { $const: 'PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  // The same GGUF pinned to its English trunk (`language: "en"`), the route
  // the gate would pick for the English fixtures; `"other"` would select the
  // non-English adapters instead.
  'parakeet-transcribepsy-eu-en': {
    constant: { $const: 'PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0' },
    type: 'parakeet-transcription',
    config: { language: 'en' }
  },

  // TranscribePsy2-250M-EU-sub: eight European languages, nothing to set. On
  // macOS and iOS the loader also stages its encoder and decoder Core ML
  // bundles from the registry.
  'parakeet-transcribepsy2': {
    constant: { $const: 'PARAKEET_TRANSCRIBEPSY2_250M_Q8_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  // TranscribePsy2-0.6B at Q5_0, the 25-language model's smallest download
  // near the reference accuracy.
  'parakeet-transcribepsy2-0-6b': {
    constant: { $const: 'PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0' },
    type: 'parakeet-transcription',
    config: {}
  },

  // Conversation mode, on the JS desktop legs only, with models other entries already fetch. The
  // Windows engine refuses a language model left on the CPU while Fabric has Vulkan devices, as the
  // Windows GPU runner does, so the model goes on the GPU there.
  conversation: {
    on: ['desktop-macos', 'desktop-linux', 'desktop-windows'],
    constant: { $const: 'QWEN3_1_7B_INST_Q4' },
    type: 'ggml-conversation',
    config: {
      asrModelSrc: { $const: 'PARAKEET_TRANSCRIBEPSY_250M_Q8_0' },
      ttsModelSrc: { $const: 'TTS_MULTILINGUAL_SUPERTONIC3_Q4_0' },
      speechVadModelSrc: { $const: 'VAD_SILERO_5_1_2' }
    },
    configOn: { 'desktop-windows': { useGpu: true } }
  },

  bci: {
    // Defined on every leg: `model-fit-bci` assesses the load without running it. Mobile
    // never loads it, so it must not pay for the weights.
    skipPreDownloadOn: ['mobile'],
    constant: { $const: 'BCI_WINDOWED' },
    type: 'bci-whispercpp-transcription',
    config: {
      whisperConfig: { language: 'en', temperature: 0.0 },
      miscConfig: { captionEnabled: false },

      bciConfig: { dayIdx: 1 }
    }
  },

  vision: {
    constant: { $const: 'VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M' },
    type: 'llamacpp-completion',
    config: {
      ctxSize: 4096,
      imageNoUpscale: 'on',
      projectionModelSrc: { $const: 'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0' }
    }
  },

  'vision-batch': {
    constant: { $const: 'VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M' },
    type: 'llamacpp-completion',
    config: {
      ctxSize: 2048,
      parallel: 2,
      imageNoUpscale: 'on',
      projectionModelSrc: { $const: 'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0' }
    }
  },

  'vision-upscale': {
    constant: { $const: 'VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M' },
    type: 'llamacpp-completion',
    config: {
      ctxSize: 4096,
      imageNoUpscale: 'off',
      projectionModelSrc: { $const: 'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0' }
    }
  },

  diffusion: {
    // Every leg defines it for `model-fit-diffusion`; only desktop loads it.
    skipPreDownloadOn: ['electron', 'mobile'],
    constant: { $const: 'FLUX_2_KLEIN_4B_Q4_0' },
    type: 'sdcpp-generation',
    config: {
      device: 'gpu',
      threads: 4,
      prediction: 'flux2_flow',
      llmModelSrc: { $const: 'QWEN3_4B_Q4_K_M' },
      vaeModelSrc: { $const: 'FLUX_2_KLEIN_4B_VAE' }
    }
  },

  // FLUX.2 [klein] with its denoiser and text encoder on Core ML, for
  // `model-fit-diffusion-flux2-coreml`. The fitter sizes the sidecars from the
  // registry's file lists, so nothing downloads it; Core ML sources load only on
  // macOS and iOS.
  'diffusion-flux2-coreml': {
    on: ['desktop-macos', 'mobile-ios'],
    skipPreDownloadOn: ['desktop', 'mobile'],
    constant: { $const: 'FLUX_2_KLEIN_4B_Q4_0' },
    type: 'sdcpp-generation',
    config: {
      device: 'gpu',
      threads: 4,
      prediction: 'flux2_flow',
      llmModelSrc: { $const: 'QWEN3_4B_Q4_K_M' },
      vaeModelSrc: { $const: 'FLUX_2_KLEIN_4B_VAE' },
      coremlDiffusionModelSrc:
        'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/klein4b_512',
      coremlTextEncoderModelSrc:
        'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/qwen3_te_512'
    }
  },

  // MOSS-Image pulls about 16 GB, so it runs on the Linux JS leg only.
  'diffusion-moss': {
    on: ['desktop-linux'],
    constant: { $const: 'MOSS_IMAGE_SFT_5B_BF16' },
    type: 'sdcpp-generation',
    config: {
      device: 'gpu',
      threads: 4,
      flashAttention: true,
      llmModelSrc: { $const: 'QWEN3_5_9B_MULTIMODAL_Q4_K_M' },
      vaeModelSrc: { $const: 'MOSS_IMAGE_VAE' },
      tokenizerSrc: { $const: 'MOSS_IMAGE_SFT_TOKENIZER' }
    }
  },

  world: {
    on: ['desktop-linux', 'desktop-python', 'desktop-kotlin'],
    constant: { $const: 'ABOT_WORLD_0_5B_Q8_0' },
    type: 'sdcpp-generation',
    config: {
      mode: 'world',
      taehvModelSrc: { $const: 'ABOT_WORLD_0_5B_LF_TAEHV_VAE' },
      t5XxlModelSrc: { $const: 'UMT5_XXL_ENC_Q8_0' },
      vaeModelSrc: { $const: 'ABOT_WORLD_0_5B_LF_WAN_VAE' },
      world: { seed: 42, kvCache: true, frameJpegQuality: 85 }
    }
  },

  'audiogen-turbo': {
    // Every leg defines it for `model-fit-audiogen`; only desktop loads it.
    skipPreDownloadOn: ['electron', 'mobile'],
    type: 'audiogen-ggml',
    config: {
      textEncModelSrc: { $const: 'AUDIOGEN_QWEN3_EMBEDDING_0_6B_Q8_0' },
      lmModelSrc: { $const: 'AUDIOGEN_ACESTEP_5HZ_LM_0_6B_Q8_0' },
      ditModelSrc: { $const: 'AUDIOGEN_ACESTEP_V15_TURBO_Q4_K_M' },
      vaeModelSrc: { $const: 'AUDIOGEN_VAE_BF16' },
      useGpu: true,
      inferenceSteps: 8
    }
  },

  'diffusion-fa': {
    on: ['desktop'],
    constant: { $const: 'FLUX_2_KLEIN_4B_Q4_0' },
    type: 'sdcpp-generation',
    config: {
      device: 'gpu',
      threads: 4,
      prediction: 'flux2_flow',
      llmModelSrc: { $const: 'QWEN3_4B_Q4_K_M' },
      vaeModelSrc: { $const: 'FLUX_2_KLEIN_4B_VAE' },
      diffusionFlashAttention: true
    }
  },

  'diffusion-fa-disabled': {
    on: ['desktop'],
    constant: { $const: 'FLUX_2_KLEIN_4B_Q4_0' },
    type: 'sdcpp-generation',
    config: {
      device: 'gpu',
      threads: 4,
      prediction: 'flux2_flow',
      llmModelSrc: { $const: 'QWEN3_4B_Q4_K_M' },
      vaeModelSrc: { $const: 'FLUX_2_KLEIN_4B_VAE' },
      diffusionFlashAttention: false
    }
  },

  'diffusion-esrgan': {
    on: ['desktop'],
    constant: { $const: 'FLUX_2_KLEIN_4B_Q4_0' },
    type: 'sdcpp-generation',
    config: {
      device: 'gpu',
      threads: 4,
      prediction: 'flux2_flow',
      llmModelSrc: { $const: 'QWEN3_4B_Q4_K_M' },
      vaeModelSrc: { $const: 'FLUX_2_KLEIN_4B_VAE' },
      upscaler: {
        type: 'esrgan',
        modelSrc: { $const: 'REALESRGAN_X4PLUS_ANIME_6B' },
        tileSize: 128
      }
    }
  },

  'diffusion-esrgan-fit-probe': {
    on: ['desktop'],
    constant: { $const: 'FLUX_2_KLEIN_4B_Q4_0' },
    type: 'sdcpp-generation',
    config: {
      device: 'gpu',
      threads: 4,
      prediction: 'flux2_flow',
      llmModelSrc: { $const: 'QWEN3_4B_Q4_K_M' },
      vaeModelSrc: { $const: 'FLUX_2_KLEIN_4B_VAE' },
      upscaler: {
        type: 'esrgan',
        modelSrc: { $const: 'REALESRGAN_X4PLUS_ANIME_6B' },
        tileSize: 128
      }
    }
  },

  upscaler: {
    on: ['desktop'],
    constant: { $const: 'REALESRGAN_X4PLUS_ANIME_6B' },
    type: 'sdcpp-generation',
    config: {
      mode: 'upscale',
      upscaler: {
        tileSize: 128
      }
    }
  },

  'upscaler-cpu': {
    on: ['desktop'],
    constant: { $const: 'REALESRGAN_X4PLUS_ANIME_6B' },
    type: 'sdcpp-generation',
    config: {
      mode: 'upscale',
      device: 'cpu',
      upscaler: {
        tileSize: 64
      }
    }
  }
}
