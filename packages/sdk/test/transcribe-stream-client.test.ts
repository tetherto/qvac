import test from 'brittle'
import type { TranscribeStreamRequest } from '@qvac/inference/surface'
import {
  createTranscribeStreamSession,
  processLine,
  processLineConversation
} from '@/client/api/transcribe'
import { TranscriptionFailedError } from '@/utils/errors-client'
import { RequestRejectedByPolicyError } from '@/utils/errors-server'
import { SDK_SERVER_ERROR_CODES } from '@/schemas/sdk-errors-server'

interface FakeRequestStream {
  write(chunk: Uint8Array): void
  end(): void
  destroy(): void
}

function createDuplexFactory(
  lines: string[],
  onRequest?: (request: TranscribeStreamRequest) => void
) {
  return async function (request: TranscribeStreamRequest) {
    onRequest?.(request)
    const requestStream: FakeRequestStream = {
      write() {},
      end() {},
      destroy() {}
    }
    const responseStream = {
      destroy() {},
      async *[Symbol.asyncIterator]() {
        for (const line of lines) {
          yield Buffer.from(`${line}\n`)
        }
      }
    }
    return { requestStream, responseStream }
  }
}

async function collect(stream: AsyncIterable<string>) {
  const values: string[] = []
  for await (const value of stream) {
    values.push(value)
  }
  return values
}

test('transcribe stream session resolves terminal stats without yielding the done frame', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([
      JSON.stringify({ type: 'transcribeStream', text: 'hello' }),
      JSON.stringify({
        type: 'transcribeStream',
        done: true,
        stats: {
          audioDuration: 1250,
          realTimeFactor: 0.4,
          encoderTime: 12
        }
      })
    ]) as never
  )

  t.alike(await collect(session), ['hello'])
  t.alike(await session.stats, {
    audioDuration: 1250,
    realTimeFactor: 0.4,
    encoderTime: 12
  })
})

test('transcribe stream session rejects stats when the response stream fails', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([
      JSON.stringify({
        type: 'error',
        message: 'stream failed'
      })
    ]) as never
  )

  const outcomes = await Promise.allSettled([collect(session), session.stats])
  for (const outcome of outcomes) {
    t.is(outcome.status, 'rejected')
    if (outcome.status === 'rejected') {
      t.ok(outcome.reason instanceof TranscriptionFailedError)
    }
  }
})

test('TDT window rejection reaches the stream and terminal promises', async (t) => {
  const chunkMs = 1000
  const message = 'Offline TDT push streams require at least 30000 ms'
  const session = await createTranscribeStreamSession(
    { modelId: 'parakeet', parakeetStreamingConfig: { chunkMs, emitPartials: false } },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([JSON.stringify({ type: 'error', message })], (request) => {
      t.alike(
        request.parakeetStreamingConfig,
        { chunkMs, emitPartials: false },
        'the SDK forwards the requested decode window and partial-output setting'
      )
    }) as never
  )

  const outcomes = await Promise.allSettled([collect(session), session.stats, session.diagnostics])
  for (const outcome of outcomes) {
    t.is(outcome.status, 'rejected')
    if (outcome.status === 'rejected') {
      t.ok(outcome.reason instanceof TranscriptionFailedError)
      t.ok(outcome.reason.message.includes(message), 'the minimum window reaches the caller')
    }
  }
})

test('transcribe stream session preserves Core ML fallback statistics', async (t) => {
  const stats = { encoderOnCoreml: 1, encoderUsedCoreml: 0 }
  const session = await createTranscribeStreamSession(
    { modelId: 'parakeet' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([
      JSON.stringify({ type: 'transcribeStream', text: 'complete transcript' }),
      JSON.stringify({ type: 'transcribeStream', done: true, stats })
    ]) as never
  )

  t.alike(await collect(session), ['complete transcript'])
  t.alike(await session.stats, stats)
})

test('transcribe stream session resolves undefined stats after a premature close', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([JSON.stringify({ type: 'transcribeStream', text: 'partial' })]) as never
  )

  t.alike(await collect(session), ['partial'])
  t.is(await session.stats, undefined)
})

test('transcribe stream session resolves undefined stats when destroyed', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([]) as never
  )

  session.destroy()
  t.is(await session.stats, undefined)
})

// These drive the real session a caller holds, so they prove the values reach
// the public API rather than only surviving a helper in isolation.

test('transcribe stream session resolves diagnostics from the terminal frame', async (t) => {
  const diagnostics = { selectedBackend: 'metal', selectedDevice: 'gpu', graphicsApi: 'metal' }
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([
      JSON.stringify({ type: 'transcribeStream', text: 'hello' }),
      JSON.stringify({
        type: 'transcribeStream',
        done: true,
        stats: { audioDuration: 1250 },
        diagnostics
      })
    ]) as never
  )

  t.alike(await collect(session), ['hello'])
  t.alike(await session.diagnostics, diagnostics, 'diagnostics reach the session')
  t.alike(await session.stats, { audioDuration: 1250 }, 'stats still resolve alongside')
})

test('transcribe stream session resolves empty diagnostics when the frame has none', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([JSON.stringify({ type: 'transcribeStream', done: true })]) as never
  )

  await collect(session)
  t.ok(session.diagnostics instanceof Promise, 'the session exposes a diagnostics promise')
  t.is(await session.diagnostics, undefined, 'an absent verdict resolves, never hangs')
})

test('transcribe stream session rejects diagnostics when the response stream fails', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    processLine,
    'TranscribeStreamSession',
    createDuplexFactory([JSON.stringify({ type: 'error', message: 'boom' })]) as never
  )

  await t.exception(collect(session))
  await t.exception(session.diagnostics, 'diagnostics fail with the stream')
})

test('conversation session forwards the VAD detector source', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'model' },
    undefined,
    (line, onTerminal) => processLineConversation(line, false, onTerminal),
    'TranscribeStreamConversationSession',
    createDuplexFactory([
      JSON.stringify({
        type: 'transcribeStream',
        vad: { speaking: true, probability: 0.9, source: 'silero' }
      }),
      JSON.stringify({ type: 'transcribeStream', done: true })
    ]) as never
  )

  const events: unknown[] = []
  for await (const event of session) events.push(event)
  t.alike(
    events[0],
    { type: 'vad', speaking: true, probability: 0.9, source: 'silero' },
    'source reaches the event a caller iterates'
  )
})

test('Nemotron conversation events preserve dominant speaker ids including zero', async (t) => {
  const session = await createTranscribeStreamSession(
    {
      modelId: 'nemotron-diarization',
      parakeetStreamingConfig: {
        emitSpeakerVad: true,
        diarizationThreshold: 0.5,
        diarizationMinSegmentMs: 200
      }
    },
    undefined,
    (line, onTerminal) => processLineConversation(line, false, onTerminal),
    'TranscribeStreamConversationSession',
    createDuplexFactory(
      [0, 7]
        .map((speakerId) =>
          JSON.stringify({
            type: 'transcribeStream',
            vad: {
              speaking: true,
              probability: 0.9,
              source: 'sortformer',
              timestamp: 1.25,
              speakerId
            }
          })
        )
        .concat(JSON.stringify({ type: 'transcribeStream', done: true }))
    ) as never
  )
  const events = []
  for await (const event of session) events.push(event)
  t.alike(
    events,
    [0, 7].map((speakerId) => ({
      type: 'vad',
      speaking: true,
      probability: 0.9,
      source: 'sortformer',
      timestamp: 1.25,
      speakerId
    }))
  )
})

test('parakeet conversation events keep the native boundary and chunk detail', async (t) => {
  const session = await createTranscribeStreamSession(
    { modelId: 'parakeet-eou', parakeetStreamingConfig: { emitEnergyVad: true } },
    undefined,
    (line, onTerminal) => processLineConversation(line, false, onTerminal),
    'TranscribeStreamConversationSession',
    createDuplexFactory([
      JSON.stringify({
        type: 'transcribeStream',
        vad: { speaking: true, probability: 0.8, source: 'energy', timestamp: 0.5, chunkIndex: 1 }
      }),
      JSON.stringify({
        type: 'transcribeStream',
        endOfTurn: { source: 'parakeet', timestamp: 4.125, chunkIndex: 6, confidence: 0.93 }
      }),
      JSON.stringify({ type: 'transcribeStream', endOfTurn: { source: 'parakeet' } }),
      JSON.stringify({ type: 'transcribeStream', done: true })
    ]) as never
  )

  const events: unknown[] = []
  for await (const event of session) events.push(event)
  t.alike(events, [
    {
      type: 'vad',
      speaking: true,
      probability: 0.8,
      source: 'energy',
      timestamp: 0.5,
      chunkIndex: 1
    },
    { type: 'endOfTurn', source: 'parakeet', timestamp: 4.125, chunkIndex: 6, confidence: 0.93 },
    { type: 'endOfTurn', source: 'parakeet' }
  ])
})

test('transcribe stream error frame keeps a queue rejection as cause', (t) => {
  const line = JSON.stringify({
    type: 'error',
    name: 'REQUEST_REJECTED_BY_POLICY',
    code: SDK_SERVER_ERROR_CODES.REQUEST_REJECTED_BY_POLICY,
    message: 'rejected',
    typedFields: { requestId: 'r1', kind: 'transcribe', modelId: 'whisper', reason: 'queue full' }
  })
  try {
    processLine(line, () => {})
    t.fail('expected processLine to throw')
  } catch (err) {
    t.ok(err instanceof TranscriptionFailedError)
    const cause = (err as TranscriptionFailedError).cause
    t.ok(cause instanceof RequestRejectedByPolicyError)
    t.is(
      (cause as RequestRejectedByPolicyError).code,
      SDK_SERVER_ERROR_CODES.REQUEST_REJECTED_BY_POLICY
    )
  }
})
