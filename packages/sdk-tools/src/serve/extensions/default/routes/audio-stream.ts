import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { z } from 'zod'
import { HttpError } from '@/serve/lib/http-error'
import { errorResponses, type ErrorCodes } from '@/serve/lib/error-responses'
import { buildStreamingWavHeader, resolveSampleRate } from '@/serve/lib/pcm'
import {
  BATCH_ONLY_TTS_ENGINES,
  STREAMING_TRANSCRIPTION_TYPES,
  openSpeechPipe,
  openTranscriptionPipe,
  type AudioPipe
} from '@/serve/lib/audio-stream-sessions'
import {
  WS_CLOSE,
  closeWithError,
  isOpen,
  messageBytes,
  parseControlFrame,
  sendBinary,
  sendEvent,
  type WsSocket
} from '@/serve/lib/websocket'
import { resolveAndCheckModel } from '@/serve/core/plugins/require-model'
import { speechInstructFor, withInstructErrors } from '@/serve/extensions/openai/audio'
import { defaultState } from '@/serve/extensions/default/state'
import {
  speechClientEvent,
  speechStreamQuery,
  transcriptionClientEvent,
  transcriptionStreamQuery,
  type SpeechStreamQuery,
  type TranscriptionStreamQuery
} from '@/serve/extensions/default/schemas/audio-stream'

const TAG = 'Audio streams'
const TRANSCRIPTIONS = '/qvac/v1/audio/transcriptions/stream'
const SPEECH = '/qvac/v1/audio/speech/stream'

// The worker buffers input a queued or slow model has not read yet, so each
// socket gets the same budget as an HTTP upload, plus an idle cutoff.
const MAX_INPUT_BYTES = 100 * 1024 * 1024
const IDLE_TIMEOUT_MS = 60_000
// Synthesis waits while this much audio is unsent, and fails if it stays that way.
const OUTPUT_HIGH_WATER_BYTES = 1024 * 1024
const OUTPUT_STALL_TIMEOUT_MS = 60_000

const ERROR_EVENT = `
A socket takes at most 100 MiB of input frames in total, and closes when the client
sends nothing for 60 s before ending its input. Speech pauses while more than 1 MiB
of audio is unread, and the socket closes when it stays unread for 60 s.

A failure sends \`{ "type": "error", "error": { "message", "type", "code" } }\` and
closes the socket: \`1008\` for a client error (\`invalid_event\`, \`input_timeout\`,
\`output_timeout\`, \`unsupported_instructions\`),
\`1009\` past the input limit (\`input_too_large\`), \`1013\` when the runtime is
suspended or the model's queue is full, \`1011\` for a server error. A single
message over 4 MiB closes the socket with \`1009\` and no error event.
`.trim()

const descriptions = {
  transcriptions: `
Stream speech-to-text over a WebSocket, backed by the SDK's \`transcribeStream()\`.
Open it with a WebSocket client: a plain \`GET\` answers \`426 upgrade_required\`.
\`model\` names a \`serve.models\` alias of a whisper or parakeet model. The upgrade
takes the same bearer key and Host checks as every other route, and refuses a
browser \`Origin\` outside \`--cors-origin\`. Errors before the upgrade answer with
the HTTP status below.

The client sends audio as binary frames: raw PCM in the alias's \`audioFormat\`
(\`s16le\` unless configured), 16 kHz mono. The model's VAD cuts it into segments.
Send \`{ "type": "input_audio.done" }\` when the audio ends.

The server sends \`{ "type": "transcript.text.delta", "delta" }\` per segment, then
\`{ "type": "transcript.text.done", "text" }\`, and closes with \`1000\`. A whisper
delta keeps the engine's spacing; a parakeet delta is trimmed, with a leading space
when it starts a new word. The deltas concatenated equal \`text\`.

${ERROR_EVENT}

Closing the socket early drops the rest of the transcript.
`.trim(),
  speech: `
Stream text-to-speech over a WebSocket, backed by the SDK's \`textToSpeechStream()\`.
Open it with a WebSocket client: a plain \`GET\` answers \`426 upgrade_required\`.
\`model\` names a \`serve.models\` alias of a TTS model; MOSS-SoundEffect and
MOSS-Speech are batch-only. The upgrade takes the same bearer key and Host checks
as every other route, and refuses a browser \`Origin\` outside \`--cors-origin\`.
Errors before the upgrade answer with the HTTP status below.

\`instructions\` reaches a CosyVoice3 or Qwen3-TTS alias as the engine's per-request
\`instruct\` control, as on \`POST /v1/audio/speech\`. It is logged and ignored on
other engines, and when the alias configures its own \`instruct\`, \`emotion\` or
non-moderate \`pace\` (CosyVoice3), or \`instruct\` or \`referenceAudioSrc\`
(Qwen3-TTS). A Qwen3-TTS checkpoint that takes no instruction (Base, 0.6B
CustomVoice) fails before any audio with \`unsupported_instructions\`.

The client sends text as \`{ "type": "input_text.delta", "delta" }\` frames, as many
as it likes, then \`{ "type": "input_text.done" }\`.

An open socket holds its model until the input ends, so other requests on the
same alias wait behind it; a quiet socket holds it until \`input_timeout\` (60 s).

Before the first audio the server sends
\`{ "type": "speech.audio.format", "sample_rate", "channels": 1, "bits_per_sample": 16 }\`.
Audio follows as binary frames of s16le mono PCM; with \`response_format=wav\` the
first frame starts with a streaming WAV header. Then
\`{ "type": "speech.audio.done", "usage" }\` (token counts are always 0) and a
\`1000\` close. A run that produced no audio fails with \`speech_empty\`.

${ERROR_EVENT}

Closing the socket early cancels the synthesis.
`.trim()
}

const UPGRADE_ERRORS: Record<number, ErrorCodes> = {
  400: {
    missing_model: '`model` is missing',
    invalid_request: 'The query carries an unknown parameter',
    invalid_model_type: 'The alias is not a model of this endpoint',
    streaming_unsupported: "The alias's engine has no streaming session"
  },
  401: { invalid_api_key: 'The bearer key is missing or wrong' },
  403: {
    host_not_allowed: 'The Host header is outside the allowlist',
    origin_not_allowed: 'A browser upgrade from an origin outside the CORS allowlist'
  },
  404: { model_not_found: 'Unknown alias' },
  426: { upgrade_required: 'A plain HTTP request, not a WebSocket upgrade' },
  503: {
    runtime_suspended: 'The runtime is not active',
    model_not_loaded: 'The model is not loaded and lazy loading is disabled',
    model_load_failed: 'The model failed to load',
    model_load_timeout: 'The model did not load in time'
  }
}

function speechErrors(): Record<number, ErrorCodes> {
  return {
    ...UPGRADE_ERRORS,
    400: {
      ...UPGRADE_ERRORS[400],
      invalid_response_format: '`response_format` is not `pcm` or `wav`'
    }
  }
}

// lunte-disable-next-line require-await
async function requireUpgrade(req: FastifyRequest): Promise<void> {
  if (!req.ws) {
    throw new HttpError(426, 'upgrade_required', 'Open this endpoint as a WebSocket.')
  }
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  app.route({
    method: 'GET',
    url: TRANSCRIPTIONS,
    schema: {
      querystring: transcriptionStreamQuery,
      response: errorResponses(UPGRADE_ERRORS),
      tags: [TAG],
      summary: 'Stream a transcription (WebSocket)',
      description: descriptions.transcriptions
    },
    onRequest: requireUpgrade,
    async preHandler(req, reply) {
      const query = req.query as TranscriptionStreamQuery
      const model = await resolveAndCheckModel(req, reply, query.model.trim(), 'transcription')
      if (!STREAMING_TRANSCRIPTION_TYPES.has(model.entry.sdkType)) {
        throw new HttpError(
          400,
          'streaming_unsupported',
          `Model "${query.model}" (${model.entry.sdkType}) cannot stream; use POST /v1/audio/transcriptions.`
        )
      }
      req.qvacModel = model
    },
    handler: unreachable,
    wsHandler: (socket, req) => transcriptionSession(socket as WsSocket, req)
  })

  app.route({
    method: 'GET',
    url: SPEECH,
    schema: {
      querystring: speechStreamQuery,
      response: errorResponses(speechErrors()),
      tags: [TAG],
      summary: 'Stream speech synthesis (WebSocket)',
      description: descriptions.speech
    },
    onRequest: requireUpgrade,
    async preHandler(req, reply) {
      const query = req.query as SpeechStreamQuery
      const model = await resolveAndCheckModel(req, reply, query.model.trim(), 'speech')
      const engine = model.entry.config['ttsEngine']
      if (typeof engine === 'string' && BATCH_ONLY_TTS_ENGINES.has(engine)) {
        throw new HttpError(
          400,
          'streaming_unsupported',
          `Model "${query.model}" (ttsEngine "${engine}") is batch-only; use POST /v1/audio/speech.`
        )
      }
      req.qvacModel = model
    },
    handler: unreachable,
    wsHandler: (socket, req) => speechSession(socket as WsSocket, req)
  })
}

// `requireUpgrade` answers every plain request before it gets here.
// lunte-disable-next-line require-await
async function unreachable(_req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  return reply.code(426).send()
}

type Frame = [data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean]

interface SessionHooks<Input> {
  label: string
  open(): Promise<AudioPipe<Input>>
  /** Applies one client frame: false when it is not allowed, 'end' when it ends the input. */
  onFrame(pipe: AudioPipe<Input>, frame: Frame): boolean | 'end'
}

function frameBytes(data: Buffer | ArrayBuffer | Buffer[]): number {
  if (Array.isArray(data)) return data.reduce((sum, chunk) => sum + chunk.length, 0)
  return data.byteLength
}

// Listeners go on before any await: `ws` emits messages as soon as the upgrade
// completes, and a frame with no listener is lost.
async function runSession<Input>(
  socket: WsSocket,
  req: FastifyRequest,
  hooks: SessionHooks<Input>
): Promise<void> {
  const logger = req.server.qvac.logger
  const { alias } = req.qvacModel!
  const limits = defaultState(req.server.qvac).audioStreamLimitsOverride
  const maxInputBytes = limits?.maxInputBytes ?? MAX_INPUT_BYTES
  const idleTimeoutMs = limits?.idleTimeoutMs ?? IDLE_TIMEOUT_MS
  const started = performance.now()
  let pipe: AudioPipe<Input> | undefined
  // Once the run has completed there is nothing to abort; a speech cancel
  // would only reach a worker with no request. A failed run is still aborted,
  // since the engine may be running past the error.
  let completed = false
  let failed = false
  let inputEnded = false
  let inputBytes = 0
  const pending: Frame[] = []
  let idle: NodeJS.Timeout | undefined

  function armIdle(): void {
    clearTimeout(idle)
    if (failed || inputEnded) return
    idle = setTimeout(() => {
      fail(new HttpError(408, 'input_timeout', `No input for ${idleTimeoutMs / 1000}s.`))
    }, idleTimeoutMs)
    idle.unref()
  }

  function fail(err: unknown): void {
    if (failed) return
    failed = true
    clearTimeout(idle)
    if (!completed) pipe?.abort()
    closeWithError(socket, err, logger, hooks.label)
  }

  function apply(frame: Frame): void {
    if (failed || pipe === undefined) return
    const result = hooks.onFrame(pipe, frame)
    if (result === false) {
      fail(new HttpError(400, 'invalid_event', 'The frame is not an event this endpoint takes.'))
    } else if (result === 'end') {
      inputEnded = true
      clearTimeout(idle)
    }
  }

  socket.on('message', (data, isBinary) => {
    if (failed) return
    inputBytes += frameBytes(data)
    if (inputBytes > maxInputBytes) {
      fail(
        new HttpError(
          413,
          'input_too_large',
          `The socket's input passed ${maxInputBytes} bytes; end it and open another.`
        )
      )
      return
    }
    armIdle()
    if (pipe === undefined) pending.push([data, isBinary])
    else apply([data, isBinary])
  })
  socket.on('close', () => {
    clearTimeout(idle)
    if (!completed) pipe?.abort()
  })
  armIdle()
  logger.info(`  ${hooks.label} open model=${alias}`)

  try {
    pipe = await hooks.open()
  } catch (err) {
    fail(err)
    return
  }
  if (!isOpen(socket)) {
    pipe.abort()
  } else {
    for (const frame of pending.splice(0)) apply(frame)
  }

  try {
    await pipe.done
    completed = true
  } catch (err) {
    fail(err)
    return
  } finally {
    clearTimeout(idle)
  }
  if (!failed && isOpen(socket)) socket.close(WS_CLOSE.normal)
  const seconds = ((performance.now() - started) / 1000).toFixed(2)
  logger.info(`  ${hooks.label} closed model=${alias} (${seconds}s)`)
}

function transcriptionSession(socket: WsSocket, req: FastifyRequest): Promise<void> {
  const query = req.query as TranscriptionStreamQuery
  const state = defaultState(req.server.qvac)
  return runSession<Uint8Array>(socket, req, {
    label: 'transcription_stream',
    open: () =>
      openTranscriptionPipe({
        modelId: req.qvacModel!.sdkModelId,
        ...(query.prompt !== undefined ? { prompt: query.prompt } : {}),
        ...(state.transcribeStreamOverride !== undefined
          ? { streamFn: state.transcribeStreamOverride }
          : {}),
        sink: {
          delta: (delta) => sendEvent(socket, { type: 'transcript.text.delta', delta }),
          done: (text) => sendEvent(socket, { type: 'transcript.text.done', text })
        }
      }),
    onFrame(pipe, [data, isBinary]) {
      if (isBinary) {
        pipe.write(messageBytes(data))
        return true
      }
      if (parseControlFrame(transcriptionClientEvent, data) === null) return false
      pipe.end()
      return 'end'
    }
  })
}

function speechSession(socket: WsSocket, req: FastifyRequest): Promise<void> {
  const query = req.query as SpeechStreamQuery
  const state = defaultState(req.server.qvac)
  const { entry, sdkModelId } = req.qvacModel!
  const wav = query.response_format === 'wav'
  const limits = state.audioStreamLimitsOverride
  const output = {
    highWaterBytes: limits?.outputHighWaterBytes ?? OUTPUT_HIGH_WATER_BYTES,
    stallTimeoutMs: limits?.outputStallTimeoutMs ?? OUTPUT_STALL_TIMEOUT_MS
  }
  let header: Buffer | undefined
  const instruct = speechInstructFor(entry.config, query.instructions)
  if (query.instructions !== undefined && instruct === undefined) {
    req.server.qvac.logger.warn('Ignoring unsupported param: instructions')
  }

  return runSession<string>(socket, req, {
    label: 'speech_stream',
    async open() {
      const pipe = await openSpeechPipe({
        modelId: sdkModelId,
        fallbackSampleRate: resolveSampleRate(entry.config),
        ...(instruct !== undefined ? { instruct } : {}),
        ...(state.textToSpeechStreamOverride !== undefined
          ? { streamFn: state.textToSpeechStreamOverride }
          : {}),
        ...(state.cancelOverride !== undefined ? { cancelFn: state.cancelOverride } : {}),
        sink: {
          start(sampleRate) {
            sendEvent(socket, {
              type: 'speech.audio.format',
              sample_rate: sampleRate,
              channels: 1,
              bits_per_sample: 16
            })
            if (wav) header = buildStreamingWavHeader(sampleRate)
          },
          audio(pcm) {
            const frame = header !== undefined ? Buffer.concat([header, pcm]) : pcm
            header = undefined
            return sendBinary(socket, frame, output)
          },
          done() {
            // Local synthesis has no billable tokens; the SSE event carries the same zeros.
            sendEvent(socket, {
              type: 'speech.audio.done',
              usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }
            })
          }
        }
      })
      return { ...pipe, done: withInstructErrors(instruct, () => pipe.done) }
    },
    onFrame(pipe, [data, isBinary]) {
      if (isBinary) return false
      const event = parseControlFrame(speechClientEvent, data) as z.infer<
        typeof speechClientEvent
      > | null
      if (event === null) return false
      if (event.type === 'input_text.delta') {
        pipe.write(event.delta)
        return true
      }
      pipe.end()
      return 'end'
    }
  })
}

export default plugin
