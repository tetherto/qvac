import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { TranscribeSegment, textToSpeechStream, transcribeStream } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'
import {
  openSpeechPipe,
  openTranscriptionPipe,
  segmentDelta
} from '@/serve/lib/audio-stream-sessions'

// A duplex session whose output the test pushes, recording what it was fed.
function fakeSession<Out>() {
  const queue: Array<IteratorResult<Out>> = []
  const waiting: Array<(result: IteratorResult<Out>) => void> = []
  let failure: Error | undefined
  const state = { written: [] as unknown[], ended: false, destroyed: false }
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
      destroy: () => {
        state.destroyed = true
      },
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

function seg(text: string, startsWord?: boolean): TranscribeSegment {
  return {
    text,
    startMs: 0,
    endMs: 0,
    append: true,
    id: 0,
    ...(startsWord !== undefined ? { startsWord } : {})
  }
}

function sttFn(fake: ReturnType<typeof fakeSession<TranscribeSegment>>, params: unknown[]) {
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
    const fake = fakeSession<TranscribeSegment>()
    const params: unknown[] = []
    const events: string[] = []
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      prompt: 'names',
      streamFn: sttFn(fake, params),
      sink: { delta: (t) => events.push(`delta:${t}`), done: (t) => events.push(`done:${t}`) }
    })
    assert.deepEqual(params, [{ modelId: 'm1', metadata: true, prompt: 'names' }])

    pipe.write(new Uint8Array([1, 2]))
    pipe.end()
    pipe.write(new Uint8Array([3]))
    assert.equal(fake.state.written.length, 1)
    assert.equal(fake.state.ended, true)

    fake.emit(seg(' Hello.'))
    fake.emit(seg(' World'))
    fake.finish()
    await pipe.done
    assert.deepEqual(events, ['delta:Hello.', 'delta: World', 'done:Hello. World'])
  })

  it('keeps whisper spacing, adding none between zh segments', async () => {
    const fake = fakeSession<TranscribeSegment>()
    const deltas: string[] = []
    let done = ''
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      streamFn: sttFn(fake, []),
      sink: { delta: (t) => deltas.push(t), done: (t) => (done = t) }
    })
    fake.emit(seg('你好，'))
    fake.emit(seg('世界。'))
    fake.finish()
    await pipe.done
    assert.deepEqual(deltas, ['你好，', '世界。'])
    assert.equal(done, '你好，世界。')
  })

  it('joins a parakeet word split across segments without a space', async () => {
    const fake = fakeSession<TranscribeSegment>()
    const deltas: string[] = []
    let done = ''
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      streamFn: sttFn(fake, []),
      sink: { delta: (t) => deltas.push(t), done: (t) => (done = t) }
    })
    fake.emit(seg('Check the', true))
    fake.emit(seg('pun', true))
    fake.emit(seg('ctuation.', false))
    fake.finish()
    await pipe.done
    assert.deepEqual(deltas, ['Check the', ' pun', 'ctuation.'])
    assert.equal(done, 'Check the punctuation.')
    assert.equal(deltas.join(''), done)
  })

  it('destroys the session on abort and drops what follows', async () => {
    const fake = fakeSession<TranscribeSegment>()
    const events: string[] = []
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      streamFn: sttFn(fake, []),
      sink: { delta: (t) => events.push(t), done: (t) => events.push(`done:${t}`) }
    })
    pipe.abort()
    assert.equal(fake.state.destroyed, true)
    assert.equal(fake.state.ended, false)
    pipe.write(new Uint8Array([1]))
    assert.equal(fake.state.written.length, 0)
    fake.emit(seg('late'))
    fake.finish()
    await pipe.done
    assert.deepEqual(events, [])
  })

  it('ignores the teardown error after abort', async () => {
    const fake = fakeSession<TranscribeSegment>()
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      streamFn: sttFn(fake, []),
      sink: { delta: () => {}, done: () => assert.fail('done after abort') }
    })
    pipe.abort()
    fake.fail(new Error('premature close'))
    await pipe.done
  })

  it('rejects done when the run fails', async () => {
    const fake = fakeSession<TranscribeSegment>()
    const pipe = await openTranscriptionPipe({
      modelId: 'm1',
      streamFn: sttFn(fake, []),
      sink: { delta: () => {}, done: () => {} }
    })
    fake.fail(new Error('decoder failed'))
    await assert.rejects(pipe.done, /decoder failed/)
  })
})

describe('segmentDelta', () => {
  it("keeps whisper's spacing, trimming only the start of the transcript", () => {
    assert.equal(segmentDelta(seg(' Hi'), true), 'Hi')
    assert.equal(segmentDelta(seg(' there'), false), ' there')
    assert.equal(segmentDelta(seg('世界'), false), '世界')
    assert.equal(segmentDelta(seg(' '), true), '')
  })

  it('spaces a parakeet word, glues a continuation and drops blank segments', () => {
    assert.equal(segmentDelta(seg(' Hi ', true), true), 'Hi')
    assert.equal(segmentDelta(seg('there', true), false), ' there')
    assert.equal(segmentDelta(seg('ell', false), false), 'ell')
    assert.equal(segmentDelta(seg(' ', true), false), '')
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
        audio(pcm) {
          events.push(['audio', [...pcm]])
        },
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

  it('pulls the next frame only once the sink has taken the last one', async () => {
    const fake = fakeSession<unknown>()
    const sent: number[] = []
    let release: () => void = () => {}
    const pipe = await openSpeechPipe({
      modelId: 't1',
      fallbackSampleRate: 24000,
      streamFn: ttsFn(fake),
      sink: {
        start: () => {},
        audio(pcm) {
          sent.push(pcm[0]!)
          return new Promise<void>((resolve) => (release = resolve))
        },
        done: () => {}
      }
    })
    fake.emit({ buffer: [1], done: false })
    fake.emit({ buffer: [2], done: true })
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(sent, [1])
    release()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(sent, [1, 2])
    release()
    await pipe.done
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
        audio() {
          events.push('audio')
        },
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
