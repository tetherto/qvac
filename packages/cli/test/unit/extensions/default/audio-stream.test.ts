import { after, afterEach, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { RequestRejectedByPolicyError, TextToSpeechStreamFailedError } from '@qvac/sdk'
import type { cancel, textToSpeechStream, transcribeStream } from '@qvac/sdk'
import { buildServer } from '@/serve/index'
import { defaultState } from '@/serve/extensions/default/state'
import {
  AUDIO_STREAM_FIELD_CODES,
  speechClientEvent,
  speechStreamQuery,
  transcriptionClientEvent,
  transcriptionStreamQuery
} from '@/serve/extensions/default/schemas/audio-stream'
import { extensionErrorCodes } from '@/serve/core/extensions'
import openaiExtension from '@/serve/extensions/openai'
import defaultExtension from '@/serve/extensions/default'

const STT = '/qvac/v1/audio/transcriptions/stream'
const TTS = '/qvac/v1/audio/speech/stream'

const CONFIG = {
  serve: {
    models: {
      whisper: { type: 'whispercpp-transcription', src: '/models/whisper.bin', preload: false },
      moss: { type: 'moss-transcribe', src: '/models/moss.bin', preload: false },
      tts: {
        type: 'tts',
        src: '/models/tts.bin',
        preload: false,
        config: { ttsEngine: 'supertonic' }
      },
      sfx: {
        type: 'tts',
        src: '/models/sfx.bin',
        preload: false,
        config: { ttsEngine: 'moss-sfx' }
      }
    }
  }
}

describe('audio stream schemas', () => {
  it('takes a model and an optional prompt, nothing else', () => {
    assert.equal(transcriptionStreamQuery.safeParse({ model: 'w', prompt: 'p' }).success, true)
    assert.equal(transcriptionStreamQuery.safeParse({}).success, false)
    assert.equal(transcriptionStreamQuery.safeParse({ model: 'w', language: 'en' }).success, false)
  })

  it('takes pcm or wav for speech', () => {
    assert.equal(speechStreamQuery.safeParse({ model: 't', response_format: 'wav' }).success, true)
    assert.equal(speechStreamQuery.safeParse({ model: 't', response_format: 'mp3' }).success, false)
  })

  it('parses the client control events', () => {
    assert.equal(transcriptionClientEvent.safeParse({ type: 'input_audio.done' }).success, true)
    assert.equal(transcriptionClientEvent.safeParse({ type: 'input_text.done' }).success, false)
    assert.equal(
      speechClientEvent.safeParse({ type: 'input_text.delta', delta: 'hi' }).success,
      true
    )
    assert.equal(speechClientEvent.safeParse({ type: 'input_text.delta' }).success, false)
  })

  it('field codes agree with the other mounted extensions', () => {
    const codes = extensionErrorCodes([openaiExtension, defaultExtension])
    for (const [field, code] of Object.entries(AUDIO_STREAM_FIELD_CODES)) {
      assert.equal(codes[field], code)
    }
  })
})

// A duplex SDK session the test drives: it records input and replays `outputs`
// once the client ends its input.
function fakeSession(outputs: unknown[], record: { written: unknown[]; ended: boolean }) {
  let release: () => void = () => {}
  const ended = new Promise<void>((resolve) => (release = resolve))
  return {
    requestId: 'req-ws',
    write: (input: unknown) => record.written.push(input),
    end() {
      record.ended = true
      release()
    },
    destroy() {},
    async *[Symbol.asyncIterator]() {
      await ended
      yield* outputs
    }
  }
}

interface Upgrade {
  status: number
  code?: string
}

let dir: string
let app: FastifyInstance
let port: number

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'qvac-ws-'))
  await writeFile(join(dir, 'qvac.config.json'), JSON.stringify(CONFIG))
  app = await buildServer({
    projectRoot: dir,
    port: 0,
    host: '127.0.0.1',
    quiet: true,
    extensions: ['default'],
    loadModelOverride: (opts) => Promise.resolve(`sdk-${String(opts.modelSrc).length}`)
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  port = (app.server.address() as AddressInfo).port
})

after(async () => {
  await app.close()
  await rm(dir, { recursive: true, force: true })
})

// A real upgrade request, so a refusal's JSON body can be read.
function upgrade(path: string): Promise<Upgrade> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64')
      }
    })
    req.on('upgrade', (res, socket) => {
      socket.destroy()
      resolve({ status: res.statusCode ?? 0 })
    })
    req.on('response', (res) => {
      let body = ''
      res.on('data', (chunk: Buffer) => (body += chunk.toString()))
      res.on('end', () => {
        const parsed = JSON.parse(body) as { error: { code: string } }
        resolve({ status: res.statusCode ?? 0, code: parsed.error.code })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

interface Received {
  events: Array<Record<string, unknown>>
  binary: Buffer[]
  close: { code: number; reason: string }
}

async function converse(
  path: string,
  send: (ws: Awaited<ReturnType<FastifyInstance['injectWS']>>) => void
): Promise<Received> {
  const events: Array<Record<string, unknown>> = []
  const binary: Buffer[] = []
  let closed: (value: { code: number; reason: string }) => void = () => {}
  const close = new Promise<{ code: number; reason: string }>((resolve) => (closed = resolve))
  const ws = await app.injectWS(
    path,
    { headers: { host: '127.0.0.1' } },
    {
      onInit(socket) {
        socket.on('message', (data: Buffer, isBinary: boolean) => {
          if (isBinary) binary.push(data)
          else events.push(JSON.parse(data.toString()) as Record<string, unknown>)
        })
        socket.on('close', (code: number, reason: Buffer) =>
          closed({ code, reason: reason.toString() })
        )
      }
    }
  )
  send(ws)
  return { events, binary, close: await close }
}

describe('audio stream upgrade errors', () => {
  it('answers a plain GET with 426 before loading anything', async () => {
    const res = await app.inject({ method: 'GET', url: `${STT}?model=whisper` })
    assert.equal(res.statusCode, 426)
    assert.equal((res.json() as { error: { code: string } }).error.code, 'upgrade_required')
  })

  it('refuses bad queries and models with an HTTP error before upgrading', async () => {
    assert.deepEqual(await upgrade(STT), { status: 400, code: 'missing_model' })
    assert.deepEqual(await upgrade(`${STT}?model=whisper&language=en`), {
      status: 400,
      code: 'invalid_request'
    })
    assert.deepEqual(await upgrade(`${STT}?model=nope`), { status: 404, code: 'model_not_found' })
    assert.deepEqual(await upgrade(`${STT}?model=tts`), {
      status: 400,
      code: 'invalid_model_type'
    })
    assert.deepEqual(await upgrade(`${STT}?model=moss`), {
      status: 400,
      code: 'streaming_unsupported'
    })
    assert.deepEqual(await upgrade(`${TTS}?model=tts&response_format=mp3`), {
      status: 400,
      code: 'invalid_response_format'
    })
    assert.deepEqual(await upgrade(`${TTS}?model=sfx`), {
      status: 400,
      code: 'streaming_unsupported'
    })
    assert.deepEqual(await upgrade(`${TTS}?model=tts`), { status: 101 })
  })

  it('lists both sockets and their error codes in the OpenAPI document', async () => {
    const doc = (await app.inject({ method: 'GET', url: '/openapi.json' })).json() as {
      paths: Record<string, { get?: { responses: Record<string, { description: string }> } }>
    }
    for (const path of [STT, TTS]) {
      const responses = doc.paths[path]?.get?.responses
      assert.ok(responses, `missing ${path}`)
      assert.match(responses['426']!.description, /upgrade_required/)
      assert.match(responses['400']!.description, /streaming_unsupported/)
    }
  })
})

describe('transcription socket', () => {
  it('forwards binary audio and sends a delta per segment, then done', async () => {
    const record = { written: [] as unknown[], ended: false }
    const opened: unknown[] = []
    defaultState(app.qvac).transcribeStreamOverride = ((params: unknown) => {
      opened.push(params)
      return Promise.resolve(
        fakeSession(
          [
            { text: ' Hello', startMs: 0, endMs: 0, append: true, id: 0 },
            { text: ' wor', startMs: 0, endMs: 0, append: true, id: 1, startsWord: true },
            { text: 'ld.', startMs: 0, endMs: 0, append: true, id: 2, startsWord: false }
          ],
          record
        )
      )
    }) as unknown as typeof transcribeStream

    const got = await converse(`${STT}?model=whisper&prompt=greeting`, (ws) => {
      ws.send(Buffer.from([1, 2, 3, 4]))
      ws.send(Buffer.from([5, 6]))
      ws.send(JSON.stringify({ type: 'input_audio.done' }))
    })

    const params = opened[0] as { metadata: boolean; prompt: string }
    assert.equal(params.metadata, true)
    assert.equal(params.prompt, 'greeting')
    assert.deepEqual(
      record.written.map((chunk) => [...(chunk as Uint8Array)]),
      [
        [1, 2, 3, 4],
        [5, 6]
      ]
    )
    assert.deepEqual(got.events, [
      { type: 'transcript.text.delta', delta: 'Hello' },
      { type: 'transcript.text.delta', delta: ' wor' },
      { type: 'transcript.text.delta', delta: 'ld.' },
      { type: 'transcript.text.done', text: 'Hello world.' }
    ])
    assert.equal(got.close.code, 1000)
  })

  it('closes 1008 with invalid_event on an unknown text frame', async () => {
    const record = { written: [] as unknown[], ended: false }
    defaultState(app.qvac).transcribeStreamOverride = (() =>
      Promise.resolve(fakeSession([], record))) as unknown as typeof transcribeStream

    const got = await converse(`${STT}?model=whisper`, (ws) => {
      ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'x' }))
    })
    assert.equal((got.events[0]?.['error'] as { code: string }).code, 'invalid_event')
    assert.deepEqual(got.close, { code: 1008, reason: 'invalid_event' })
    assert.equal(record.ended, true)
  })

  it('closes 1011 with internal_error when the session cannot open', async () => {
    defaultState(app.qvac).transcribeStreamOverride = (() =>
      Promise.reject(new Error('worker gone'))) as unknown as typeof transcribeStream

    const got = await converse(`${STT}?model=whisper`, () => {})
    assert.equal((got.events[0]?.['error'] as { code: string }).code, 'internal_error')
    assert.equal(got.close.code, 1011)
  })
})

describe('speech socket', () => {
  function stubSpeech(frames: unknown[], record = { written: [] as unknown[], ended: false }) {
    defaultState(app.qvac).textToSpeechStreamOverride = (() =>
      Promise.resolve(fakeSession(frames, record))) as unknown as typeof textToSpeechStream
    return record
  }

  it('streams text in and announces the format before binary PCM', async () => {
    const record = stubSpeech([
      { buffer: [1, -1], sampleRate: 24000, done: false },
      { buffer: [2], done: true }
    ])
    const got = await converse(`${TTS}?model=tts`, (ws) => {
      ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hello ' }))
      ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'there.' }))
      ws.send(JSON.stringify({ type: 'input_text.done' }))
    })

    assert.deepEqual(record.written, ['Hello ', 'there.'])
    assert.deepEqual(got.events, [
      { type: 'speech.audio.format', sample_rate: 24000, channels: 1, bits_per_sample: 16 },
      {
        type: 'speech.audio.done',
        usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }
      }
    ])
    assert.deepEqual(
      got.binary.map((b) => [...b]),
      [
        [1, 0, 255, 255],
        [2, 0]
      ]
    )
    assert.equal(got.close.code, 1000)
  })

  it('puts a streaming WAV header on the first frame with response_format=wav', async () => {
    stubSpeech([{ buffer: [1], sampleRate: 16000, done: true }])
    const got = await converse(`${TTS}?model=tts&response_format=wav`, (ws) => {
      ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hi' }))
      ws.send(JSON.stringify({ type: 'input_text.done' }))
    })
    const first = got.binary[0]!
    assert.equal(first.length, 44 + 2)
    assert.equal(first.subarray(0, 4).toString(), 'RIFF')
    assert.equal(first.readUInt32LE(24), 16000)
  })

  it('refuses binary frames with invalid_event', async () => {
    stubSpeech([])
    const got = await converse(`${TTS}?model=tts`, (ws) => {
      ws.send(Buffer.from([1]))
    })
    assert.deepEqual(got.close, { code: 1008, reason: 'invalid_event' })
  })

  it('fails with speech_empty when nothing was synthesized', async () => {
    stubSpeech([{ buffer: [], done: true }])
    const got = await converse(`${TTS}?model=tts`, (ws) => {
      ws.send(JSON.stringify({ type: 'input_text.done' }))
    })
    assert.equal((got.events[0]?.['error'] as { code: string }).code, 'speech_empty')
    assert.equal(got.close.code, 1011)
  })
})

describe('audio stream limits', () => {
  afterEach(() => {
    delete defaultState(app.qvac).audioStreamLimitsOverride
  })

  function stubTranscription(
    record = { written: [] as unknown[], ended: false },
    delayMs = 0
  ): typeof record {
    defaultState(app.qvac).transcribeStreamOverride = (() => {
      const session = fakeSession(
        [{ text: ' Hi.', startMs: 0, endMs: 0, append: true, id: 0 }],
        record
      )
      const iterate = session[Symbol.asyncIterator].bind(session)
      return Promise.resolve({
        ...session,
        async *[Symbol.asyncIterator]() {
          for await (const out of iterate()) {
            await new Promise((resolve) => setTimeout(resolve, delayMs))
            yield out
          }
        }
      })
    }) as unknown as typeof transcribeStream
    return record
  }

  function limit(
    limits: NonNullable<ReturnType<typeof defaultState>['audioStreamLimitsOverride']>
  ): void {
    defaultState(app.qvac).audioStreamLimitsOverride = limits
  }

  it('closes 1009 with input_too_large once the input passes the cap', async () => {
    limit({ maxInputBytes: 8 })
    const record = stubTranscription()
    const got = await converse(`${STT}?model=whisper`, (ws) => {
      ws.send(Buffer.alloc(6))
      ws.send(Buffer.alloc(6))
      ws.send(JSON.stringify({ type: 'input_audio.done' }))
    })
    assert.equal((got.events.at(-1)?.['error'] as { code: string }).code, 'input_too_large')
    assert.deepEqual(got.close, { code: 1009, reason: 'input_too_large' })
    assert.equal(record.written.length, 1)
    assert.equal(record.ended, true)
  })

  it('counts speech text frames against the same cap', async () => {
    limit({ maxInputBytes: 64 })
    defaultState(app.qvac).textToSpeechStreamOverride = (() =>
      Promise.resolve(
        fakeSession([], { written: [], ended: false })
      )) as unknown as typeof textToSpeechStream
    const got = await converse(`${TTS}?model=tts`, (ws) => {
      for (let i = 0; i < 3; i++) {
        ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'x'.repeat(20) }))
      }
    })
    assert.deepEqual(got.close, { code: 1009, reason: 'input_too_large' })
  })

  it('closes 1008 with input_timeout when the client goes quiet', async () => {
    limit({ idleTimeoutMs: 50 })
    const record = stubTranscription()
    const got = await converse(`${STT}?model=whisper`, (ws) => {
      ws.send(Buffer.alloc(2))
    })
    assert.deepEqual(got.close, { code: 1008, reason: 'input_timeout' })
    assert.equal(record.ended, true)
  })

  it('closes 1008 with output_timeout and cancels when speech audio stays unread', async () => {
    // A mark below zero counts every send as a backlog, as if the client never read.
    limit({ outputHighWaterBytes: -1, outputStallTimeoutMs: 50 })
    const cancelled: unknown[] = []
    defaultState(app.qvac).cancelOverride = ((opts: unknown) => {
      cancelled.push(opts)
      return Promise.resolve()
    }) as unknown as typeof cancel
    defaultState(app.qvac).textToSpeechStreamOverride = (() =>
      Promise.resolve(
        fakeSession(
          [
            { buffer: [1], sampleRate: 24000, done: false },
            { buffer: [2], done: true }
          ],
          { written: [], ended: false }
        )
      )) as unknown as typeof textToSpeechStream
    try {
      const got = await converse(`${TTS}?model=tts`, (ws) => {
        ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hi' }))
        ws.send(JSON.stringify({ type: 'input_text.done' }))
      })
      assert.equal(got.binary.length, 1)
      assert.equal((got.events.at(-1)?.['error'] as { code: string }).code, 'output_timeout')
      assert.deepEqual(got.close, { code: 1008, reason: 'output_timeout' })
      assert.deepEqual(cancelled, [{ requestId: 'req-ws' }])
    } finally {
      delete defaultState(app.qvac).cancelOverride
    }
  })

  it('stops the idle clock once the input has ended', async () => {
    limit({ idleTimeoutMs: 50 })
    stubTranscription(undefined, 150)
    const got = await converse(`${STT}?model=whisper`, (ws) => {
      ws.send(Buffer.alloc(2))
      ws.send(JSON.stringify({ type: 'input_audio.done' }))
    })
    assert.deepEqual(got.events.at(-1), { type: 'transcript.text.done', text: 'Hi.' })
    assert.equal(got.close.code, 1000)
  })
})

describe('audio stream queue rejection', () => {
  it('closes 1013 when the SDK session fails on a full model queue', async () => {
    const rejected = new RequestRejectedByPolicyError('req-ws', 'tts', 'sdk-1', 'queue full')
    defaultState(app.qvac).textToSpeechStreamOverride = (() =>
      Promise.resolve({
        requestId: 'req-ws',
        write() {},
        end() {},
        destroy() {},
        async *[Symbol.asyncIterator]() {
          throw new TextToSpeechStreamFailedError(rejected.message, rejected)
        }
      })) as unknown as typeof textToSpeechStream

    const got = await converse(`${TTS}?model=tts`, (ws) => {
      ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hi' }))
    })
    assert.deepEqual(got.events[0], {
      type: 'error',
      error: {
        message: rejected.message,
        type: 'rate_limit_error',
        code: 'request_rejected_by_policy'
      }
    })
    assert.deepEqual(got.close, { code: 1013, reason: 'request_rejected_by_policy' })
  })
})
