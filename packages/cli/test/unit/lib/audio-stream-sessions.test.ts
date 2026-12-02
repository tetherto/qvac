import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { textToSpeechStream, transcribeStream } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'
import { openSpeechPipe, openTranscriptionPipe } from '@/serve/lib/audio-stream-sessions'

// A duplex session whose output the test pushes, recording what it was fed.
function fakeSession<Out>() {
  const queue: Array<IteratorResult<Out>> = []
  const waiting: Array<(result: IteratorResult<Out>) => void> = []
  let failure: Error | undefined
  const state = { written: [] as unknown[], ended: false }
  function push(result: IteratorResult<Out>): void {
    const next = waiting.shift()
    if (next) next(result)
    else queue.push(result)
  }
  return {
    state,
    emit: (value: Out) => push({ value, done: false }),
    finish: () => push({ value: undefined, done: true }),
    fail(err: Error) {
      failure = err
      push({ value: undefined, done: true })
    },
    session: {
      requestId: 'req-1',
      write: (input: unknown) => state.written.push(input),
      end: () => {
        state.ended = true
      },
      destroy: () => {},
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<Out>> => {
          const result = queue.shift()
          const settle = (r: IteratorResult<Out>) =>
            failure !== undefined && r.done ? Promise.reject(failure) : Promise.resolve(r)
          if (result) return settle(result)
          return new Promise<IteratorResult<Out>>((resolve) => waiting.push(resolve)).then(settle)
        }
      })
    }
  }
}

function sttFn(fake: ReturnType<typeof fakeSession<string>>, params: unknown[]) {
  return ((p: unknown) => {
    params.push(p)
    return Promise.resolve(fake.session)
  }) as unknown as typeof transcribeStream
}

function ttsFn(fake: ReturnType<typeof fakeSession<unknown>>) {
  return (() => Promise.resolve(fake.session)) as unknown as typeof textToSpeechStream
}

describe('openTranscriptionPipe', () => {
  it('forwards audio, reports each segment and joins them on done', async () => {
    const fake = fakeSession<string>()
    const params: unknown[] = []
    const events: string[] = []
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      prompt: 'names',
      streamFn: sttFn(fake, params),
      sink: { delta: (t) => events.push(`delta:${t}`), done: (t) => events.push(`done:${t}`) }
    })
    assert.deepEqual(params, [{ modelId: 'm1', prompt: 'names' }])

    pipe.write(new Uint8Array([1, 2]))
    pipe.end()
    pipe.write(new Uint8Array([3]))
    assert.equal(fake.state.written.length, 1)
    assert.equal(fake.state.ended, true)

    fake.emit(' Hello.')
    fake.emit('World ')
    fake.finish()
    await pipe.done
    assert.deepEqual(events, ['delta: Hello.', 'delta:World ', 'done:Hello. World'])
  })

  it('drops output after abort and still drains the run', async () => {
    const fake = fakeSession<string>()
    const events: string[] = []
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      streamFn: sttFn(fake, []),
      sink: { delta: (t) => events.push(t), done: (t) => events.push(`done:${t}`) }
    })
    pipe.abort()
    assert.equal(fake.state.ended, true)
    fake.emit('late')
    fake.finish()
    await pipe.done
    assert.deepEqual(events, [])
  })

  it('rejects done when the run fails', async () => {
    const fake = fakeSession<string>()
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      streamFn: sttFn(fake, []),
      sink: { delta: () => {}, done: () => {} }
    })
    fake.fail(new Error('decoder failed'))
    await assert.rejects(pipe.done, /decoder failed/)
  })
})

describe('openSpeechPipe', () => {
  it('starts with the engine rate, sends PCM per frame, then done', async () => {
    const fake = fakeSession<unknown>()
    const events: unknown[] = []
    const pipe = await openSpeechPipe({
      modelId: 't1',
      fallbackSampleRate: 24000,
      streamFn: ttsFn(fake),
      sink: {
        start: (rate) => events.push(['start', rate]),
        audio: (pcm) => events.push(['audio', [...pcm]]),
        done: () => events.push(['done'])
      }
    })
    pipe.write('Hello ')
    pipe.write('')
    pipe.end()
    assert.deepEqual(fake.state.written, ['Hello '])

    fake.emit({ buffer: [], done: false })
    fake.emit({ buffer: [1, -1], sampleRate: 16000, done: false })
    fake.emit({ buffer: [40000], done: true })
    await pipe.done
    assert.deepEqual(events, [
      ['start', 16000],
      ['audio', [1, 0, 255, 255]],
      ['audio', [255, 127]],
      ['done']
    ])
  })

  it('falls back to the configured rate when the engine reports none', async () => {
    const fake = fakeSession<unknown>()
    let rate = 0
    const pipe = await openSpeechPipe({
      modelId: 't1',
      fallbackSampleRate: 44100,
      streamFn: ttsFn(fake),
      sink: { start: (r) => (rate = r), audio: () => {}, done: () => {} }
    })
    fake.emit({ buffer: [1], done: true })
    await pipe.done
    assert.equal(rate, 44100)
  })

  it('fails with speech_empty when the run produced no audio', async () => {
    const fake = fakeSession<unknown>()
    const pipe = await openSpeechPipe({
      modelId: 't1',
      fallbackSampleRate: 24000,
      streamFn: ttsFn(fake),
      sink: { start: () => {}, audio: () => {}, done: () => {} }
    })
    fake.emit({ buffer: [], done: true })
    await assert.rejects(
      pipe.done,
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'speech_empty'
    )
  })

  it('cancels the run by request id on abort and drops what follows', async () => {
    const fake = fakeSession<unknown>()
    const cancelled: unknown[] = []
    const events: unknown[] = []
    const pipe = await openSpeechPipe({
      modelId: 't1',
      fallbackSampleRate: 24000,
      streamFn: ttsFn(fake),
      cancelFn: (opts) => {
        cancelled.push(opts)
        return Promise.resolve()
      },
      sink: {
        start: () => events.push('start'),
        audio: () => events.push('audio'),
        done: () => events.push('done')
      }
    })
    pipe.abort()
    pipe.abort()
    assert.deepEqual(cancelled, [{ requestId: 'req-1' }])
    fake.emit({ buffer: [1], done: true })
    await pipe.done
    assert.deepEqual(events, [])
  })
})
