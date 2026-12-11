// Shared plugin definition for Piper-family VITS voices. It has no Bare, Node or addon imports:
// the worker entry and tests pass in the file system, hashing, the SDK's
// plugin helpers and a backend, so this file is the same under the QVAC worker and under tests.
//
// A backend runs one ONNX session:
//   name, addonPackage
//   configShape(z)                        extra loadModel config fields, or {}
//   open(modelPath, options)              -> session (may be a promise)
//   inputs(session)                       -> [{ name, type }] or null when it cannot inspect the graph
//   run(session, ids, scales, context)    -> Float32Array waveform (may be a promise)
//   cancel(session, requestId)            -> boolean, optional
//   close(session)
//   describe()                            -> plain object for voiceInfo
//   maxPhonemeIds                         hard request limit of the backend, optional
//
// File I/O uses the promise-based API shared by bare-fs and Node.

import {
  PIPER_MODEL_TYPE,
  DEFAULT_MAX_PHONEME_IDS,
  REQUEST_ID_PATTERN,
  parseVoiceConfig,
  requestToIds,
  assertPhonemeIds,
  floatToInt16,
  pcm16Wav,
  sampledRms,
  scalesFor
} from './piper-core.js'

const DEFAULT_FRAME_SAMPLES = 8192
const HASH_CHUNK_BYTES = 1024 * 1024
/** Cancelled request ids are remembered so a cancel that arrives first still wins; oldest go first. */
const MAX_REMEMBERED_CANCELS = 256

function pluginError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

export function createPiperPlugin({ backend, fs, crypto, z, definePlugin, defineHandler }) {
  const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, 'must be a lower-case SHA-256 hex digest')
  // Same shapes the SDK accepts for `modelSrc`: a path/URL string or a model descriptor.
  const sourceSchema = z.union([
    z.string().min(1),
    z.object({ src: z.string().min(1) }).catchall(z.unknown())
  ])

  const loadConfigSchema = z
    .object({
      /** Piper voice config (`<voice>.onnx.json`). Defaults to `<modelSrc>.json` beside the model. */
      configSrc: sourceSchema.optional(),
      /** The same voice config given inline, for applications that already hold it. Excludes configSrc. */
      voiceConfig: z.record(z.string(), z.unknown()).optional(),
      /** Refuse to open a model file whose bytes do not match. */
      expectedSha256: sha256Schema.optional(),
      /** Refuse a voice config whose bytes do not match. */
      expectedConfigSha256: sha256Schema.optional(),
      /** Overrides for the voice config's inference scales. Omit to keep the voice's own values. */
      noiseScale: z.number().min(0).max(4).optional(),
      lengthScale: z.number().positive().max(8).optional(),
      noiseW: z.number().min(0).max(4).optional(),
      /** Speaker index for multi-speaker voices. */
      speakerId: z.number().int().nonnegative().optional(),
      /** ONNX Runtime intra-op threads. Default 2. */
      threads: z.number().int().positive().max(64).optional(),
      /** ONNX Runtime inter-op threads. Default 1. */
      interOpThreads: z.number().int().positive().max(64).optional(),
      graphOptimization: z.enum(['disable', 'basic', 'extended', 'all']).optional(),
      /** ONNX Runtime CPU memory arena. Default true (ONNX Runtime's own default). */
      memoryArena: z.boolean().optional(),
      /** ONNX Runtime memory-pattern planning. Default true (ONNX Runtime's own default). */
      memoryPattern: z.boolean().optional(),
      maxPhonemeIds: z.number().int().positive().max(20000).optional(),
      /** PCM samples per response frame. */
      frameSamples: z
        .number()
        .int()
        .min(256)
        .max(1 << 20)
        .optional(),
      /**
       * An application-private directory. Giving it enables `synthesizeToFile`, which writes each
       * utterance there as `<requestId>.wav`. The application owns playback and cleanup.
       */
      wavDirectory: z
        .string()
        .startsWith('/')
        .refine((dir) => !dir.split('/').includes('..'), {
          message: 'must not contain ".." segments'
        })
        .optional(),
      ...backend.configShape(z)
    })
    .strict()
    .refine((config) => !(config.configSrc !== undefined && config.voiceConfig !== undefined), {
      message: 'Give either configSrc or voiceConfig, not both'
    })

  // Wire-compatible with the SDK's own textToSpeech request and response. The SDK validates the
  // typed request before dispatch; these schemas also cover calls made through invokePluginStream.
  const ttsRequestSchema = z
    .object({
      type: z.literal('textToSpeech').optional(),
      modelId: z.string(),
      inputType: z.string().default('text'),
      requestId: z.string().max(256).optional(),
      text: z.string().min(1).max(65536),
      stream: z.boolean().default(true)
    })
    .catchall(z.unknown())

  const ttsResponseSchema = z.object({
    type: z.literal('textToSpeech'),
    buffer: z.array(z.number()),
    sampleRate: z.number().int().positive().optional(),
    done: z.boolean().default(false),
    stats: z
      .object({
        audioDuration: z.number().optional(),
        totalSamples: z.number().optional(),
        // Additions a newer SDK keeps and an older one ignores.
        sampleRate: z.number().optional(),
        inferenceMs: z.number().optional(),
        phonemeIds: z.number().optional()
      })
      .optional()
  })

  const requestIdSchema = z
    .string()
    .regex(REQUEST_ID_PATTERN, 'request ids are 1 to 128 letters, digits, "-" or "_"')

  async function sha256File(path) {
    const hash = crypto.createHash('sha256')
    const file = await fs.promises.open(path, 'r')
    try {
      const chunk = Buffer.alloc(HASH_CHUNK_BYTES)
      // Explicit offsets: Bare's fs treats -1, not null, as "current position".
      let position = 0
      for (;;) {
        const { bytesRead: read } = await file.read(chunk, 0, chunk.length, position)
        if (read <= 0) break
        hash.update(read === chunk.length ? chunk : chunk.subarray(0, read))
        position += read
      }
    } finally {
      await file.close()
    }
    return hash.digest('hex')
  }

  const models = new Map()
  let requestCounter = 0

  class PiperVoiceModel {
    constructor({ modelId, modelPath, configPath, options }) {
      this.modelId = modelId
      this.modelPath = modelPath
      this.configPath = configPath
      this.options = options
      this.session = null
      this.loading = null
      this.unloading = null
      this.voice = null
      this.scales = null
      this.hasSpeakerInput = false
      this.loadInfo = null
      /** The request the backend is running, with a promise for its whole lifetime: { id, done }. */
      this.active = null
      /** Standard requests accepted and not yet finished (running or queued). */
      this.waiting = 0
      this.cancelledIds = new Set()
      this.deliveries = new Map()
      this.closing = false
      this.line = Promise.resolve()
    }

    load() {
      if (this.unloading) {
        return Promise.reject(pluginError('PIPER_NOT_LOADED', 'Voice is unloading'))
      }
      if (this.loading) return this.loading
      if (this.session !== null) return Promise.resolve()
      this.loading = this.open().finally(() => {
        this.loading = null
      })
      return this.loading
    }

    async open() {
      const { options } = this
      const started = Date.now()

      let verifyMs = 0
      if (options.expectedSha256) {
        const t = Date.now()
        const actual = await sha256File(this.modelPath)
        verifyMs = Date.now() - t
        if (actual !== options.expectedSha256) {
          throw pluginError(
            'PIPER_MODEL_INTEGRITY',
            `Voice model SHA-256 mismatch: expected ${options.expectedSha256}, found ${actual}`
          )
        }
      }

      let rawVoiceConfig = options.voiceConfig
      if (rawVoiceConfig === undefined) {
        const configBytes = await fs.promises.readFile(this.configPath)
        if (options.expectedConfigSha256) {
          const actual = crypto.createHash('sha256').update(configBytes).digest('hex')
          if (actual !== options.expectedConfigSha256) {
            throw pluginError(
              'PIPER_CONFIG_INTEGRITY',
              `Voice config SHA-256 mismatch: expected ${options.expectedConfigSha256}, found ${actual}`
            )
          }
        }
        rawVoiceConfig = JSON.parse(configBytes.toString('utf8'))
      } else if (options.expectedConfigSha256) {
        throw pluginError(
          'PIPER_CONFIG_INTEGRITY',
          'expectedConfigSha256 applies to configSrc, not to an inline voiceConfig'
        )
      }
      const voice = parseVoiceConfig(rawVoiceConfig)
      if (voice.numSpeakers !== 1) {
        throw pluginError('PIPER_MODEL_CONTRACT', 'Only single-speaker Piper graphs are supported')
      }

      const hardLimit = backend.maxPhonemeIds ?? Infinity
      const maxIds = options.maxPhonemeIds ?? Math.min(DEFAULT_MAX_PHONEME_IDS, hardLimit)
      if (maxIds > hardLimit) {
        throw pluginError(
          'PIPER_INVALID_CONFIG',
          `maxPhonemeIds ${maxIds} is above the ${backend.name} backend's limit of ${hardLimit}`
        )
      }
      if (options.wavDirectory !== undefined) {
        await fs.promises.mkdir(options.wavDirectory, { recursive: true })
      }

      const sessionStarted = Date.now()
      const session = await backend.open(this.modelPath, options)
      try {
        if (this.closing) {
          throw pluginError('PIPER_NOT_LOADED', 'Voice was unloaded during initialization')
        }
        const described = backend.inputs(session)
        if (described) {
          const inputs = new Map(described.map((input) => [input.name, input]))
          const expect = (name, type) => {
            const input = inputs.get(name)
            if (!input || input.type !== type) {
              throw pluginError(
                'PIPER_MODEL_CONTRACT',
                `Not a Piper VITS graph: input "${name}" (${type}) is missing`
              )
            }
          }
          expect('input', 'int64')
          expect('input_lengths', 'int64')
          expect('scales', 'float32')
          this.hasSpeakerInput = inputs.has('sid')
        }
        if (this.hasSpeakerInput && (options.speakerId ?? 0) >= voice.numSpeakers) {
          throw pluginError(
            'PIPER_MODEL_CONTRACT',
            `speakerId ${options.speakerId} is outside this voice's ${voice.numSpeakers} speakers`
          )
        }
        if (!this.hasSpeakerInput && options.speakerId) {
          throw pluginError(
            'PIPER_MODEL_CONTRACT',
            'speakerId was given for a voice or backend without speaker selection'
          )
        }
      } catch (error) {
        await backend.close(session)
        throw error
      }

      this.session = session
      this.voice = voice
      this.scales = scalesFor(voice, options)
      this.maxIds = maxIds
      this.frameSamples = options.frameSamples ?? DEFAULT_FRAME_SAMPLES
      this.loadInfo = {
        verifyMs,
        sessionMs: Date.now() - sessionStarted,
        totalMs: Date.now() - started
      }
      models.set(this.modelId, this)
    }

    /**
     * Run `body` as the active request. `done` covers its whole lifetime, including anything it
     * writes after inference, so unload can wait for it.
     */
    runAsActive(requestId, body) {
      const job = { id: requestId }
      this.active = job
      job.done = (async () => {
        try {
          return await body()
        } finally {
          if (this.active === job) this.active = null
        }
      })()
      return job.done
    }

    /**
     * One backend run. Resolves to the float waveform, or to null when the request is cancelled:
     * before it starts (no backend work), while it runs, or after it returns (a cancel can lose
     * the race with the backend; its audio is still discarded).
     */
    isCancelled(requestId) {
      return (
        this.cancelledIds.has(requestId) || (this.active?.id === requestId && this.active.cancelled)
      )
    }

    async infer(ids, requestId) {
      if (this.session === null || this.closing) {
        throw pluginError('PIPER_NOT_LOADED', 'Voice model is not loaded')
      }
      if (this.isCancelled(requestId) || this.deliveries.get(requestId)?.cancelled) return null
      const session = this.session
      const waveform = await backend.run(session, ids, this.scales, {
        requestId,
        speakerId: this.hasSpeakerInput ? (this.options.speakerId ?? 0) : undefined
      })
      if (this.isCancelled(requestId) || this.session !== session) return null
      return waveform ?? new Float32Array(0)
    }

    /** One utterance in, 16-bit PCM out. Requests for one voice run one after another. */
    synthesize(ids, requestId) {
      if (this.waiting >= 16) throw pluginError('PIPER_BUSY', 'Too many queued speech requests')
      this.waiting += 1
      const work = this.line
        .then(() =>
          this.runAsActive(requestId, async () => {
            const started = Date.now()
            const waveform = await this.infer(ids, requestId)
            if (waveform === null) {
              throw pluginError('PIPER_CANCELLED', 'Speech request was cancelled')
            }
            if (waveform.length === 0) {
              throw pluginError('PIPER_INVALID_OUTPUT', 'Voice model produced no audio')
            }
            return { pcm: floatToInt16(waveform), inferenceMs: Date.now() - started }
          })
        )
        .finally(() => {
          this.waiting -= 1
        })
      this.line = work.catch(() => {})
      return work
    }

    /**
     * One utterance in, one WAV file out, written here in the worker. It never queues: a second
     * request while the voice is busy is refused, so the application decides what waits.
     * The result says `cancelled: true` (and leaves no file) when the request was cancelled at
     * any point, or when the backend returned no audio.
     */
    async synthesizeToFile({ requestId, ids, pauseMs = 0 }) {
      if (this.session === null || this.closing) {
        throw pluginError('PIPER_NOT_LOADED', 'Voice model is not loaded')
      }
      const directory = this.options.wavDirectory
      if (directory === undefined) {
        throw pluginError(
          'PIPER_FILE_OUTPUT_DISABLED',
          'Load the voice with wavDirectory to use synthesizeToFile'
        )
      }
      if (this.active !== null || this.waiting > 0) {
        throw pluginError('PIPER_BUSY', 'Speech model is busy')
      }
      assertPhonemeIds(ids, this.voice.numSymbols)
      if (ids.length > this.maxIds) {
        throw pluginError(
          'PIPER_INVALID_INPUT',
          `Request has ${ids.length} phoneme ids; the limit is ${this.maxIds}. Split the text into shorter phrases.`
        )
      }
      const cancelled = { cancelled: true, requestId }
      if (this.isCancelled(requestId)) return cancelled
      const started = Date.now()
      const work = this.runAsActive(requestId, async () => {
        const session = this.session
        const sampleRate = this.voice.sampleRate
        const wavPath = `${directory}/${requestId}.wav`
        let samples, rms
        const partial = `${wavPath}.${crypto.randomBytes(12).toString('hex')}.part`
        try {
          const waveform = await this.infer(ids, requestId)
          if (!waveform?.length) return cancelled
          samples = waveform.length
          rms = sampledRms(waveform)
          await fs.promises.writeFile(
            partial,
            pcm16Wav(floatToInt16(waveform), sampleRate, pauseMs),
            { flag: 'wx' }
          )
          if (this.isCancelled(requestId) || this.session !== session) return cancelled
          // A second caller using this name cannot overwrite a completed file.
          await fs.promises.link(partial, wavPath)
        } finally {
          await fs.promises.unlink(partial).catch(() => {})
        }
        // A cancel or an unload may have arrived while the file was being written.
        if (this.isCancelled(requestId) || this.session !== session) {
          await fs.promises.unlink(wavPath).catch(() => {})
          return cancelled
        }
        return {
          cancelled: false,
          requestId,
          wavPath,
          // The trailing silence is in the file but not in these numbers.
          samples,
          sampleRate,
          seconds: samples / sampleRate,
          rms,
          elapsedMs: Date.now() - started
        }
      })
      // A standard request that arrives meanwhile waits its turn behind this one.
      this.line = work.then(
        () => {},
        () => {}
      )
      return work
    }

    /**
     * Cancel exactly one request. The id is remembered, so a cancel that arrives before its
     * request prevents the backend run, and a late cancel for a finished request cannot touch
     * the one running now. The backend is interrupted only when it is running this id.
     */
    cancelRequest(requestId) {
      this.cancelledIds.add(requestId)
      if (this.cancelledIds.size > MAX_REMEMBERED_CANCELS) {
        this.cancelledIds.delete(this.cancelledIds.values().next().value)
      }
      const delivery = this.deliveries.get(requestId)
      if (delivery) delivery.cancelled = true
      const running = this.session !== null && this.active !== null && this.active.id === requestId
      if (running) this.active.cancelled = true
      const interrupted =
        running && typeof backend.cancel === 'function' && backend.cancel(this.session, requestId)
      return { cancelled: true, requestId, nativeRunInterrupted: Boolean(interrupted) }
    }

    /** Cancel whatever is running now (the standard speech call has no caller-supplied id). */
    cancel() {
      if (this.session === null || this.active === null) return false
      return this.cancelRequest(this.active.id).nativeRunInterrupted
    }

    /**
     * Cancel the running request, wait until the backend has really finished with the session,
     * then free it. Requests still queued are refused instead of being run on the way out.
     */
    unload() {
      if (this.unloading) return this.unloading
      if (models.get(this.modelId) === this) models.delete(this.modelId)
      this.closing = true
      this.unloading = this.close().finally(() => {
        this.unloading = null
        this.closing = false
      })
      return this.unloading
    }

    async close() {
      if (this.loading) await this.loading.catch(() => {})
      if (this.session === null) return
      for (const delivery of this.deliveries.values()) delivery.cancelled = true
      const session = this.session
      try {
        const active = this.active
        if (active !== null) {
          this.cancelRequest(active.id)
          await active.done.catch(() => {})
        }
        await this.line
      } finally {
        this.session = null
        this.cancelledIds.clear()
      }
      await backend.close(session)
    }
  }

  const find = (modelId) => {
    const model = models.get(modelId)
    if (!model) throw pluginError('PIPER_NOT_LOADED', `No Piper voice is loaded as ${modelId}`)
    return model
  }

  return definePlugin({
    modelType: PIPER_MODEL_TYPE,
    displayName: `TTS (Piper VITS, ${backend.name})`,
    addonPackage: backend.addonPackage,
    loadConfigSchema,

    // SDK 0.25 capability contract. Older SDKs ignore the field.
    provides: [{ id: 'text-to-speech', version: 1 }],

    async resolveConfig(config, ctx) {
      const { configSrc, ...runtime } = config
      if (configSrc === undefined) return { config: runtime }
      return { config: runtime, artifacts: { configPath: await ctx.resolveModelPath(configSrc) } }
    },

    createModel(params) {
      const model = new PiperVoiceModel({
        modelId: params.modelId,
        modelPath: params.modelPath,
        configPath: params.artifacts?.configPath ?? `${params.modelPath}.json`,
        options: params.modelConfig ?? {}
      })
      return { model }
    },

    handlers: {
      textToSpeech: defineHandler({
        requestSchema: ttsRequestSchema,
        responseSchema: ttsResponseSchema,
        streaming: true,
        // The SDK dispatches standard speech directly in some versions. Explicit handlers
        // below also work when the SDK does not pass an invocation context.
        cancel: { scope: 'none' },
        handler: async function* (request, _input, context) {
          const model = find(request.modelId)
          const requestId = `#${context?.requestId ?? request.requestId ?? `tts-${++requestCounter}`}`
          if (model.deliveries.has(requestId)) {
            throw pluginError('PIPER_BUSY', 'Duplicate speech request id')
          }
          const delivery = { cancelled: false }
          const abort = () => model.cancelRequest(requestId)
          const signal = context?.signal
          model.deliveries.set(requestId, delivery)
          try {
            signal?.addEventListener('abort', abort, { once: true })
            if (signal?.aborted) abort()
            const ids = requestToIds(
              { inputType: request.inputType ?? 'text', text: request.text },
              model.voice,
              model.maxIds
            )
            const { pcm, inferenceMs } = await model.synthesize(ids, requestId)
            const frame = request.stream === false ? pcm.length : model.frameSamples
            for (let offset = 0; offset < pcm.length; offset += frame) {
              if (delivery.cancelled) {
                throw pluginError('PIPER_CANCELLED', 'Speech request was cancelled')
              }
              yield {
                type: 'textToSpeech',
                buffer: Array.from(pcm.subarray(offset, offset + frame)),
                sampleRate: model.voice.sampleRate,
                done: false
              }
            }
            yield {
              type: 'textToSpeech',
              buffer: [],
              done: true,
              stats: {
                audioDuration: Math.round((pcm.length * 1000) / model.voice.sampleRate),
                totalSamples: pcm.length,
                sampleRate: model.voice.sampleRate,
                inferenceMs,
                phonemeIds: ids.length
              }
            }
          } finally {
            signal?.removeEventListener('abort', abort)
            model.deliveries.delete(requestId)
          }
        }
      }),

      // Not part of the speech contract: stop the utterance being synthesized for this voice.
      // Its audio is discarded even when the backend cannot be interrupted.
      cancelSpeech: defineHandler({
        requestSchema: z.object({ modelId: z.string() }).catchall(z.unknown()),
        responseSchema: z.object({ interrupted: z.boolean() }),
        streaming: false,
        handler: async (request) => ({ interrupted: find(request.modelId).cancel() })
      }),

      // Optional file output, for applications that play WAV files and must not move PCM through
      // the SDK's JSON responses. Enabled per voice by the `wavDirectory` load option. Same
      // inference and the same 16-bit conversion as textToSpeech; the request id is the caller's.
      synthesizeToFile: defineHandler({
        requestSchema: z.object({
          modelId: z.string().min(1),
          requestId: requestIdSchema,
          /** Final model token ids. Checked against the voice's symbol count and request limit. */
          ids: z.array(z.number().int().nonnegative()).min(1).max(20000),
          /** Silence appended to the file, in milliseconds. */
          pauseMs: z.number().min(0).max(5000).default(0)
        }),
        responseSchema: z.object({
          cancelled: z.boolean(),
          requestId: requestIdSchema,
          wavPath: z.string().optional(),
          samples: z.number().optional(),
          sampleRate: z.number().optional(),
          seconds: z.number().optional(),
          rms: z.number().optional(),
          elapsedMs: z.number().optional()
        }),
        streaming: false,
        handler: (request) => find(request.modelId).synthesizeToFile(request)
      }),

      // Cancel exactly one caller-identified request (see PiperVoiceModel.cancelRequest).
      cancelRequest: defineHandler({
        requestSchema: z.object({ modelId: z.string().min(1), requestId: requestIdSchema }),
        responseSchema: z.object({
          cancelled: z.literal(true),
          requestId: requestIdSchema,
          nativeRunInterrupted: z.boolean()
        }),
        streaming: false,
        handler: async (request) => find(request.modelId).cancelRequest(request.requestId)
      }),

      // Not part of the speech contract: lets an application read what was actually loaded.
      voiceInfo: defineHandler({
        requestSchema: z.object({ modelId: z.string() }).catchall(z.unknown()),
        responseSchema: z.object({
          backend: z.string(),
          sampleRate: z.number(),
          scales: z.array(z.number()),
          numSymbols: z.number(),
          numSpeakers: z.number(),
          phonemeType: z.string(),
          maxPhonemeIds: z.number(),
          providers: z.array(z.string()),
          canInterrupt: z.boolean(),
          fileOutput: z.boolean(),
          load: z.object({ verifyMs: z.number(), sessionMs: z.number(), totalMs: z.number() })
        }),
        streaming: false,
        handler: async (request) => {
          const model = find(request.modelId)
          return {
            backend: backend.name,
            sampleRate: model.voice.sampleRate,
            scales: Array.from(model.scales),
            numSymbols: model.voice.numSymbols,
            numSpeakers: model.voice.numSpeakers,
            phonemeType: model.voice.phonemeType,
            maxPhonemeIds: model.maxIds,
            providers: backend.describe().providers ?? [],
            canInterrupt: typeof backend.cancel === 'function',
            fileOutput: model.options.wavDirectory !== undefined,
            load: model.loadInfo
          }
        }
      })
    }
  })
}
