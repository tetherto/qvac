import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CompletionRun, CompletionStats, ToolCall, ToolCallError } from '@qvac/sdk'
import { InferenceCancelledError } from '@qvac/sdk'
import {
  appendHeldTail,
  completionTokensFromStats,
  createStopMatcher,
  formatToolErrors
} from '@/serve/core/completion'
import { drainCompletion } from '@/serve/extensions/openai/adapters/completion-result'
import { HttpError } from '@/serve/lib/http-error'

function fakeRun(opts: {
  tokens?: string[]
  toolCalls?: ToolCall[]
  toolErrors?: ToolCallError[]
  stats?: CompletionStats
  stopReason?: string
  final?: Promise<unknown>
  toolCallsFirst?: boolean
}): CompletionRun {
  async function* events(): AsyncGenerator<unknown> {
    let seq = 0
    if (opts.toolCallsFirst) {
      for (const call of opts.toolCalls ?? []) yield { type: 'toolCall', seq: seq++, call }
    }
    for (const t of opts.tokens ?? []) yield { type: 'contentDelta', seq: seq++, text: t }
    if (!opts.toolCallsFirst) {
      for (const call of opts.toolCalls ?? []) yield { type: 'toolCall', seq: seq++, call }
    }
    for (const error of opts.toolErrors ?? []) yield { type: 'toolError', seq: seq++, error }
    if (opts.stats !== undefined) yield { type: 'completionStats', seq: seq++, stats: opts.stats }
    yield { type: 'completionDone', seq: seq++, stopReason: opts.stopReason ?? 'eos' }
  }
  return {
    requestId: 'test-request-id',
    events: events() as unknown as CompletionRun['events'],
    final: (opts.final ?? Promise.resolve(undefined)) as unknown as CompletionRun['final'],
    text: Promise.resolve(''),
    toolCalls: Promise.resolve([]) as unknown as CompletionRun['toolCalls'],
    stats: Promise.resolve(opts.stats),
    tokenStream: (async function* (): AsyncGenerator<string> {})(),
    toolCallStream: (async function* (): AsyncGenerator<never> {})()
  }
}

describe('completionTokensFromStats', () => {
  it('prefers emittedTokens over inflated generatedTokens', () => {
    assert.equal(
      completionTokensFromStats('a b c', { generatedTokens: 256, emittedTokens: 113 }),
      113
    )
    assert.equal(completionTokensFromStats('', { generatedTokens: 512, emittedTokens: 0 }), 0)
  })

  it('prefers finite stats.generatedTokens when emittedTokens is absent', () => {
    assert.equal(completionTokensFromStats('a b c', { generatedTokens: 10 }), 10)
    assert.equal(completionTokensFromStats('a b c', { generatedTokens: 0 }), 0)
  })

  it('falls back to whitespace word count when stats absent or non-finite', () => {
    assert.equal(completionTokensFromStats('one two three', undefined), 3)
    assert.equal(completionTokensFromStats('one two three', { generatedTokens: Number.NaN }), 3)
    assert.equal(completionTokensFromStats('', undefined), 0)
  })
})

describe('drainCompletion', () => {
  it('accumulates content text and streams tokens via onToken', async () => {
    const seen: string[] = []
    const r = await drainCompletion(fakeRun({ tokens: ['Hel', 'lo'] }), (t) => seen.push(t))
    assert.equal(r.text, 'Hello')
    assert.deepEqual(seen, ['Hel', 'lo'])
  })

  it('finish_reason=stop on eos', async () => {
    const r = await drainCompletion(fakeRun({ tokens: ['hi'], stopReason: 'eos' }))
    assert.equal(r.finishReason, 'stop')
  })

  it('finish_reason=length when truncated', async () => {
    const r = await drainCompletion(fakeRun({ tokens: ['hi'], stopReason: 'length' }))
    assert.equal(r.finishReason, 'length')
    assert.equal(r.stopReason, 'length')
  })

  it('finish_reason=tool_calls takes precedence over length', async () => {
    const r = await drainCompletion(
      fakeRun({
        toolCalls: [{ id: 'c1', name: 'fn', arguments: {} }],
        stopReason: 'length'
      })
    )
    assert.equal(r.finishReason, 'tool_calls')
    assert.equal(r.toolCalls.length, 1)
  })

  it('completion tokens prefer emittedTokens over inflated generatedTokens', async () => {
    const r = await drainCompletion(
      fakeRun({
        tokens: ['a', 'b'],
        stats: { generatedTokens: 256, emittedTokens: 2 }
      })
    )
    assert.equal(r.completionTokens, 2)
  })

  it('does not treat contentDelta event counts as tokens', async () => {
    const r = await drainCompletion(
      fakeRun({
        tokens: ['Hello, world!'],
        stats: { generatedTokens: 512, emittedTokens: 4 }
      })
    )
    assert.equal(r.completionTokens, 4)
  })

  it('completion tokens use generatedTokens when emittedTokens is absent', async () => {
    const r = await drainCompletion(fakeRun({ tokens: [], stats: { generatedTokens: 7 } }))
    assert.equal(r.completionTokens, 7)
  })

  it('completion tokens fall back to whitespace word count without stats', async () => {
    const r = await drainCompletion(fakeRun({ tokens: ['one two ', 'three'] }))
    assert.equal(r.completionTokens, 3)
  })

  it('throws HttpError(502) on errorDone', async () => {
    await assert.rejects(
      () => drainCompletion(fakeRun({ tokens: ['partial'], stopReason: 'error' })),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'inference_failed'
    )
  })

  it('throws InferenceCancelledError on cancelledDone', async () => {
    const cancelErr = new InferenceCancelledError('test-request-id')
    await assert.rejects(
      () =>
        drainCompletion(
          fakeRun({
            tokens: ['partial'],
            stopReason: 'cancelled',
            final: Promise.reject(cancelErr)
          })
        ),
      (err) => err instanceof InferenceCancelledError
    )
  })
})

describe('drainCompletion tool errors', () => {
  it('collects toolError events alongside successful calls', async () => {
    const drained = await drainCompletion(
      fakeRun({
        toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Lugano' } }],
        toolErrors: [{ code: 'PARSE_ERROR', message: 'bad json', raw: '{' }]
      })
    )
    assert.deepEqual(drained.toolErrors, [{ code: 'PARSE_ERROR', message: 'bad json', raw: '{' }])
    assert.equal(drained.toolCalls.length, 1)
    assert.equal(drained.finishReason, 'tool_calls')
  })

  // Every tool call failing leaves no calls and no content, so finish_reason is
  // the ordinary 'stop' -- the log line is the only signal the model tried.
  it('reports stop when every tool call failed to parse', async () => {
    const drained = await drainCompletion(
      fakeRun({
        toolErrors: [
          { code: 'PARSE_ERROR', message: 'bad json' },
          { code: 'VALIDATION_ERROR', message: 'city must be a string' }
        ]
      })
    )
    assert.equal(drained.toolErrors.length, 2)
    assert.equal(drained.toolCalls.length, 0)
    assert.equal(drained.finishReason, 'stop')
  })

  it('leaves toolErrors empty on a clean run', async () => {
    const drained = await drainCompletion(fakeRun({ tokens: ['hi'] }))
    assert.deepEqual(drained.toolErrors, [])
  })
})

describe('formatToolErrors', () => {
  it('returns an empty string when there are none', () => {
    assert.equal(formatToolErrors([]), '')
  })

  it('counts errors and lists each distinct code once', () => {
    assert.equal(
      formatToolErrors([
        { code: 'PARSE_ERROR', message: 'a' },
        { code: 'PARSE_ERROR', message: 'b' },
        { code: 'UNKNOWN_TOOL', message: 'c' }
      ]),
      ' toolerrors=3 (PARSE_ERROR,UNKNOWN_TOOL)'
    )
  })
})

describe('createStopMatcher', () => {
  it('cuts the text before the earliest match', () => {
    const m = createStopMatcher(['END', 'b'])
    assert.deepEqual(m.push('aENDb'), { text: 'a', matched: true, logprobs: [] })
  })

  it('holds back a tail that could start a stop string', () => {
    const m = createStopMatcher(['xxx'])
    assert.deepEqual(m.push('abxx'), { text: 'ab', matched: false, logprobs: [] })
    assert.deepEqual(m.push('x'), { text: '', matched: true, logprobs: [] })
  })

  it('releases a held tail once it can no longer match', () => {
    const m = createStopMatcher(['xxx'])
    assert.deepEqual(m.push('ax'), { text: 'a', matched: false, logprobs: [] })
    assert.deepEqual(m.push('y'), { text: 'xy', matched: false, logprobs: [] })
    assert.deepEqual(m.flush(), { text: '', logprobs: [] })
  })

  it('flushes the held tail at the end of the stream', () => {
    const m = createStopMatcher(['xxx'])
    m.push('abxx')
    assert.deepEqual(m.flush(), { text: 'xx', logprobs: [] })
  })

  it('matches case-sensitively and ignores empty strings', () => {
    const m = createStopMatcher(['', 'Stop'])
    assert.deepEqual(m.push('stop'), { text: 'stop', matched: false, logprobs: [] })
  })

  it('finds a match after a partial one that shares its start', () => {
    const m = createStopMatcher(['aab'])
    assert.deepEqual(m.push('aa'), { text: '', matched: false, logprobs: [] })
    assert.deepEqual(m.push('aab!'), { text: 'aa', matched: true, logprobs: [] })
  })

  it('handles a long repeated stop prefix in linear time', () => {
    const n = 200_000
    const m = createStopMatcher(['a'.repeat(n) + 'b'])
    const started = performance.now()
    assert.deepEqual(m.push('a'.repeat(n)), { text: '', matched: false, logprobs: [] })
    assert.deepEqual(m.push('c'), { text: 'a'.repeat(n) + 'c', matched: false, logprobs: [] })
    assert.ok(performance.now() - started < 1000)
  })

  it('holds the scores of a long matching prefix in linear time', () => {
    const score = (text: string) => ({ id: 0, text, logprob: -1, topLogprobs: [] })
    const n = 50_000
    const m = createStopMatcher(['a'.repeat(n) + 'b'])
    const started = performance.now()
    for (let i = 0; i < n; i++) m.push('a', [score('a')])
    const out = m.push('c', [score('c')])
    assert.ok(performance.now() - started < 1000)
    assert.equal(out.text, 'a'.repeat(n) + 'c')
    assert.equal(out.logprobs.length, n + 1)
  })

  it('releases a score with the first text of its token and drops scores cut by a match', () => {
    const m = createStopMatcher(['END'])
    const score = (text: string) => ({ id: 0, text, logprob: -1, topLogprobs: [] })
    assert.deepEqual(m.push('Hi', [score('Hi')]), {
      text: 'Hi',
      matched: false,
      logprobs: [score('Hi')]
    })
    assert.deepEqual(m.push(' E', [score(' E')]), {
      text: ' ',
      matched: false,
      logprobs: [score(' E')]
    })
    assert.deepEqual(m.push('ND', [score('ND')]), { text: '', matched: true, logprobs: [] })
  })

  it('drops the scores of tokens a match cuts from a delta that carries several', () => {
    const m = createStopMatcher(['END'])
    const score = (text: string) => ({ id: 0, text, logprob: -1, topLogprobs: [] })
    assert.deepEqual(m.push('ok EN', [score('ok '), score('EN')]), {
      text: 'ok ',
      matched: false,
      logprobs: [score('ok ')]
    })
    assert.deepEqual(m.push('D more', [score('D more')]), {
      text: '',
      matched: true,
      logprobs: []
    })
  })

  it('places a score where its token starts when a delta opens with an earlier token', () => {
    const m = createStopMatcher(['b'])
    const score = (text: string) => ({ id: 0, text, logprob: -1, topLogprobs: [] })
    assert.deepEqual(m.push('a', [score('a<')]), {
      text: 'a',
      matched: false,
      logprobs: [score('a<')]
    })
    assert.deepEqual(m.push('<b', [score('b')]), { text: '<', matched: true, logprobs: [] })
  })

  it('places a score after an earlier token whose leading whitespace was trimmed', () => {
    const m = createStopMatcher(['there'])
    const score = (text: string) => ({ id: 0, text, logprob: -1, topLogprobs: [] })
    m.push('Hi', [score(' Hi')])
    assert.deepEqual(m.push(' there', [score(' there')]), {
      text: ' ',
      matched: true,
      logprobs: [score(' there')]
    })
  })

  it('flushes the scores of the held tail with it', () => {
    const m = createStopMatcher(['END'])
    const score = (text: string) => ({ id: 0, text, logprob: -1, topLogprobs: [] })
    m.push('a', [score('a')])
    assert.deepEqual(m.push('E', [score('E')]), { text: '', matched: false, logprobs: [] })
    assert.deepEqual(m.flush(), { text: 'E', logprobs: [score('E')] })
  })

  it('cuts the longest stop string when two end on the same character', () => {
    assert.deepEqual(createStopMatcher(['c', 'bc']).push('abc'), {
      text: 'a',
      matched: true,
      logprobs: []
    })
    assert.deepEqual(createStopMatcher(['bc', 'c']).push('abc'), {
      text: 'a',
      matched: true,
      logprobs: []
    })
  })
})

describe('appendHeldTail', () => {
  it('counts the tail when the SDK reported no token counts', async () => {
    const r = await drainCompletion(fakeRun({ tokens: ['one two'] }))
    const out = appendHeldTail(r, ' EN')
    assert.equal(out.text, 'one two EN')
    assert.equal(out.completionTokens, 3)
  })

  it('does not count a word twice when the tail finishes it', async () => {
    const r = await drainCompletion(fakeRun({ tokens: ['one tw'] }))
    assert.equal(appendHeldTail(r, 'o').completionTokens, 2)
  })

  it('keeps SDK token counts as they are', async () => {
    const r = await drainCompletion(fakeRun({ tokens: ['one'], stats: { generatedTokens: 7 } }))
    assert.equal(appendHeldTail(r, ' EN').completionTokens, 7)
  })
})

describe('drainCompletion stop sequences', () => {
  function recordCancel(): {
    calls: string[]
    cancelFn: (opts: { requestId: string }) => Promise<void>
  } {
    const calls: string[] = []
    return {
      calls,
      cancelFn: (opts) => {
        calls.push(opts.requestId)
        return Promise.resolve()
      }
    }
  }

  it('stops at a match split across chunks and cancels the run', async () => {
    const cancel = recordCancel()
    const streamed: string[] = []
    const r = await drainCompletion(
      fakeRun({ tokens: ['Hello ', 'wor', 'ld xx', 'xx more', 'ignored'], stopReason: 'length' }),
      (t) => streamed.push(t),
      undefined,
      undefined,
      { sequences: ['xxxx'], cancelFn: cancel.cancelFn }
    )
    assert.equal(r.text, 'Hello world ')
    assert.equal(streamed.join(''), 'Hello world ')
    assert.equal(r.stopReason, 'stopSequence')
    assert.equal(r.finishReason, 'stop')
    assert.deepEqual(cancel.calls, ['test-request-id'])
  })

  it('swallows the cancellation it caused', async () => {
    const cancel = recordCancel()
    const r = await drainCompletion(
      fakeRun({
        tokens: ['a', 'STOP', 'b'],
        stopReason: 'cancelled',
        final: Promise.reject(new InferenceCancelledError('test-request-id'))
      }),
      undefined,
      undefined,
      undefined,
      { sequences: ['STOP'], cancelFn: cancel.cancelFn }
    )
    assert.equal(r.text, 'a')
    assert.equal(r.finishReason, 'stop')
  })

  it('matches a stop string split across runs that share a matcher', async () => {
    const cancel = recordCancel()
    const streamed: string[] = []
    const matcher = createStopMatcher(['END'])
    const stop = { sequences: ['END'], matcher, cancelFn: cancel.cancelFn }
    const first = await drainCompletion(
      fakeRun({ tokens: ['a EN'], stopReason: 'eos' }),
      (t) => streamed.push(t),
      undefined,
      undefined,
      stop
    )
    assert.equal(first.stopStringMatched, false)
    assert.equal(streamed.join(''), 'a ')
    const second = await drainCompletion(
      fakeRun({ tokens: ['D b'], stopReason: 'eos' }),
      (t) => streamed.push(t),
      undefined,
      undefined,
      stop
    )
    assert.equal(second.stopStringMatched, true)
    assert.equal(streamed.join(''), 'a ')
    assert.deepEqual(cancel.calls, ['test-request-id'])
  })

  it('keeps the run untouched when no stop string appears', async () => {
    const cancel = recordCancel()
    const streamed: string[] = []
    const r = await drainCompletion(
      fakeRun({ tokens: ['abx', 'x'], stopReason: 'length' }),
      (t) => streamed.push(t),
      undefined,
      undefined,
      { sequences: ['xxx'], cancelFn: cancel.cancelFn }
    )
    assert.equal(r.text, 'abxx')
    assert.equal(streamed.join(''), 'abxx')
    assert.equal(r.finishReason, 'length')
    assert.deepEqual(cancel.calls, [])
  })

  it('keeps a tool call made before the match', async () => {
    const cancel = recordCancel()
    const r = await drainCompletion(
      fakeRun({
        toolCalls: [{ id: 'c1', name: 'fn', arguments: {} }],
        toolCallsFirst: true,
        tokens: ['done STOP'],
        stopReason: 'eos'
      }),
      undefined,
      undefined,
      undefined,
      { sequences: ['STOP'], cancelFn: cancel.cancelFn }
    )
    assert.equal(r.text, 'done ')
    assert.equal(r.finishReason, 'tool_calls')
    assert.equal(r.toolCalls.length, 1)
  })

  it('keeps tool_calls when the model stopped on its own stop sequence', async () => {
    const r = await drainCompletion(
      fakeRun({
        toolCalls: [{ id: 'c1', name: 'fn', arguments: {} }],
        stopReason: 'stopSequence'
      })
    )
    assert.equal(r.stopStringMatched, false)
    assert.equal(r.finishReason, 'tool_calls')
  })

  it('returns the text before a match when the run fails after it', async () => {
    const cancel = recordCancel()
    const failure = new Error('context overflow')
    const final = Promise.reject(failure)
    final.catch(() => {})
    const run = fakeRun({ tokens: ['a', 'STOP'], final })
    const events = run.events
    async function* failingEvents(): AsyncGenerator<unknown> {
      for await (const event of events) {
        yield event
        if ((event as { type: string }).type === 'contentDelta') {
          const text = (event as { text: string }).text
          if (text === 'STOP') throw failure
        }
      }
    }
    const r = await drainCompletion(
      { ...run, events: failingEvents() } as unknown as CompletionRun,
      undefined,
      undefined,
      undefined,
      { sequences: ['STOP'], cancelFn: cancel.cancelFn }
    )
    assert.equal(r.text, 'a')
    assert.equal(r.finishReason, 'stop')
  })

  it('still reports a client cancellation', async () => {
    const cancel = recordCancel()
    await assert.rejects(
      () =>
        drainCompletion(
          fakeRun({
            tokens: ['partial'],
            stopReason: 'cancelled',
            final: Promise.reject(new InferenceCancelledError('test-request-id'))
          }),
          undefined,
          undefined,
          undefined,
          { sequences: ['STOP'], cancelFn: cancel.cancelFn }
        ),
      (err) => err instanceof InferenceCancelledError
    )
  })
})
