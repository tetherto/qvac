import test from 'brittle'
import {
  beginOrchestratedCompletion,
  orchestrateCompletion,
  registeredToolWaits,
  ToolResultReader
} from '@/handlers/completion-orchestrate'
import { getRequestRegistry } from '@/runtime/request-context'
import { clearSessions, openSession } from '@/runtime/session-registry'
import { SessionLimitExceededError } from '@/errors'
import { openTestSessions } from './fixtures/sessions'
import type {
  CompletionOrchestrateRequest,
  CompletionOrchestrateResponse,
  CompletionStreamRequest,
  CompletionStreamResponse
} from '@/schemas/index'

function baseRequest(overrides: Partial<CompletionOrchestrateRequest> = {}) {
  return {
    type: 'completionOrchestrate',
    modelId: 'm-1',
    history: [{ role: 'user', content: 'weather in Tokyo?' }],
    stream: true,
    ...overrides
  } as CompletionOrchestrateRequest
}

function doneChunk(events: CompletionStreamResponse['events']): CompletionStreamResponse {
  return { type: 'completionStream', events, done: true }
}

function contentTurn(text: string): CompletionStreamResponse {
  return doneChunk([
    { type: 'contentDelta', seq: 0, text },
    { type: 'completionDone', seq: 1, stopReason: 'eos', raw: { fullText: text } }
  ])
}

function toolTurn(callId: string, name: string, args: Record<string, unknown>) {
  return doneChunk([
    { type: 'toolCall', seq: 0, call: { id: callId, name, arguments: args } },
    { type: 'completionDone', seq: 1, stopReason: 'eos', raw: { fullText: `<call ${name}>` } }
  ])
}

/** In-memory reader: results are pre-seeded per callId. */
function stubReader(results: Record<string, unknown>) {
  return {
    async waitFor(callId: string) {
      if (!(callId in results)) throw new Error(`unexpected callback ${callId}`)
      return { callId, result: results[callId] }
    }
  }
}

async function collect(
  generator: AsyncGenerator<CompletionOrchestrateResponse>
): Promise<CompletionOrchestrateResponse[]> {
  const frames: CompletionOrchestrateResponse[] = []
  for await (const frame of generator) frames.push(frame)
  return frames
}

test('orchestrateCompletion: tool-free turn forwards events and ends', async (t) => {
  const seenHistories: CompletionStreamRequest['history'][] = []
  async function* runTurn(request: CompletionStreamRequest) {
    seenHistories.push(request.history)
    yield contentTurn('Sunny, 22C.')
  }

  const frames = await collect(orchestrateCompletion(baseRequest(), runTurn, stubReader({})))

  t.is(seenHistories.length, 1, 'exactly one generation turn')
  t.is(frames.at(-1)?.done, true, 'terminal done frame')
  const events = frames.flatMap((frame) => frame.events ?? [])
  t.ok(
    events.some((event) => event.type === 'contentDelta' && event.text === 'Sunny, 22C.'),
    'inner events pass through'
  )
})

test('orchestrateCompletion: prefill forwards the cache and finishes without callbacks', async (t) => {
  let turns = 0
  async function* runTurn(request: CompletionStreamRequest) {
    turns++
    t.is(request.prefill, true)
    t.is(request.kvCache, 'prime')
    yield doneChunk([
      { type: 'completionStats', seq: 0, stats: { generatedTokens: 0 } },
      { type: 'completionDone', seq: 1 }
    ])
  }
  const frames = await collect(
    orchestrateCompletion(
      baseRequest({
        prefill: true,
        kvCache: 'prime',
        history: [{ role: 'system', content: 'Hello' }]
      }),
      runTurn,
      stubReader({})
    )
  )
  t.is(turns, 1)
  t.is(frames.at(-1)?.done, true)
  t.is(
    frames.some((frame) => frame.toolCallback !== undefined),
    false
  )
})

test('orchestrateCompletion: runs the tool loop and threads results into history', async (t) => {
  let turn = 0
  const seenHistories: CompletionStreamRequest['history'][] = []
  async function* runTurn(request: CompletionStreamRequest) {
    seenHistories.push(request.history)
    turn++
    yield turn === 1 ? toolTurn('call-1', 'get_weather', { city: 'Tokyo' }) : contentTurn('22C.')
  }

  const frames = await collect(
    orchestrateCompletion(baseRequest(), runTurn, stubReader({ 'call-1': { temp: 22 } }))
  )

  t.is(turn, 2, 'a second generation turn ran after the tool result')
  const callback = frames.find((frame) => frame.toolCallback)
  t.is(callback?.toolCallback?.callId, 'call-1')
  t.is(callback?.toolCallback?.name, 'get_weather')

  const secondHistory = seenHistories[1]!
  t.is(secondHistory.length, 3, 'user + assistant tool turn + tool result')
  t.is(secondHistory[1]?.role, 'assistant')
  t.is(secondHistory[1]?.content, '<call get_weather>', 'assistant turn keeps raw call syntax')
  t.is(secondHistory[2]?.role, 'tool')
  t.is(secondHistory[2]?.content, JSON.stringify({ temp: 22 }))
  t.is(frames.at(-1)?.done, true)
})

test('orchestrateCompletion: handler error is forwarded as the tool result', async (t) => {
  let turn = 0
  const seenHistories: CompletionStreamRequest['history'][] = []
  async function* runTurn(request: CompletionStreamRequest) {
    seenHistories.push(request.history)
    turn++
    yield turn === 1 ? toolTurn('call-1', 'boom', {}) : contentTurn('recovered')
  }
  const reader = {
    async waitFor(callId: string) {
      return { callId, error: 'tool exploded' }
    }
  }

  await collect(orchestrateCompletion(baseRequest(), runTurn, reader))

  t.is(seenHistories[1]?.[2]?.content, JSON.stringify({ error: 'tool exploded' }))
})

test('orchestrateCompletion: maxToolTurns caps a tool-calling loop', async (t) => {
  let turn = 0
  async function* runTurn() {
    turn++
    yield toolTurn(`call-${turn}`, 'always_more', {})
  }
  const reader = {
    async waitFor(callId: string) {
      return { callId, result: 'again' }
    }
  }

  const frames = await collect(
    orchestrateCompletion(baseRequest({ maxToolTurns: 3 }), runTurn, reader)
  )

  t.is(turn, 3, 'stops at the cap')
  t.is(frames.at(-1)?.done, true, 'still ends with a terminal frame')
  t.is(
    frames.at(-1)?.stopReason,
    'maxToolTurns',
    'truncation frame is marked so the client can tell it from a natural finish'
  )
})

test('orchestrateCompletion: threads the orchestrate requestId into each turn', async (t) => {
  const seenIds: (string | undefined)[] = []
  let turn = 0
  async function* runTurn(request: CompletionStreamRequest) {
    seenIds.push(request.requestId)
    turn++
    yield turn === 1 ? toolTurn('call-1', 'noop', {}) : contentTurn('done')
  }

  await collect(
    orchestrateCompletion(
      baseRequest({ requestId: 'orch-1' }),
      runTurn,
      stubReader({ 'call-1': null })
    )
  )

  // Every inner turn must run under the orchestrate requestId so
  // cancel({ requestId }) reaches whichever turn is currently generating.
  t.is(turn, 2, 'two turns ran')
  t.alike(seenIds, ['orch-1', 'orch-1'], 'both turns carry the orchestrate requestId')
})

test('orchestrateCompletion: natural finish leaves stopReason unset', async (t) => {
  async function* runTurn() {
    yield contentTurn('all done')
  }
  const frames = await collect(orchestrateCompletion(baseRequest(), runTurn, stubReader({})))
  t.is(frames.at(-1)?.done, true, 'terminal frame')
  t.absent(frames.at(-1)?.stopReason, 'no stopReason on a natural finish')
})

test('ToolResultReader: reassembles JSON lines across chunk boundaries', async (t) => {
  const line = JSON.stringify({ callId: 'call-9', result: { ok: true } }) + '\n'
  const halves = [line.slice(0, 7), line.slice(7)]
  async function* input() {
    for (const half of halves) yield Buffer.from(half)
  }

  const reader = new ToolResultReader(input())
  const result = await reader.waitFor('call-9')
  t.alike(result.result, { ok: true })
})

test('ToolResultReader: times out when no result arrives', async (t) => {
  async function* input(): AsyncGenerator<Buffer> {
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
  }
  const reader = new ToolResultReader(input())
  await t.exception(reader.waitFor('never', 20), /timed out/)
})

for (const text of ['café', '東京', '🦆']) {
  test(`ToolResultReader: preserves ${text} at every byte boundary`, async (t) => {
    const line = Buffer.from(JSON.stringify({ callId: 'unicode', result: text }) + '\n')
    for (let split = 1; split < line.length; split++) {
      async function* input() {
        yield Buffer.from(line.subarray(0, split))
        yield Buffer.from(line.subarray(split))
      }
      const reader = new ToolResultReader(input())
      try {
        t.is((await reader.waitFor('unicode', 1000)).result, text, `split at byte ${split}`)
      } finally {
        reader.close()
      }
    }
  })
}

test('ToolResultReader: preserves a final Unicode result without a newline', async (t) => {
  const expected = { city: 'काठमाडौं', symbol: '🦆' }
  const line = Buffer.from(JSON.stringify({ callId: 'final', result: expected }))
  async function* input() {
    for (let i = 0; i < line.length; i++) yield Buffer.from(line.subarray(i, i + 1))
  }
  const reader = new ToolResultReader(input())
  try {
    t.alike((await reader.waitFor('final', 1000)).result, expected)
  } finally {
    reader.close()
  }
})

test('ToolResultReader: keeps a split Unicode tail between complete frames', async (t) => {
  const first = JSON.stringify({ callId: 'first', result: 'ok' }) + '\n'
  const second = Buffer.from(JSON.stringify({ callId: 'second', result: '東京' }) + '\n')
  const last = JSON.stringify({ callId: 'last', result: 'done' }) + '\n'
  const split = second.indexOf(Buffer.from('東')) + 1
  async function* input() {
    yield Buffer.concat([Buffer.from(first), Buffer.from(second.subarray(0, split))])
    yield Buffer.concat([Buffer.from(second.subarray(split)), Buffer.from(last)])
  }
  const reader = new ToolResultReader(input())
  try {
    t.is((await reader.waitFor('first', 1000)).result, 'ok')
    t.is((await reader.waitFor('second', 1000)).result, '東京')
    t.is((await reader.waitFor('last', 1000)).result, 'done')
  } finally {
    reader.close()
  }
})

test('ToolResultReader: enforces the byte limit for a non-ASCII line', async (t) => {
  const prefix = '{"callId":"large","result":"'
  const suffix = '"}'
  const limit = 16 * 1024 * 1024
  const room = limit - Buffer.byteLength(prefix + suffix)
  const atLimit = Buffer.from(
    prefix + 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2) + suffix
  )
  t.is(atLimit.length, limit, 'fixture is exactly at the byte limit')

  async function* valid() {
    yield atLimit
    yield Buffer.from('\n')
  }
  const accepted = new ToolResultReader(valid())
  try {
    t.is(String((await accepted.waitFor('large', 10000)).result).length, Math.ceil(room / 2))
  } finally {
    accepted.close()
  }

  for (const newline of [false, true]) {
    async function* invalid() {
      yield Buffer.from(
        prefix + 'é'.repeat(Math.floor(room / 2) + 1) + suffix + (newline ? '\n' : '')
      )
    }
    const rejected = new ToolResultReader(invalid())
    try {
      t.ok((await rejected.waitFor('large', 1000)).error?.includes('exceeds the maximum size'))
      await t.exception(rejected.waitFor('large', 1000), /exceeds the maximum size/)
    } finally {
      rejected.close()
    }
  }
})

test('orchestrateCompletion: the next turn receives the original Unicode tool result', async (t) => {
  const expected = { city: '東京', note: 'café 🦆' }
  const line = Buffer.from(JSON.stringify({ callId: 'lookup', result: expected }) + '\n')
  let sendResult!: () => void
  const ready = new Promise<void>((resolve) => {
    sendResult = resolve
  })
  async function* input() {
    await ready
    for (let i = 0; i < line.length; i++) yield Buffer.from(line.subarray(i, i + 1))
  }
  let turn = 0
  const histories: CompletionStreamRequest['history'][] = []
  async function* runTurn(request: CompletionStreamRequest) {
    histories.push(request.history)
    yield ++turn === 1 ? toolTurn('lookup', 'get_city', {}) : contentTurn('done')
  }
  const reader = new ToolResultReader(input())
  try {
    for await (const frame of orchestrateCompletion(baseRequest(), runTurn, reader)) {
      if (frame.toolCallback) sendResult()
    }
    t.is(turn, 2, 'the loop continued after the callback')
    t.is(
      histories[1]?.at(-1)?.content,
      JSON.stringify(expected),
      'tool output reached model history intact'
    )
  } finally {
    reader.close()
  }
})

test('ToolResultReader: close() returns the upstream and fails a pending waiter', async (t) => {
  let returned = false
  let unblock: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    unblock = resolve
  })
  const iterable: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          await gate
          return { done: true, value: undefined }
        },
        async return() {
          returned = true
          unblock()
          return { done: true, value: undefined }
        }
      } as AsyncIterator<Buffer>
    }
  }

  const reader = new ToolResultReader(iterable)
  const pending = reader.waitFor('call-x')
  reader.close()
  const result = await pending
  t.ok(result.error && /closed/.test(result.error), 'pending waiter fails on close')
  t.ok(returned, 'close() returned the upstream iterator')
  reader.close() // idempotent -- second call is a no-op
})

test('orchestrateCompletion: a session close during a tool wait ends the completion and waits for it', async (t) => {
  openTestSessions(t, 'A')
  // The client never answers the tool call.
  async function* silentClient(): AsyncGenerator<Buffer> {
    await new Promise<void>(() => {})
  }
  const reader = new ToolResultReader(silentClient())
  t.teardown(() => reader.close())
  async function* runTurn() {
    yield toolTurn('call-1', 'get_weather', { city: 'Tokyo' })
  }
  const request = baseRequest({ requestId: 'r-1', sessionId: 'A' })
  const frames: CompletionOrchestrateResponse[] = []
  const completion = (async () => {
    await using held = await beginOrchestratedCompletion(request)
    for await (const frame of orchestrateCompletion(
      request,
      runTurn,
      registeredToolWaits(reader, held)
    )) {
      frames.push(frame)
    }
  })()
  const registry = getRequestRegistry()
  while (!registry.get('r-1', 'A')) await new Promise<void>((resolve) => setTimeout(resolve, 1))

  t.is(
    await registry.drainSession('A', 'sessionClosed'),
    1,
    'the close finds the waiting completion'
  )
  t.absent(registry.get('r-1', 'A'), 'the close returns after the wait left the registry')
  await completion
  t.alike(frames.at(-2)?.events, [{ type: 'completionDone', seq: 0, stopReason: 'cancelled' }])
  t.is(frames.at(-1)?.done, true, 'the completion ends as cancelled')
})

test('orchestrateCompletion: a cancel between turns wins over a tool result already received', async (t) => {
  openTestSessions(t, 'A')
  async function* answeringClient(): AsyncGenerator<Buffer> {
    yield Buffer.from(JSON.stringify({ callId: 'call-1', result: 'sunny' }) + '\n')
    await new Promise<void>(() => {})
  }
  const reader = new ToolResultReader(answeringClient())
  t.teardown(() => reader.close())
  await new Promise<void>((resolve) => setTimeout(resolve, 1))
  let turns = 0
  async function* runTurn() {
    turns++
    yield turns === 1 ? toolTurn('call-1', 'get_weather', { city: 'Tokyo' }) : contentTurn('Sunny.')
  }
  const request = baseRequest({ requestId: 'r-1', sessionId: 'A' })
  // No request is registered yet, so the cancel waits for the next begin under the id.
  getRequestRegistry().cancel({ requestId: 'r-1', sessionId: 'A' })

  await using held = await beginOrchestratedCompletion(request)
  const frames = await collect(
    orchestrateCompletion(request, runTurn, registeredToolWaits(reader, held))
  )

  t.is(turns, 1, 'no turn starts after the cancel')
  t.alike(frames.at(-2)?.events, [{ type: 'completionDone', seq: 0, stopReason: 'cancelled' }])
  t.is(frames.at(-1)?.done, true)
})

test('orchestrateCompletion: a limited session’s completion keeps its place between turns', async (t) => {
  clearSessions()
  openSession('L', undefined, undefined, { maxActiveRequests: 1, maxQueuedRequests: 0 })
  t.teardown(() => clearSessions())
  let answer = () => {}
  const answered = new Promise<void>((resolve) => {
    answer = resolve
  })
  async function* client(): AsyncGenerator<Buffer> {
    await answered
    yield Buffer.from(JSON.stringify({ callId: 'call-1', result: 'sunny' }) + '\n')
    await new Promise<void>(() => {})
  }
  const reader = new ToolResultReader(client())
  t.teardown(() => reader.close())
  const registry = getRequestRegistry()
  let turns = 0
  async function* runTurn(inner: CompletionStreamRequest) {
    turns++
    // Turns bind to the completion as the handler binds them: the first takes
    // the session's place for the completion, the later ones are children.
    const turnId = `${inner.requestId}-turn-${turns}`
    const unbind =
      turns === 1
        ? registry.bindFirstTurn(turnId, 'L', held)
        : registry.bindTransportSignal(turnId, 'L', held.signal)
    try {
      await using turn = await registry.begin({
        requestId: turnId,
        sessionId: 'L',
        kind: 'completion'
      })
      void turn
    } finally {
      unbind()
    }
    yield turns === 1 ? toolTurn('call-1', 'get_weather', { city: 'Tokyo' }) : contentTurn('Sunny.')
  }
  const request = baseRequest({ requestId: 'r-1', sessionId: 'L' })
  await using held = await beginOrchestratedCompletion(request)
  const frames = collect(orchestrateCompletion(request, runTurn, registeredToolWaits(reader, held)))
  while (turns < 1) await new Promise<void>((resolve) => setTimeout(resolve, 1))

  const refused = await registry
    .begin({ requestId: 'other', sessionId: 'L', kind: 'embeddings' })
    .then(
      () => undefined,
      (error: unknown) => error
    )
  t.ok(
    refused instanceof SessionLimitExceededError,
    'another request of the session is refused while the completion waits for its tool'
  )
  t.alike(
    registry.sessionRequests('L').map((r) => [r.requestId, r.state]),
    [['r-1', 'active']],
    'the session reports the completion as its one active request'
  )

  answer()
  const done = await frames
  t.is(turns, 2, 'the second turn runs without being queued or refused')
  t.is(done.at(-1)?.done, true)
  t.absent(done.at(-1)?.stopReason, 'the completion finishes naturally')
})

test('orchestrateCompletion: a model-wide completion cancel reaches a tool wait', async (t) => {
  openTestSessions(t, 'A')
  async function* silentClient(): AsyncGenerator<Buffer> {
    await new Promise<void>(() => {})
  }
  const reader = new ToolResultReader(silentClient())
  t.teardown(() => reader.close())
  async function* runTurn() {
    yield toolTurn('call-1', 'get_weather', { city: 'Tokyo' })
  }
  const request = baseRequest({ requestId: 'r-1', sessionId: 'A' })
  await using held = await beginOrchestratedCompletion(request)
  const completion = collect(
    orchestrateCompletion(request, runTurn, registeredToolWaits(reader, held))
  )
  const registry = getRequestRegistry()
  while (!registry.get('r-1', 'A')) await new Promise<void>((resolve) => setTimeout(resolve, 1))

  t.is(registry.cancel({ modelId: 'm-1', kind: 'completion', sessionId: 'A' }), 1)
  const frames = await completion
  t.alike(frames.at(-2)?.events, [{ type: 'completionDone', seq: 0, stopReason: 'cancelled' }])
  t.is(frames.at(-1)?.done, true, 'the completion ends as cancelled')
})

test('orchestrateCompletion: runs tool_search itself and never asks the client', async (t) => {
  const deferredTool = {
    type: 'function' as const,
    name: 'create_issue',
    description: 'Open a new issue on a repository',
    deferLoading: true,
    parameters: {
      type: 'object' as const,
      properties: { title: { type: 'string' as const } },
      required: ['title']
    }
  }

  let turn = 0
  const seenHistories: CompletionStreamRequest['history'][] = []
  async function* runTurn(request: CompletionStreamRequest) {
    seenHistories.push(request.history)
    turn++
    if (turn === 1) yield toolTurn('call-1', 'tool_search', { query: 'create_issue' })
    else if (turn === 2) yield toolTurn('call-2', 'create_issue', { title: 'bug' })
    else yield contentTurn('Opened it.')
  }

  const frames = await collect(
    orchestrateCompletion(
      baseRequest({ tools: [deferredTool] }),
      runTurn,
      stubReader({ 'call-2': { url: 'https://example.invalid/1' } })
    )
  )

  const callbacks = frames.filter((frame) => frame.toolCallback)
  t.is(callbacks.length, 1, 'only the client-runnable tool is delegated')
  t.is(callbacks[0]?.toolCallback?.name, 'create_issue')

  const searchResult = seenHistories[1]?.at(-1)
  t.is(searchResult?.role, 'tool', 'the search result was appended as a tool message')
  t.ok(
    typeof searchResult?.content === 'string' &&
      searchResult.content.includes('"loaded":["create_issue"]'),
    'the next turn reads the loaded tool back from the history'
  )
  t.ok(
    frames
      .flatMap((frame) => frame.events ?? [])
      .some((event) => event.type === 'toolCall' && event.call.name === 'tool_search'),
    'the client still sees that a search happened'
  )
})

test('orchestrateCompletion: a caller-declared tool_search goes to the client when nothing defers', async (t) => {
  const ownSearch = {
    type: 'function' as const,
    name: 'tool_search',
    description: 'Search my own index',
    parameters: { type: 'object' as const, properties: { query: { type: 'string' as const } } }
  }

  let turn = 0
  async function* runTurn() {
    turn++
    if (turn === 1) yield toolTurn('call-1', 'tool_search', { query: 'docs' })
    else yield contentTurn('Found it.')
  }

  const frames = await collect(
    orchestrateCompletion(
      baseRequest({ tools: [ownSearch] }),
      runTurn,
      stubReader({ 'call-1': { hits: 1 } })
    )
  )

  const callbacks = frames.filter((frame) => frame.toolCallback)
  t.is(callbacks.length, 1, 'the call is delegated to the caller')
  t.is(callbacks[0]?.toolCallback?.name, 'tool_search')
})

test('orchestrateCompletion: tool_search applies the request toolSearch limits', async (t) => {
  const tools = Array.from({ length: 6 }, (_, index) => ({
    type: 'function' as const,
    name: `repo_tool_${index}`,
    description: 'Act on a repository',
    deferLoading: true,
    parameters: { type: 'object' as const, properties: {} }
  }))

  let turn = 0
  const seenHistories: CompletionStreamRequest['history'][] = []
  const seenToolSearch: CompletionStreamRequest['toolSearch'][] = []
  async function* runTurn(request: CompletionStreamRequest) {
    seenHistories.push(request.history)
    seenToolSearch.push(request.toolSearch)
    turn++
    if (turn === 1) yield toolTurn('call-1', 'tool_search', { query: 'repository' })
    else if (turn === 2) yield toolTurn('call-2', 'tool_search', { query: 'repository', limit: 9 })
    else yield contentTurn('Done.')
  }

  await collect(
    orchestrateCompletion(
      baseRequest({ tools, toolSearch: { defaultLimit: 1, maxLimit: 2 } }),
      runTurn,
      stubReader({})
    )
  )

  const result = (content: unknown) =>
    (
      JSON.parse(typeof content === 'string' ? content : '{}') as {
        tool_search: { loaded: string[]; already_loaded: string[] }
      }
    ).tool_search
  t.alike(result(seenHistories[1]?.at(-1)?.content).loaded, ['repo_tool_0'], 'defaultLimit applies')
  t.alike(
    result(seenHistories[2]?.at(-1)?.content),
    { query: 'repository', loaded: ['repo_tool_1'], already_loaded: ['repo_tool_0'] },
    'a larger limit is capped at maxLimit'
  )
  for (const toolSearch of seenToolSearch) {
    t.alike(toolSearch, { defaultLimit: 1, maxLimit: 2 }, 'every turn renders the same limits')
  }
})
