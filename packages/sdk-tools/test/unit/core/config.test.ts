import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  FLUX_2_KLEIN_4B_VAE,
  PARAKEET_SORTFORMER_4SPK_V2_1_Q8_0,
  TTS_S3GEN_EN_CHATTERBOX,
  WHISPER_EN_TINY_Q8_0,
  LAYA_MULTILINGUAL_322M_Q8_0
} from '@qvac/sdk'
import { parseServeConfig } from '@/serve/core/config'
import { resolveExplicitServeModel, resolveModelConstant } from '@/serve/core/config/models'
import { resolveNestedModelSrcConstants } from '@/serve/core/config/nested-model-src'

describe('resolveExplicitServeModel', () => {
  it('routes the decisions model type to its own endpoint category', () => {
    assert.deepEqual(resolveExplicitServeModel('llamacpp-decision', { device: 'gpu' }), {
      sdkType: 'llamacpp-decision',
      endpointCategory: 'decision',
      config: { device: 'gpu' }
    })
  })

  it('maps whispercpp-audio-translation to whispercpp-transcription and audio-translation', () => {
    const r = resolveExplicitServeModel('whispercpp-audio-translation', {
      whisperConfig: { language: 'auto', threads: 4 }
    })
    assert.equal(r.sdkType, 'whispercpp-transcription')
    assert.equal(r.endpointCategory, 'audio-translation')
    assert.equal(r.config['translate'], true)
    assert.equal(r.config['language'], 'auto')
    assert.equal(r.config['threads'], 4)
    assert.equal('whisperConfig' in r.config, false)
  })

  it('creates translate when config was empty', () => {
    const r = resolveExplicitServeModel('whispercpp-audio-translation', {})
    assert.equal(r.config['translate'], true)
  })

  it('forces translate true when operator set translate false (nested)', () => {
    const r = resolveExplicitServeModel('whispercpp-audio-translation', {
      whisperConfig: { translate: false }
    })
    assert.equal(r.config['translate'], true)
    assert.equal('whisperConfig' in r.config, false)
  })

  it('forces translate true when operator set translate false (top-level)', () => {
    const r = resolveExplicitServeModel('whispercpp-audio-translation', { translate: false })
    assert.equal(r.config['translate'], true)
  })

  it('passes through non-virtual types unchanged', () => {
    const r = resolveExplicitServeModel('whispercpp-transcription', {
      whisperConfig: { translate: false }
    })
    assert.equal(r.sdkType, 'whispercpp-transcription')
    assert.equal(r.endpointCategory, 'transcription')
    assert.equal((r.config['whisperConfig'] as Record<string, unknown>)['translate'], false)
  })
})

describe('sdcpp-generation endpoint categories', () => {
  for (const [mode, category] of [
    [undefined, 'image'],
    ['diffusion', 'image'],
    ['video', 'video'],
    ['upscale', 'upscale'],
    ['world', 'world']
  ] as const) {
    it(`gives mode ${mode ?? '(unset)'} the ${category} category`, () => {
      const config = mode === undefined ? {} : { mode }
      for (const type of ['sdcpp-generation', 'diffusion']) {
        assert.equal(resolveExplicitServeModel(type, config).endpointCategory, category)
      }
    })
  }

  it('resolves a model constant by its configured mode', () => {
    const r = resolveModelConstant('upscaler', {
      model: 'REALESRGAN_X4PLUS',
      config: { mode: 'upscale' }
    })
    assert.equal(r.sdkType, 'sdcpp-generation')
    assert.equal(r.endpointCategory, 'upscale')
  })

  for (const mode of ['upscal', 'IMAGE', 5]) {
    it(`refuses mode ${JSON.stringify(mode)} when the alias is resolved`, () => {
      assert.throws(
        () => resolveModelConstant('upscaler', { model: 'REALESRGAN_X4PLUS', config: { mode } }),
        {
          message:
            'serve.models.upscaler.config.mode: expected one of "diffusion", "video", "upscale", ' +
            `"world", got ${JSON.stringify(mode)}`
        }
      )
    })
  }

  it('refuses an unknown mode on an explicit entry', () => {
    assert.throws(
      () =>
        parseServeConfig(
          {
            serve: {
              models: {
                art: { src: '/m.gguf', type: 'sdcpp-generation', config: { mode: 'upscal' } }
              }
            }
          },
          {}
        ),
      /^Error: serve\.models\.art\.config\.mode: expected one of/
    )
  })

  it('leaves other model types alone when their config carries a mode', () => {
    const r = resolveExplicitServeModel('llamacpp-completion', { mode: 'upscale' })
    assert.equal(r.endpointCategory, 'chat')
  })
})

describe('legacy model type aliases', () => {
  for (const [alias, category] of [
    ['bci', 'bci'],
    ['audiogen', 'audiogen'],
    ['vla', 'vla'],
    ['classification', 'classification'],
    ['ocr', 'ocr']
  ] as const) {
    it(`maps ${alias} to ${category}`, () => {
      assert.equal(resolveExplicitServeModel(alias, {}).endpointCategory, category)
    })
  }
})

describe('resolveModelConstant', () => {
  it('resolves a constant to its registry src and canonical engine', () => {
    const r = resolveModelConstant('alias', { model: 'WHISPER_EN_TINY_Q8_0' })
    assert.equal(r.modelSrc, WHISPER_EN_TINY_Q8_0)
    assert.equal(r.sdkType, WHISPER_EN_TINY_Q8_0.engine)
    assert.equal(r.endpointCategory, 'transcription')
  })

  it('uses the decision engine when a constant shares the embedding addon category', () => {
    const r = resolveModelConstant('decision', { model: LAYA_MULTILINGUAL_322M_Q8_0.name })
    assert.equal(r.modelSrc, LAYA_MULTILINGUAL_322M_Q8_0)
    assert.equal(LAYA_MULTILINGUAL_322M_Q8_0.addon, 'embeddings')
    assert.equal(r.sdkType, 'llamacpp-decision')
    assert.equal(r.endpointCategory, 'decision')
  })

  it('falls back to the addon for a legacy constant without engine metadata', () => {
    const descriptor = Object.getOwnPropertyDescriptor(WHISPER_EN_TINY_Q8_0, 'engine')!
    Object.defineProperty(WHISPER_EN_TINY_Q8_0, 'engine', { value: undefined })
    try {
      const r = resolveModelConstant('legacy', { model: WHISPER_EN_TINY_Q8_0.name })
      assert.equal(r.sdkType, WHISPER_EN_TINY_Q8_0.addon)
      assert.equal(r.endpointCategory, 'transcription')
    } finally {
      Object.defineProperty(WHISPER_EN_TINY_Q8_0, 'engine', descriptor)
    }
  })

  it('honors a type override on a constant entry (whisper → audio-translation)', () => {
    const r = resolveModelConstant('alias', {
      model: 'WHISPER_EN_TINY_Q8_0',
      type: 'whispercpp-audio-translation',
      config: { language: 'auto' }
    })
    assert.equal(r.modelSrc, WHISPER_EN_TINY_Q8_0)
    assert.equal(r.sdkType, 'whispercpp-transcription')
    assert.equal(r.endpointCategory, 'audio-translation')
    assert.equal(r.config['translate'], true)
    assert.equal(r.config['language'], 'auto')
    assert.equal('whisperConfig' in r.config, false)
  })

  it('throws on unknown constant names', () => {
    assert.throws(
      () => resolveModelConstant('alias', { model: 'NOT_A_REAL_CONST' }),
      /unknown model constant "NOT_A_REAL_CONST"/
    )
  })

  it('defaults constant entries to preload:true unless explicitly disabled', () => {
    assert.equal(resolveModelConstant('a', { model: 'WHISPER_EN_TINY_Q8_0' }).preload, true)
    assert.equal(
      resolveModelConstant('a', { model: 'WHISPER_EN_TINY_Q8_0', preload: false }).preload,
      false
    )
  })

  it('resolves nested companion *ModelSrc constant names in config', () => {
    const r = resolveModelConstant('chatterbox', {
      model: 'WHISPER_EN_TINY_Q8_0',
      type: 'tts',
      config: {
        ttsEngine: 'chatterbox',
        language: 'en',
        s3genModelSrc: 'TTS_S3GEN_EN_CHATTERBOX'
      }
    })
    assert.equal(r.config['s3genModelSrc'], TTS_S3GEN_EN_CHATTERBOX)
    assert.equal(r.config['ttsEngine'], 'chatterbox')
  })
})

describe('resolveNestedModelSrcConstants', () => {
  it('rewrites *ModelSrc constant names and leaves paths / registry URLs', () => {
    const out = resolveNestedModelSrcConstants({
      llmModelSrc: 'FLUX_2_KLEIN_4B_VAE',
      vaeModelSrc: 'registry://hf/example/vae.gguf',
      s3genModelSrc: './local/s3gen.gguf',
      steps: 20
    })
    assert.equal(out['llmModelSrc'], FLUX_2_KLEIN_4B_VAE)
    assert.equal(out['vaeModelSrc'], 'registry://hf/example/vae.gguf')
    assert.equal(out['s3genModelSrc'], './local/s3gen.gguf')
    assert.equal(out['steps'], 20)
  })

  it('treats every *Src key as a model source', () => {
    const out = resolveNestedModelSrcConstants({
      srcVocabSrc: 'WHISPER_EN_TINY_Q8_0',
      tokenizerSrc: './models/tokenizer.json',
      referenceAudioSrc: 'voice.wav'
    })
    assert.equal(out['srcVocabSrc'], WHISPER_EN_TINY_Q8_0)
    assert.equal(out['tokenizerSrc'], './models/tokenizer.json')
    assert.equal(out['referenceAudioSrc'], 'voice.wav')
  })

  it('resolves each entry of a *Srcs list and nested modelSrc', () => {
    const out = resolveNestedModelSrcConstants({
      dialogueReferenceSrcs: ['WHISPER_EN_TINY_Q8_0', './speaker2.wav'],
      pivotModel: { modelSrc: 'TTS_S3GEN_EN_CHATTERBOX' }
    })
    assert.deepEqual(out['dialogueReferenceSrcs'], [WHISPER_EN_TINY_Q8_0, './speaker2.wav'])
    const pivot = out['pivotModel'] as Record<string, unknown>
    assert.equal(pivot['modelSrc'], TTS_S3GEN_EN_CHATTERBOX)
  })

  it('rewrites nested objects and upscaler.modelSrc', () => {
    const out = resolveNestedModelSrcConstants({
      whisperConfig: { vadModelSrc: 'WHISPER_EN_TINY_Q8_0' },
      upscaler: { type: 'esrgan', modelSrc: 'TTS_S3GEN_EN_CHATTERBOX' }
    })
    const whisper = out['whisperConfig'] as Record<string, unknown>
    const upscaler = out['upscaler'] as Record<string, unknown>
    assert.equal(whisper['vadModelSrc'], WHISPER_EN_TINY_Q8_0)
    assert.equal(upscaler['modelSrc'], TTS_S3GEN_EN_CHATTERBOX)
  })

  it("rewrites a nested object's own modelSrc, as the parakeet speaker-attribution diarizer", () => {
    const out = resolveNestedModelSrcConstants({
      backend: 'cpu',
      speakerAttribution: { modelSrc: 'PARAKEET_SORTFORMER_4SPK_V2_1_Q8_0', padSegmentMs: 250 }
    })
    const attribution = out['speakerAttribution'] as Record<string, unknown>
    assert.equal(attribution['modelSrc'], PARAKEET_SORTFORMER_4SPK_V2_1_Q8_0)
    assert.equal(attribution['padSegmentMs'], 250)
    assert.equal(out['backend'], 'cpu')
  })

  it('throws on unknown CONSTANT_CASE companion names with accepted forms', () => {
    assert.throws(
      () =>
        resolveNestedModelSrcConstants(
          { s3genModelSrc: 'NOT_A_REAL_CONST' },
          'serve.models.tts.config'
        ),
      /serve\.models\.tts\.config\.s3genModelSrc: unknown model constant "NOT_A_REAL_CONST".*SDK model constant name.*registry:\/\/.*filesystem path/
    )
  })

  it('leaves bare filenames alone', () => {
    const out = resolveNestedModelSrcConstants({ s3genModelSrc: 's3gen.gguf' })
    assert.equal(out['s3genModelSrc'], 's3gen.gguf')
  })
})

describe('parseServeConfig src', () => {
  it('requires src for an alias without a model constant', () => {
    assert.throws(
      () => parseServeConfig({ serve: { models: { cls: { type: 'ggml-classification' } } } }, {}),
      /serve\.models\.cls: "src" is required/
    )
    assert.throws(
      () => parseServeConfig({ serve: { models: { ocr: { type: 'ggml-ocr' } } } }, {}),
      /serve\.models\.ocr: "src" is required/
    )
  })

  it('loads the classifier from its model constant', () => {
    const cfg = parseServeConfig(
      { serve: { models: { cls: { model: 'MOBILENETV3_3CLASS_V3_FP16' } } } },
      {}
    )
    const cls = cfg.models.get('cls')!
    assert.equal(cls.endpointCategory, 'classification')
    assert.equal(
      typeof cls.modelSrc === 'object' && cls.modelSrc.name,
      'MOBILENETV3_3CLASS_V3_FP16'
    )
  })
})

describe('parseServeConfig enableAdmin', () => {
  it('is off unless the flag or serve.enableAdmin turns it on', () => {
    assert.equal(parseServeConfig({}, {}).enableAdmin, false)
    assert.equal(parseServeConfig({}, { enableAdmin: true }).enableAdmin, true)
    assert.equal(parseServeConfig({ serve: { enableAdmin: true } }, {}).enableAdmin, true)
  })

  it('rejects a non-boolean serve.enableAdmin', () => {
    assert.throws(
      () => parseServeConfig({ serve: { enableAdmin: 'yes' } }, {}),
      /serve\.enableAdmin must be a boolean/
    )
  })
})

describe('parseServeConfig nested companions', () => {
  it('resolves nested constants for explicit image / video entries', () => {
    const cfg = parseServeConfig(
      {
        serve: {
          models: {
            flux: {
              src: 'FLUX_2_KLEIN_4B_Q4_0',
              type: 'sdcpp-generation',
              config: {
                llmModelSrc: 'FLUX_2_KLEIN_4B_VAE',
                vaeModelSrc: 'FLUX_2_KLEIN_4B_VAE'
              }
            },
            wan: {
              src: 'placeholder',
              type: 'sdcpp-video',
              config: {
                t5XxlModelSrc: 'TTS_S3GEN_EN_CHATTERBOX'
              }
            }
          }
        }
      },
      {}
    )
    const flux = cfg.models.get('flux')!
    assert.equal(flux.config['llmModelSrc'], FLUX_2_KLEIN_4B_VAE)
    assert.equal(flux.config['vaeModelSrc'], FLUX_2_KLEIN_4B_VAE)
    const wan = cfg.models.get('wan')!
    assert.equal(wan.sdkType, 'sdcpp-generation')
    assert.equal(wan.endpointCategory, 'video')
    assert.equal(wan.config['mode'], 'video')
    assert.equal(wan.config['t5XxlModelSrc'], TTS_S3GEN_EN_CHATTERBOX)
  })

  it('defaults explicit {src,type} entries to preload:false unless opted in', () => {
    const cfg = parseServeConfig(
      {
        serve: {
          models: {
            lazy: { src: 'placeholder', type: 'sdcpp-video' },
            eager: { src: 'placeholder', type: 'sdcpp-video', preload: true }
          }
        }
      },
      {}
    )
    assert.equal(cfg.models.get('lazy')!.preload, false)
    assert.equal(cfg.models.get('eager')!.preload, true)
  })

  it('carries a per-alias modelFitPolicy on both entry shapes', () => {
    const cfg = parseServeConfig(
      {
        serve: {
          models: {
            constant: { model: 'WHISPER_EN_TINY_Q8_0', modelFitPolicy: 'refuse' },
            explicit: { src: 'placeholder', type: 'sdcpp-video', modelFitPolicy: 'off' },
            unset: { model: 'WHISPER_EN_TINY_Q8_0' }
          }
        }
      },
      {}
    )
    assert.equal(cfg.models.get('constant')!.modelFitPolicy, 'refuse')
    assert.equal(cfg.models.get('explicit')!.modelFitPolicy, 'off')
    assert.equal('modelFitPolicy' in cfg.models.get('unset')!, false)
  })

  it('rejects a modelFitPolicy that is not one of the policies', () => {
    assert.throws(
      () => resolveModelConstant('a', { model: 'WHISPER_EN_TINY_Q8_0', modelFitPolicy: 'warn' }),
      /serve\.models\.a\.modelFitPolicy: expected one of "log", "refuse", "off", got "warn"/
    )
  })

  it('carries a per-alias fallbackSrc for catalog models', () => {
    const cfg = parseServeConfig(
      {
        serve: {
          models: {
            constant: {
              model: 'WHISPER_EN_TINY_Q8_0',
              fallbackSrc: 'https://mirror.example.invalid/ggml-tiny.en-q8_0.bin'
            },
            explicit: {
              src: 'WHISPER_EN_TINY_Q8_0',
              type: 'whispercpp-transcription',
              fallbackSrc: '/models/ggml-tiny.en-q8_0.bin'
            },
            unset: { model: 'WHISPER_EN_TINY_Q8_0' }
          }
        }
      },
      {}
    )
    assert.equal(
      cfg.models.get('constant')!.fallbackSrc,
      'https://mirror.example.invalid/ggml-tiny.en-q8_0.bin'
    )
    assert.equal(cfg.models.get('explicit')!.fallbackSrc, '/models/ggml-tiny.en-q8_0.bin')
    assert.equal('fallbackSrc' in cfg.models.get('unset')!, false)
    assert.equal('fallbackSrc' in cfg.models.get('constant')!.config, false)
  })

  it('rejects fallbackSrc on an explicit entry whose src is not a model constant', () => {
    assert.throws(
      () =>
        parseServeConfig(
          {
            serve: {
              models: {
                local: {
                  src: '/models/ggml-tiny.en-q8_0.bin',
                  type: 'whispercpp-transcription',
                  fallbackSrc: '/backup/ggml-tiny.en-q8_0.bin'
                }
              }
            }
          },
          {}
        ),
      /serve\.models\.local\.fallbackSrc: only applies to a catalog model/
    )
  })

  it('carries fallbackSrc on an explicit registry:// src of a catalog model', () => {
    const cfg = parseServeConfig(
      {
        serve: {
          models: {
            registry: {
              src: WHISPER_EN_TINY_Q8_0.src,
              type: 'whispercpp-transcription',
              fallbackSrc: '/models/ggml-tiny.en-q8_0.bin'
            }
          }
        }
      },
      {}
    )
    assert.equal(cfg.models.get('registry')!.fallbackSrc, '/models/ggml-tiny.en-q8_0.bin')
  })

  it('rejects fallbackSrc on a registry:// src that is not in the catalog', () => {
    assert.throws(
      () =>
        parseServeConfig(
          {
            serve: {
              models: {
                registry: {
                  src: 'registry://s3/not-in-catalog/model.gguf',
                  type: 'llamacpp-completion',
                  fallbackSrc: '/backup/model.gguf'
                }
              }
            }
          },
          {}
        ),
      /serve\.models\.registry\.fallbackSrc: only applies to a catalog model/
    )
  })

  it('rejects fallbackSrc on a sharded or companion-set catalog model', () => {
    for (const model of ['GTE_LARGE_335M_FP16_SHARD', 'BCI_WINDOWED']) {
      assert.throws(
        () => resolveModelConstant('a', { model, fallbackSrc: '/backup/model.bin' }),
        /serve\.models\.a\.fallbackSrc: not supported for sharded or multi-file models/
      )
    }
    assert.throws(
      () =>
        parseServeConfig(
          {
            serve: {
              models: {
                explicit: {
                  src: 'GTE_LARGE_335M_FP16_SHARD',
                  type: 'llamacpp-embedding',
                  fallbackSrc: '/backup/model.gguf'
                }
              }
            }
          },
          {}
        ),
      /serve\.models\.explicit\.fallbackSrc: not supported for sharded or multi-file models/
    )
  })

  it('rejects a fallbackSrc that is not a non-empty string', () => {
    for (const fallbackSrc of ['', '   ', 42]) {
      assert.throws(
        () =>
          resolveModelConstant('a', {
            model: 'WHISPER_EN_TINY_Q8_0',
            fallbackSrc: fallbackSrc as string
          }),
        /serve\.models\.a\.fallbackSrc: expected an HTTP URL or a local file path/
      )
    }
  })

  it('points a fallbackSrc set inside config to the entry-level field', () => {
    assert.throws(
      () =>
        resolveModelConstant('qwen', {
          model: 'WHISPER_EN_TINY_Q8_0',
          config: { fallbackSrc: '/models/ggml-tiny.en-q8_0.bin' }
        }),
      /serve\.models\.qwen\.config\.fallbackSrc: fallbackSrc is a load option, not a model config field\. Set serve\.models\.qwen\.fallbackSrc instead\./
    )
  })

  it('leaves the ignored upscaler block unchanged for video entries', () => {
    const cfg = parseServeConfig(
      {
        serve: {
          models: {
            wan: {
              src: 'placeholder',
              type: 'sdcpp-video',
              config: {
                upscaler: {
                  type: 'esrgan',
                  modelSrc: 'IGNORED_VALUE'
                }
              }
            }
          }
        }
      },
      {}
    )
    const wan = cfg.models.get('wan')!
    assert.deepEqual(wan.config['upscaler'], {
      type: 'esrgan',
      modelSrc: 'IGNORED_VALUE'
    })
  })
})

describe('parseServeConfig legacy model config keys', () => {
  it('loads legacy keys as their camelCase names, resolving a renamed modelSrc constant', (t) => {
    const warn = t.mock.method(console, 'warn', () => {})
    const cfg = parseServeConfig(
      {
        serve: {
          models: {
            'legacy-llm': { model: 'QWEN3_600M_INST_Q4', config: { ctx_size: 2048 } },
            'legacy-upscale': {
              src: 'placeholder',
              type: 'sdcpp-generation',
              config: {
                mode: 'upscale',
                upscaler: { type: 'esrgan', model_src: 'TTS_S3GEN_EN_CHATTERBOX' }
              }
            }
          }
        }
      },
      {}
    )
    const llm = cfg.models.get('legacy-llm')!
    assert.equal(llm.config['ctxSize'], 2048)
    assert.equal('ctx_size' in llm.config, false)
    const upscaler = cfg.models.get('legacy-upscale')!.config['upscaler'] as Record<string, unknown>
    assert.deepEqual(upscaler, { type: 'esrgan', modelSrc: TTS_S3GEN_EN_CHATTERBOX })
    const messages = warn.mock.calls.map((call) => String(call.arguments[0]))
    assert.ok(
      messages.some(
        (m) =>
          m.includes('"serve.models.legacy-llm.config.ctx_size"') &&
          m.includes('"serve.models.legacy-llm.config.ctxSize"')
      )
    )
    assert.ok(
      messages.some(
        (m) =>
          m.includes('"serve.models.legacy-upscale.config.upscaler.model_src"') &&
          m.includes('"serve.models.legacy-upscale.config.upscaler.modelSrc"')
      )
    )
  })
})
