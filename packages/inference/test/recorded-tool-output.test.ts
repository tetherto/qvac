import test from 'brittle'
import type { CompletionEvent, NormalizerConfig, Tool, ToolDialect } from '@/schemas'
import { createCompletionNormalizer } from '@/utils/completion-normalizer'
import { classifyToolDialect, parseToolCalls } from '@/utils/tools'
import { RECORDED_TOOL_OUTPUT } from './fixtures/recorded-tool-output'

// The tool scripts/record-tool-output.js records with.
const GET_WEATHER: Tool = {
  type: 'function',
  name: 'get_weather',
  description: 'Get the current weather for a city',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: 'City name' } },
    required: ['city']
  }
}

// Markers of every supported format, as in scripts/record-tool-output.js.
const MARKUP = /<\|[a-z_]+\|?>|<[a-z_]+\|>|<｜|<\/?(?:tool_call|think)>/

// One character at a time splits every marker; the whole text is the non-streaming path.
const CHUNKS = [1, 7, Infinity]

function chunks(text: string, size: number): string[] {
  if (!Number.isFinite(size)) return [text]
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

// As the llamacpp plugin does: stream through the normalizer, then finish with
// the calls parsed from the whole text.
function replay(raw: string, dialect: ToolDialect, tools: Tool[], size: number) {
  const config: NormalizerConfig = {
    capabilities: {
      toolCalling: tools.length > 0 ? 'textParse' : 'none',
      thinkingFraming: 'thinkTags'
    },
    tools,
    captureThinking: true,
    emitRawDeltas: false,
    toolDialect: dialect
  }
  const normalizer = createCompletionNormalizer(config)
  const events: CompletionEvent[] = []
  for (const piece of chunks(raw, size)) events.push(...normalizer.push(piece))
  const { toolCalls } = parseToolCalls(raw, tools, dialect)
  events.push(
    ...normalizer.finish({ stopReason: 'eos', ...(toolCalls.length > 0 && { toolCalls }) })
  )

  const text = (type: 'contentDelta' | 'thinkingDelta') =>
    events.map((e) => (e.type === type ? e.text : '')).join('')
  return {
    content: text('contentDelta'),
    thinking: text('thinkingDelta'),
    calls: events.flatMap((e) => (e.type === 'toolCall' ? [e.call] : [])),
    errors: events.flatMap((e) => (e.type === 'toolError' ? [e.error] : []))
  }
}

const cities = (calls: Array<{ name: string; arguments: Record<string, unknown> }>) =>
  calls.map((c) => `${c.name}:${String(c.arguments['city'])}`).sort()

// Both cities, or one when the format ends the turn after a call (Harmony).
function expectParallel(
  t: { alike(a: unknown, b: unknown, m?: string): void; ok(v: unknown, m?: string): void },
  made: string[],
  parallel: boolean
) {
  if (parallel) t.alike(made, ['get_weather:Paris', 'get_weather:Tokyo'])
  else t.ok(made.length === 1 && /^get_weather:(Paris|Tokyo)$/.test(made[0]!), made.join(', '))
}

for (const recording of RECORDED_TOOL_OUTPUT) {
  const { file, architecture, dialect, raw } = recording

  test(`${file}: its GGUF architecture ${architecture} selects ${dialect}`, (t) => {
    const match = classifyToolDialect(undefined, 'model.gguf', architecture)
    t.is(match.dialect, dialect)
    t.not(match.source, 'unknown')
  })

  test(`${file}: the recorded calls parse`, (t) => {
    const one = parseToolCalls(raw.toolCall, [GET_WEATHER], dialect)
    t.alike(one.errors, [])
    t.alike(cities(one.toolCalls), ['get_weather:Paris'])

    const two = parseToolCalls(raw.parallelToolCalls, [GET_WEATHER], dialect)
    t.alike(two.errors, [])
    expectParallel(t, cities(two.toolCalls), recording.parallelCalls)
  })

  for (const size of CHUNKS) {
    const pieces = Number.isFinite(size) ? `${size}-character pieces` : 'one piece'
    test(`${file}: streamed in ${pieces}, calls are made once and no markup leaks`, (t) => {
      const one = replay(raw.toolCall, dialect, [GET_WEATHER], size)
      t.alike(one.errors, [])
      t.alike(cities(one.calls), ['get_weather:Paris'])
      t.absent(MARKUP.test(one.content), `content: ${JSON.stringify(one.content)}`)
      t.absent(MARKUP.test(one.thinking), 'reasoning')

      const two = replay(raw.parallelToolCalls, dialect, [GET_WEATHER], size)
      t.alike(two.errors, [])
      expectParallel(t, cities(two.calls), recording.parallelCalls)
      t.absent(MARKUP.test(two.content), `content: ${JSON.stringify(two.content)}`)
      t.absent(MARKUP.test(two.thinking), 'reasoning')
    })

    test(`${file}: streamed in ${pieces}, reasoning is split from the answer`, (t) => {
      const out = replay(raw.thinking, dialect, [], size)
      t.ok(/\b(no|not)\b/i.test(out.content), `answer: ${JSON.stringify(out.content)}`)
      t.absent(MARKUP.test(out.content), 'no markup in the answer')
      t.absent(MARKUP.test(out.thinking), 'no markup in reasoning')
      t.is(out.thinking.trim().length > 0, recording.reasons, 'reasoning as recorded')
      if (recording.reasons) {
        t.absent(out.content.includes(out.thinking.trim().slice(0, 40)), 'reasoning stays out')
      }
    })
  }
}

test('recordings cover inkling, harmony, pythonic and Llama 3.x on hermes', (t) => {
  const recorded = new Set(RECORDED_TOOL_OUTPUT.map((r) => r.dialect))
  for (const dialect of ['inkling', 'harmony', 'pythonic', 'hermes'] as const) {
    t.ok(recorded.has(dialect), dialect)
  }
})
