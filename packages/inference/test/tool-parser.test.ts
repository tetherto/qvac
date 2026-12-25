import test from 'brittle'
import type { Tool, ToolDialect } from '@/schemas'
import { parseToolCalls, matchToolDialectFromName } from '@/utils/tools'
import { parseHarmonyFormat } from '@/utils/tools/parsers/harmony'
import { parseQwen35Format } from '@/utils/tools/parsers/qwen35'
import { parseGemma4NativeFormat } from '@/utils/tools/parsers/gemma4native'
import { parseDsmlFormat } from '@/utils/tools/parsers/dsml'
import { parseInklingFormat } from '@/utils/tools/parsers/inkling'
import { parseGlimmerFormat } from '@/utils/tools/parsers/glimmer'
const weatherTool: Tool = {
  type: 'function',
  name: 'weather',
  description: 'Get current weather',
  parameters: {
    type: 'object',
    properties: {
      args: { type: 'array' },
      timeoutMs: { type: 'integer' }
    },
    required: ['args']
  }
}

const skillsGetTool: Tool = {
  type: 'function',
  name: 'skills_get',
  description: 'Load skill instructions',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' }
    },
    required: ['name']
  }
}

const tools: Tool[] = [weatherTool, skillsGetTool]

const getWeatherTool: Tool = {
  type: 'function',
  name: 'get_weather',
  description: 'Get current weather for a city',
  parameters: {
    type: 'object',
    properties: {
      city: { type: 'string' },
      country: { type: 'string' }
    },
    required: ['city']
  }
}

const getHoroscopeTool: Tool = {
  type: 'function',
  name: 'get_horoscope',
  description: "Get today's horoscope for an astrological sign",
  parameters: {
    type: 'object',
    properties: {
      sign: { type: 'string' }
    },
    required: ['sign']
  }
}

const pythonicTools: Tool[] = [getWeatherTool, getHoroscopeTool]

test('normal: tool_call outside think → parsed', (t) => {
  const text = `<think>
The user wants weather for Curitiba. I should call the weather skill.
</think>

<tool_call>
{"name": "weather", "arguments": {"args": ["-s", "https://wttr.in/Curitiba"], "timeoutMs": 3000}}
</tool_call>`

  const { toolCalls } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
})

test('duplicate: same tool_call inside closed think and outside → one', (t) => {
  const text = `<think>
<tool_call>
{"name": "weather", "arguments": {"args": ["-s", "https://wttr.in/Curitiba"], "timeoutMs": 3000}}
</tool_call></think>

<tool_call>
{"name": "weather", "arguments": {"args": ["-s", "https://wttr.in/Curitiba"], "timeoutMs": 3000}}
</tool_call>`

  const { toolCalls } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
})

test('think-only: tool_call only inside closed think → not parsed', (t) => {
  const text = `<think>
Let me call the weather tool.
<tool_call>
{"name": "weather", "arguments": {"args": ["London"]}}
</tool_call>
</think>`

  const { toolCalls } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 0)
})

test('Hermes frame keeps <think> text inside its JSON string argument', (t) => {
  const call =
    '<tool_call>{"name":"get_weather","arguments":{"city":"<think>keep</think>"}}</tool_call>'
  for (const dialect of ['hermes', 'glm', 'dsml'] as const) {
    for (const text of [call, `<think>reason</think>${call}`, `${call}<think>Done.</think>`]) {
      const { toolCalls, errors } = parseToolCalls(text, [getWeatherTool], dialect)
      t.alike(
        toolCalls.map((c) => c.arguments),
        [{ city: '<think>keep</think>' }],
        `${dialect}: ${text}`
      )
      t.alike(errors, [], `${dialect}: ${text}`)
    }
  }
  const planned = parseToolCalls(`<think>Plan: ${call}</think>Paris is sunny.`, [getWeatherTool])
  t.alike(planned.toolCalls, [])
})

test('bare Llama call to a tool that takes a schema is a call, an echoed definition is not', (t) => {
  const makeSchema: Tool = {
    type: 'function',
    name: 'make_schema',
    description: 'Store a JSON Schema',
    parameters: {
      type: 'object',
      properties: { type: { type: 'string' }, properties: { type: 'object' } },
      required: ['type', 'properties']
    }
  }
  const args = { type: 'object', properties: { city: { type: 'string' } } }
  const call = parseToolCalls(JSON.stringify({ name: 'make_schema', parameters: args }), [
    makeSchema,
    getWeatherTool
  ])
  t.alike(
    call.toolCalls.map((c) => [c.name, c.arguments]),
    [['make_schema', args]]
  )
  const echoed = parseToolCalls(JSON.stringify({ name: 'get_weather', parameters: args }), [
    makeSchema,
    getWeatherTool
  ])
  t.alike(echoed.toolCalls, [])
})

test('bare call beside reasoning keeps <think> text inside its string argument', (t) => {
  const call = '{"name":"get_weather","parameters":{"city":"<think>keep</think>"}}'
  for (const text of [
    `<think>reason</think>${call}`,
    `${call}<think>Done.</think>`,
    `<think>a</think>${call}\n<THINK>b</THINK>\n`,
    `${call}<think>between</think>${call}`
  ]) {
    const { toolCalls, errors } = parseToolCalls(text, [getWeatherTool])
    t.ok(toolCalls.length > 0, text)
    for (const made of toolCalls) t.alike(made.arguments, { city: '<think>keep</think>' }, text)
    t.alike(errors, [], text)
  }
})

test('bare call inside reasoning that never closes is not a call', (t) => {
  const text = '<think>{"name":"get_weather","parameters":{"city":"Paris"}}'
  const { toolCalls } = parseToolCalls(text, [getWeatherTool], 'hermes')
  t.is(toolCalls.length, 0)
})

test('bare call before reasoning that never closes is a call', (t) => {
  const text = '{"name":"get_weather","parameters":{"city":"Paris"}}<think>more'
  const { toolCalls } = parseToolCalls(text, [getWeatherTool], 'hermes')
  t.alike(
    toolCalls.map((c) => c.arguments),
    [{ city: 'Paris' }]
  )
})

test('bare JSON object whose first key is not a call key is not a call', (t) => {
  for (const text of [
    '{"index": 0, "name": "get_weather", "arguments": {"city": "Paris"}}',
    '{"type": "report", "name": "get_weather", "arguments": {"city": "Paris"}}'
  ]) {
    for (const dialect of ['hermes', 'json'] as const) {
      const { toolCalls } = parseToolCalls(text, [getWeatherTool], dialect)
      t.is(toolCalls.length, 0, `${dialect}: ${text}`)
    }
  }
})

test('two distinct tool calls outside think → both parsed', (t) => {
  const text = `<think>
Planning two calls.
</think>

<tool_call>
{"name": "skills_get", "arguments": {"name": "weather"}}
</tool_call>
<tool_call>
{"name": "weather", "arguments": {"args": ["London"]}}
</tool_call>`

  const { toolCalls } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 2)
  t.is(toolCalls[0]?.name, 'skills_get')
  t.is(toolCalls[1]?.name, 'weather')
})

test('no tools provided → empty result', (t) => {
  const text = `<tool_call>
{"name": "weather", "arguments": {"args": ["London"]}}
</tool_call>`

  const { toolCalls } = parseToolCalls(text, [])
  t.is(toolCalls.length, 0)
})

test('two same-name tools with different args → both parsed', (t) => {
  const text = `<tool_call>
{"name": "weather", "arguments": {"args": ["London"]}}
</tool_call>
<tool_call>
{"name": "weather", "arguments": {"args": ["Paris"]}}
</tool_call>`

  const { toolCalls } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 2)
})

test('matched-but-failed: malformed JSON inside Hermes frame surfaces PARSE_ERROR', (t) => {
  const text = `<tool_call>
{name: "weather", arguments: {args: ["Paris"]}}
</tool_call>`

  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

test('matched-but-failed: malformed Gemma tool_calls entry surfaces PARSE_ERROR', (t) => {
  const text = JSON.stringify({
    tool_calls: [
      { arguments: { args: ['Paris'] } },
      { name: 'weather', arguments: { args: ['London'] } }
    ]
  })

  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

// Token-limit cutoff / abort / connection drop produces an open `<tool_call>`
// with no close. parseHermesFormat now recovers the inner buffer directly
// (the JSON / generic fallbacks downstream can't, because they JSON.parse the
// whole text and the `<tool_call>` prefix makes that throw).
test('incomplete Hermes frame: open without close recovers inner JSON', (t) => {
  const text = `<tool_call>
{"name": "weather", "arguments": {"args": ["Paris"]}}`

  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
  t.alike(toolCalls[0]?.arguments, { args: ['Paris'] })
  t.is(errors.length, 0)
})

// Same path also handles a truncated close-marker tail like `</tool` from a
// mid-token cutoff — strip the partial tag, then parse the inner JSON.
test('incomplete Hermes frame: truncated close-marker tail still recovers', (t) => {
  const text = `<tool_call>
{"name": "weather", "arguments": {"args": ["Paris"]}}
</tool`

  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
  t.is(errors.length, 0)
})

// Regression guard for the fix: fully-framed payload (open + close present)
// with broken inner JSON must still surface as `matched: true` + PARSE_ERROR
// — the open-without-close fall-through must NOT weaken the matched-but-
// failed semantics for complete frames.
test('matched-but-failed: complete Hermes frame with broken JSON keeps PARSE_ERROR', (t) => {
  const text = `<tool_call>
{"name": "weather", "arguments": {"args": ["Paris"],}}
</tool_call>`

  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

test('matchToolDialectFromName: LFM names and paths → pythonic', (t) => {
  const cases: Array<[string | undefined, string]> = [
    ['LFM_2_5_1_2B_INST_Q4_K_M', '/Users/x/.qvac/models/abc_lfm-2.5-1.2b-instruct-Q4_K_M.gguf'],
    [undefined, '/Users/x/.qvac/models/23238f141f948551_LFM2-1.2B-Tool-Q4_K_M.gguf'],
    [undefined, '/cache/abc_lfm3-7b-tool.gguf'],
    [undefined, '/cache/abc_LFM-4-Instruct.gguf']
  ]

  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), 'pythonic')
  }
})

// Single negative pin: every model outside the dialect patterns (Qwen, Hermes,
// Mistral, Llama tool-calling fine-tunes, unknowns, empty paths) matches no
// name, so detection moves on to the GGUF architecture and then "hermes".
test('matchToolDialectFromName: names outside the dialect patterns match nothing', (t) => {
  const cases: Array<[string | undefined, string]> = [
    ['QWEN3_1_7B_INST_Q4', '/Users/x/.qvac/models/abc_Qwen3-1.7B-Q4_K_M.gguf'],
    [undefined, '/cache/foo_qwen3-1.7b.gguf'],
    ['Hermes-2-Pro-Mistral-7B', '/Users/x/.qvac/models/abc_Hermes-2-Pro-Mistral-7B-Q4_K_M.gguf'],
    ['MISTRAL_7B_INSTRUCT', '/Users/x/.qvac/models/abc_Mistral-7B-Instruct-v0.3-Q4_K_M.gguf'],
    [undefined, '/cache/abc_Mistral-Nemo-Instruct-2407.gguf'],
    // Llama tool-calling fine-tunes (mradermacher, nguyenthanhthuan, etc.)
    // emit OpenAI-style JSON, not pythonic, so no name pattern claims them.
    // Callers with a pythonic-emitting Llama variant should use
    // `completion({ toolDialect: "pythonic" })` to opt in.
    [
      'LLAMA_TOOL_CALLING_1B_INST_Q4_K_M',
      '/Users/x/.qvac/models/abc_Llama_3.2_1B_Intruct_Tool_Calling_V2.Q4_K_M.gguf'
    ],
    ['LLAMA_3_2_1B_INST_Q4_0', '/Users/x/.qvac/models/abc_Llama-3.2-1B-Instruct-Q4_0.gguf'],
    [undefined, '/cache/abc_Llama-3.3-70B-Instruct-Tool-Calling.gguf'],
    [undefined, ''],
    ['', ''],
    // Gemma 3 models (including 4B size variant) must not be detected as Gemma 4
    [undefined, '/cache/abc_gemma3-Q4_K_M.gguf'],
    ['GEMMA3_Q4', '/Users/x/.qvac/models/abc_gemma-3-4b-q4_k_m.gguf'],
    // Qwen3 5B and 8B sizes must not be mistaken for model versions 3.5 and 3.8
    [undefined, '/cache/abc_Qwen3-5B-Instruct-Q4_K_M.gguf'],
    ['QWEN3_5B_INST', '/Users/x/.qvac/models/abc_qwen3-5b-instruct.gguf'],
    [undefined, '/cache/abc_Qwen3-8B-Instruct-Q4_K_M.gguf'],
    ['QWEN3_8B_INST_Q4_K_M', '/Users/x/.qvac/models/abc_qwen3-8b-instruct.gguf'],
    [undefined, '/cache/abc_Qwen3-50B-Instruct-Q4_K_M.gguf'],
    ['QWEN3_50B_INST', '/Users/x/.qvac/models/abc_qwen3-50b-instruct.gguf'],
    [undefined, '/cache/abc_Qwen3-60B-Instruct-Q4_K_M.gguf'],
    ['QWEN3_60B_INST', '/Users/x/.qvac/models/abc_qwen3-60b-instruct.gguf'],
    // gemma-40b contains 'gemma-4' as a substring but the trailing '0' (digit) blocks the gemma4 lookahead
    [undefined, '/cache/abc_gemma-40b-Q4_K_M.gguf'],
    // DSML only exists from DeepSeek V3.2 onwards — older DeepSeek releases and
    // the DeepSeek-derived OCR models must not match it
    [undefined, '/cache/abc_DeepSeek-V2-Lite-Chat-Q4_K_M.gguf'],
    [undefined, '/cache/abc_DeepSeek-V3.1-Q4_K_M.gguf'],
    ['DEEPSEEK_R1_DISTILL_Q4', '/Users/x/.qvac/models/abc_deepseek-r1-distill-qwen-7b.gguf'],
    [undefined, '/cache/abc_deepseek-ocr-Q4_0.gguf']
  ]

  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), undefined, `name=${name} path=${path}`)
  }
})

// Regression: catch-all "hermes" dialect must still recover Gemma /
// bare-llamacpp JSON with nested arguments via the chain's JSON fallbacks
// (the generic regex alone stops at the first nested `}`).
test('hermes (catch-all) recovers Gemma {tool_calls:[]} with nested arguments', (t) => {
  const text = `{"tool_calls":[{"name":"weather","arguments":{"args":["Paris"]}}]}`
  const { toolCalls, errors } = parseToolCalls(text, tools, 'hermes')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
  t.alike(toolCalls[0]?.arguments, { args: ['Paris'] })
})

test('hermes (catch-all) recovers bare llamacpp {name,arguments} with nested arguments', (t) => {
  const text = `{"name":"weather","arguments":{"args":["Paris"]}}`
  const { toolCalls, errors } = parseToolCalls(text, tools, 'hermes')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
  t.alike(toolCalls[0]?.arguments, { args: ['Paris'] })
})

test('json dialect recovers Gemma {tool_calls:[]} with nested arguments', (t) => {
  const text = `{"tool_calls":[{"name":"weather","arguments":{"args":["Paris"]}}]}`
  const { toolCalls, errors } = parseToolCalls(text, tools, 'json')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
  t.alike(toolCalls[0]?.arguments, { args: ['Paris'] })
})

test('json dialect recovers bare llamacpp {name,arguments} with nested arguments', (t) => {
  const text = `{"name":"weather","arguments":{"args":["Paris"]}}`
  const { toolCalls, errors } = parseToolCalls(text, tools, 'json')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'weather')
  t.alike(toolCalls[0]?.arguments, { args: ['Paris'] })
})

// Pins why the structured-JSON fallbacks are needed: the generic regex's
// lazy `\}` matches the first nested `}` inside `arguments`.
test('parseGenericFormat alone CANNOT recover nested arguments (chain ordering matters)', (t) => {
  // Pythonic dialect skips JSON parsers, forcing the generic-only path.
  const text = `{"name":"weather","arguments":{"args":["Paris"]}}`
  const { toolCalls } = parseToolCalls(text, tools, 'pythonic')
  t.is(toolCalls.length, 0, 'generic regex fallback drops the outer brace on nested args')
})

// Real LFM2-Tool output shape — bare `[func(...), func(...)]` array.
test('pythonic: bare LFM-style multi-call → 2 calls with correct names + args', (t) => {
  const text = `[get_weather(city="Tokyo", country="JP"), get_horoscope(sign="Aquarius")]`

  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(errors.length, 0)
  t.is(toolCalls.length, 2)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Tokyo', country: 'JP' })
  t.is(toolCalls[1]?.name, 'get_horoscope')
  t.alike(toolCalls[1]?.arguments, { sign: 'Aquarius' })
})

test('pythonic: single-quoted strings supported', (t) => {
  const text = `[get_weather(city='Paris', country='FR')]`
  const { toolCalls } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 1)
  t.alike(toolCalls[0]?.arguments, { city: 'Paris', country: 'FR' })
})

test('pythonic: True/False/None coerce to true/false/null', (t) => {
  const text = `[weather(args=[True, False, None])]`
  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.alike(toolCalls[0]?.arguments.args, [true, false, null])
})

test('pythonic: nested list and dict args preserved', (t) => {
  const text = `[weather(args=[1, 2, [3, 4], {"a": 1, "b": "two"}])]`
  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.alike(toolCalls[0]?.arguments.args, [1, 2, [3, 4], { a: 1, b: 'two' }])
})

test('pythonic: numeric args (negative, float, scientific)', (t) => {
  const text = `[weather(args=[-1, 3.14, 1e3, -2.5e-2])]`
  const { toolCalls, errors } = parseToolCalls(text, tools)
  t.is(errors.length, 0)
  t.alike(toolCalls[0]?.arguments.args, [-1, 3.14, 1000, -0.025])
})

test('pythonic: wrapped call forms supported', (t) => {
  const cases = [
    `<|tool_call_start|>[get_weather(city="Paris")]<|tool_call_end|>`,
    `<|start_header_id|>tool_call<|end_header_id|>[get_weather(city="Paris")]<|eot_id|>`
  ]

  for (const text of cases) {
    const { toolCalls } = parseToolCalls(text, pythonicTools)
    t.is(toolCalls.length, 1)
    t.alike(toolCalls[0]?.arguments, { city: 'Paris' })
  }
})

test('pythonic: empty array → matched, no calls, no errors', (t) => {
  const text = `[]`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 0)
})

test('pythonic: malformed (unclosed paren) → matched + PARSE_ERROR', (t) => {
  const text = `[get_weather(city="Paris"]`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

test('pythonic: malformed (positional arg without =) → matched + PARSE_ERROR', (t) => {
  const text = `[get_weather("Paris")]`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

test('pythonic: unknown tool → matched + UNKNOWN_TOOL error', (t) => {
  const text = `[unknown_tool(x=1)]`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'UNKNOWN_TOOL')
})

test('pythonic: no array shape in text → matched=false, falls through', (t) => {
  const text = `Sorry, I can't help with that.`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 0)
})

test('pythonic: bare locator and forgiving string forms', (t) => {
  const cases: Array<[string, string]> = [
    [`[get_weather(city="Paris")]`, 'Paris'],
    [`Sure, let me check that.\n[get_weather(city="Paris")]`, 'Paris'],
    [`[get_weather(city="say \\"hi\\"")]`, 'say "hi"'],
    [`[get_weather(city=Paris)]`, 'Paris'],
    [`[get_weather(city="Paris",)]`, 'Paris']
  ]

  for (const [text, city] of cases) {
    const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
    t.is(errors.length, 0)
    t.is(toolCalls.length, 1)
    t.is(toolCalls[0]?.arguments.city, city)
  }
})

// Some Llama tool-calling fine-tunes emit JSON answers instead of Pythonic;
// the locator must not falsely match this shape.
test('pythonic: does not eat top-level JSON tool-call shapes', (t) => {
  const text = `{
  "weather": "Partly cloudy",
  "horoscope": "Today is a great day."
}`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 0)
})

// Override semantics: parseToolCalls must respect the supplied dialect, not
// re-detect from text shape. This pins the contract behind the public
// `completion({ toolDialect })` override — given a dialect, the chain only
// runs the parsers scoped to that dialect.
test('parseToolCalls(dialect=pythonic): bare Pythonic parses, JSON shapes ignored', (t) => {
  // Bare Pythonic — must parse via parsePythonicFormat.
  const pythonicText = `[get_weather(city="Lima")]`
  const pythonicResult = parseToolCalls(pythonicText, pythonicTools, 'pythonic')
  t.is(pythonicResult.toolCalls.length, 1, 'pythonic parses bare call')
  t.is(pythonicResult.toolCalls[0]?.name, 'get_weather')

  // JSON tool-call shape — must NOT match in the pythonic chain (no JSON
  // parsers are wired for "pythonic"), confirming dialect scoping is honoured.
  const jsonText = `{"name":"get_weather","arguments":{"city":"Lima"}}`
  const jsonResult = parseToolCalls(jsonText, pythonicTools, 'pythonic')
  t.is(jsonResult.toolCalls.length, 0, 'pythonic chain does not pick up JSON shape')
})

test('parseToolCalls(dialect=hermes): Hermes wrap and bare JSON both parse, Pythonic ignored', (t) => {
  // Hermes-wrapped JSON.
  const hermesText = `<tool_call>{"name":"get_weather","arguments":{"city":"Lima"}}</tool_call>`
  const hermesResult = parseToolCalls(hermesText, pythonicTools, 'hermes')
  t.is(hermesResult.toolCalls.length, 1, 'hermes parses wrapped JSON')

  // Bare JSON falls through to the JSON parsers in the hermes chain.
  const jsonText = `{"name":"get_weather","arguments":{"city":"Lima"}}`
  const jsonResult = parseToolCalls(jsonText, pythonicTools, 'hermes')
  t.is(jsonResult.toolCalls.length, 1, 'hermes chain recovers bare JSON via fallback')

  // Pythonic-only payload — must NOT match in the hermes chain.
  const pythonicText = `[get_weather(city="Lima")]`
  const pythonicResult = parseToolCalls(pythonicText, pythonicTools, 'hermes')
  t.is(pythonicResult.toolCalls.length, 0, 'hermes chain does not pick up pythonic shape')
})

// Harmony dialect — GPT-OSS native tool-call frame format.
test('parseToolCalls(dialect=harmony): single Harmony frame parses', (t) => {
  const text = `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tokyo","country":"JP"}<|call|>`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools, 'harmony')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Tokyo', country: 'JP' })
})

test('parseToolCalls(dialect=harmony): with surrounding analysis frame', (t) => {
  const text =
    `<|channel|>analysis<|message|>The user wants weather. I'll call get_weather.<|end|>` +
    `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Lima"}<|call|>`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools, 'harmony')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Lima' })
})

// `<|channel|>` alone (analysis/final frames) must not promote the parser
// to `matched: true` — only `to=functions.` is uniquely Harmony.
test('parseHarmonyFormat: <|channel|> alone (no to=functions.) returns matched: false', (t) => {
  const text = `<|channel|>analysis<|message|>thinking only<|end|>`
  const result = parseHarmonyFormat(text, pythonicTools)
  t.is(result.matched, false, 'no to=functions. → matched=false')
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 0)
})

test('parseHarmonyFormat: to=functions. without <|channel|> still matches and parses', (t) => {
  const text = `to=functions.get_weather <|constrain|>json<|message|>{"city":"Paris"}<|call|>`
  const result = parseHarmonyFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_weather')
})

test('parseToolCalls(default): analysis-only buffer falls through to fallbacks (no Harmony short-circuit)', (t) => {
  const text = `<|channel|>analysis<|message|>I should think about this.<|end|>`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 0)
  t.is(errors.length, 0)
})

// `to=functions.X` without the full `<|constrain|>json<|message|>...<|call|>`
// shape must fall through, not short-circuit the chain.
test('parseHarmonyFormat: to=functions. without complete frame returns matched: false', (t) => {
  const text = `Some preamble mentioning to=functions.get_weather without the constrain marker.`
  const result = parseHarmonyFormat(text, pythonicTools)
  t.is(result.matched, false, 'no extracted frames → matched=false')
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 0)
})

// Hyphenated names are valid per OpenAI's `[a-zA-Z0-9_-]{1,64}` and pass
// the engine's `name: z.string()` schema — must not silently drop.
test('parseHarmonyFormat: hyphenated function names parse', (t) => {
  const hyphenTool: Tool = {
    type: 'function',
    name: 'get-weather',
    description: 'Get current weather',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city']
    }
  }
  const text = `<|channel|>commentary to=functions.get-weather <|constrain|>json<|message|>{"city":"Tokyo"}<|call|>`
  const result = parseHarmonyFormat(text, [hyphenTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get-weather')
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
  t.is(result.errors.length, 0)
})

// Complete frame whose payload fails JSON.parse: matched=true (the parser
// recognised its format) but the call surfaces as a PARSE_ERROR rather than
// a silently dropped frame.
test('parseHarmonyFormat: complete frame with repairable JSON is repaired', (t) => {
  const text = `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tokyo",}<|call|>`
  const result = parseHarmonyFormat(text, pythonicTools)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseHarmonyFormat: complete frame with unrepairable JSON surfaces PARSE_ERROR', (t) => {
  const text = `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{city Tokyo<|call|>`
  const result = parseHarmonyFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseHarmonyFormat: an unclosed frame is not repaired into a call', (t) => {
  const text = `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tok`
  const result = parseHarmonyFormat(text, pythonicTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseToolCalls(default): Harmony frame in default chain still parses', (t) => {
  // Default chain (with parseHarmonyFormat first) must still pick up Harmony
  // frames so unrouted models that emit them are recovered.
  const text = `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Paris"}<|call|>`
  const { toolCalls } = parseToolCalls(text, pythonicTools)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Paris' })
})

test('matchToolDialectFromName: GPT-OSS variants → harmony', (t) => {
  const cases: Array<[string | undefined, string]> = [
    ['gpt-oss-20b', '/cache/gpt-oss-20b-Q4_K_M.gguf'],
    ['GPT_OSS_120B_INST_Q4_K_M', '/Users/x/.qvac/models/abc_gpt-oss-120b-Q4_K_M.gguf'],
    [undefined, '/cache/abc_gpt_oss_20b_q4.gguf'],
    [undefined, '/cache/abc_gpt-oss-20b.gguf'],
    ['GPTOSS-20B', '/cache/gptoss-20b.gguf']
  ]

  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), 'harmony', `name=${name} path=${path}`)
  }
})

test('matchToolDialectFromName: Qwen3.5, Qwen3.6, and Qwen3.8 variants → qwen35', (t) => {
  const cases: Array<[string | undefined, string]> = [
    [undefined, '/cache/abc_Qwen3.5-7B-Instruct-Q4_K_M.gguf'],
    ['QWEN3_5_7B_INST_Q4', '/Users/x/.qvac/models/abc_qwen3.5-7b-instruct.gguf'],
    [undefined, '/cache/abc_qwen3-5-7b.gguf'],
    // Qwen3.6 shares the same Pythonic-XML tool-call format as Qwen3.5
    [undefined, '/cache/abc_Qwen3.6-7B-Instruct-Q4_K_M.gguf'],
    ['QWEN3_6_7B_INST', '/Users/x/.qvac/models/abc_qwen3.6-7b-instruct.gguf'],
    // Qwen3.8 keeps the same format, including the Flash Next variant.
    [undefined, '/cache/abc_Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf'],
    [
      'QWEN3_8_FLASH_NEXT_177B_MULTIMODAL_UD_Q4_K_XL_SHARD',
      '/Users/x/.qvac/models/Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf'
    ],
    [undefined, '/cache/abc_qwen3-8-flash-next.gguf']
  ]

  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), 'qwen35', `name=${name} path=${path}`)
  }
})

test('matchToolDialectFromName: Gemma 4 variants → gemma4', (t) => {
  const cases: Array<[string | undefined, string]> = [
    [undefined, '/cache/abc_gemma4-9b-it-Q4_K_M.gguf'],
    ['GEMMA4_27B_IT_Q4', '/Users/x/.qvac/models/abc_gemma-4-27b-it.gguf'],
    [undefined, '/cache/abc_gemma4-27b.gguf']
  ]

  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), 'gemma4', `name=${name} path=${path}`)
  }
})

test('parseQwen35Format: single function call with parameters', (t) => {
  const text = `<tool_call>
<function=get_weather>
<parameter=city>Paris</parameter>
<parameter=unit>celsius</parameter>
</function>
</tool_call>`
  const result = parseQwen35Format(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_weather')
  t.alike(result.toolCalls[0]?.arguments, { city: 'Paris', unit: 'celsius' })
  t.is(result.errors.length, 0)
})

test('parseQwen35Format: no tool_call markers → matched=false', (t) => {
  const result = parseQwen35Format('No tool call here.', pythonicTools)
  t.is(result.matched, false)
  t.is(result.toolCalls.length, 0)
})

test('parseQwen35Format: missing function tag → PARSE_ERROR', (t) => {
  const text = `<tool_call>some plain content</tool_call>`
  const result = parseQwen35Format(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseToolCalls(dialect=qwen35): parses Qwen3.5 XML format', (t) => {
  const text = `<tool_call><function=get_weather><parameter=city>Tokyo</parameter></function></tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools, 'qwen35')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseGemma4NativeFormat: single call with string values', (t) => {
  const text = `<|tool_call>call:get_weather{city:<|"|>Paris<|"|>,country:<|"|>FR<|"|>}<tool_call|>`
  const result = parseGemma4NativeFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_weather')
  t.alike(result.toolCalls[0]?.arguments, { city: 'Paris', country: 'FR' })
  t.is(result.errors.length, 0)
})

test('parseGemma4NativeFormat: no open marker → matched=false', (t) => {
  const result = parseGemma4NativeFormat('No gemma call here.', pythonicTools)
  t.is(result.matched, false)
  t.is(result.toolCalls.length, 0)
})

test('parseGemma4NativeFormat: multiline string value is parsed correctly', (t) => {
  const text = `<|tool_call>call:get_weather{city:<|"|>line1\nline2<|"|>}<tool_call|>`
  const result = parseGemma4NativeFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.arguments?.city, 'line1\nline2')
})

test('parseToolCalls(dialect=gemma4): parses Gemma4 native format', (t) => {
  const text = `<|tool_call>call:get_weather{city:<|"|>Berlin<|"|>}<tool_call|>`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools, 'gemma4')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Berlin' })
})

// --- qwen35 coercion and error-surface tests ---

test('parseQwen35Format: integer param is coerced to number', (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' }, label: { type: 'string' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>42</parameter><parameter=label>hello</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.arguments?.count, 42)
  t.is(result.toolCalls[0]?.arguments?.label, 'hello')
})

test("parseQwen35Format: boolean param 'true' coerces to true", (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' }, flag: { type: 'boolean' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>1</parameter><parameter=flag>true</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls[0]?.arguments?.flag, true)
})

test("parseQwen35Format: boolean param 'false' coerces to false", (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' }, flag: { type: 'boolean' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>1</parameter><parameter=flag>false</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls[0]?.arguments?.flag, false)
})

// Qwen3.5/3.6/3.8 intermittently emit Python-style capitalised booleans; all casing
// variants must coerce so a valid tool call isn't silently dropped.
const boolCaseTool: Tool = {
  type: 'function',
  name: 'typed',
  description: 'typed',
  parameters: {
    type: 'object',
    properties: { count: { type: 'integer' }, flag: { type: 'boolean' } },
    required: ['count']
  }
}

for (const [literal, expected] of [
  ['True', true],
  ['False', false],
  ['TRUE', true],
  ['FALSE', false]
] as const) {
  test(`parseQwen35Format: boolean param '${literal}' coerces to ${expected}`, (t) => {
    const text = `<tool_call><function=typed><parameter=count>1</parameter><parameter=flag>${literal}</parameter></function></tool_call>`
    const result = parseQwen35Format(text, [boolCaseTool])
    t.is(result.matched, true)
    t.is(result.errors.length, 0)
    t.is(result.toolCalls.length, 1)
    t.is(result.toolCalls[0]?.arguments?.flag, expected)
  })
}

test("parseQwen35Format: boolean param 'maybe' (invalid) surfaces PARSE_ERROR", (t) => {
  const text = `<tool_call><function=typed><parameter=count>1</parameter><parameter=flag>maybe</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [boolCaseTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseQwen35Format: mixed-case boolean alongside string/number params parses fully', (t) => {
  const execTool: Tool = {
    type: 'function',
    name: 'exec',
    description: 'exec',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        background: { type: 'boolean' },
        retries: { type: 'integer' }
      },
      required: ['command']
    }
  }
  const text = `<tool_call><function=exec><parameter=background>False</parameter><parameter=command>curl -s example.com</parameter><parameter=retries>3</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [execTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.alike(result.toolCalls[0]?.arguments, {
    background: false,
    command: 'curl -s example.com',
    retries: 3
  })
})

test("parseQwen35Format: integer param 'not-a-number' surfaces PARSE_ERROR", (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>not-a-number</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test("parseQwen35Format: integer param '1.5' (non-integer) surfaces PARSE_ERROR", (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>1.5</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseQwen35Format: array param missing its closer is repaired', (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: { type: 'object', properties: { tags: { type: 'array' } } }
  }
  const text = `<tool_call><function=typed><parameter=tags>[1,2</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, { tags: [1, 2] })
})

test('parseQwen35Format: malformed array param surfaces PARSE_ERROR (no raw-string fallback)', (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' }, tags: { type: 'array' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>1</parameter><parameter=tags>not a list</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseQwen35Format: malformed object param surfaces PARSE_ERROR (no raw-string fallback)', (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' }, meta: { type: 'object' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>1</parameter><parameter=meta>{bad json</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseQwen35Format: array param is parsed from JSON', (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' }, tags: { type: 'array' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count>1</parameter><parameter=tags>["a","b","c"]</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments?.tags, ['a', 'b', 'c'])
})

test('parseQwen35Format: multiple tool calls are all parsed', (t) => {
  const text = `<tool_call><function=get_weather><parameter=city>Paris</parameter></function></tool_call>
<tool_call><function=get_horoscope><parameter=sign>Aries</parameter></function></tool_call>`
  const result = parseQwen35Format(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 2)
  t.is(result.toolCalls[0]?.name, 'get_weather')
  t.is(result.toolCalls[1]?.name, 'get_horoscope')
})

test('parseQwen35Format: unknown tool name surfaces UNKNOWN_TOOL', (t) => {
  const text = `<tool_call><function=unknown_fn><parameter=x>1</parameter></function></tool_call>`
  const result = parseQwen35Format(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'UNKNOWN_TOOL')
})

test('parseQwen35Format: missing required param surfaces VALIDATION_ERROR', (t) => {
  const text = `<tool_call><function=get_weather><parameter=country>FR</parameter></function></tool_call>`
  const result = parseQwen35Format(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'VALIDATION_ERROR')
})

test('parseToolCalls(dialect=qwen35): JSON inside tool_call falls through to hermes parser', (t) => {
  const text = `<tool_call>
{"name": "get_weather", "arguments": {"city": "Seoul"}}
</tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools, 'qwen35')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Seoul' })
})

test('parseToolCalls(dialect=qwen35): recovers function-equals JSON hybrid', (t) => {
  const webfetchTool: Tool = {
    type: 'function',
    name: 'webfetch',
    description: 'Fetch a URL',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        format: { type: 'string' }
      },
      required: ['url']
    }
  }
  const text = `<tool_call>
{"function=webfetch","arguments":{"url":"https://docs.opencode.ai","format":"markdown"}}
</tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, [webfetchTool], 'qwen35')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'webfetch')
  t.alike(toolCalls[0]?.arguments, {
    url: 'https://docs.opencode.ai',
    format: 'markdown'
  })
})

// --- gemma4 structural and error-surface tests ---

test('parseGemma4NativeFormat: bare numeric arg is parsed as number', (t) => {
  const numTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] }
  }
  const text = `<|tool_call>call:typed{count:7}<tool_call|>`
  const result = parseGemma4NativeFormat(text, [numTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls[0]?.arguments?.count, 7)
})

test('parseGemma4NativeFormat: bare boolean arg is parsed as boolean', (t) => {
  const boolTool: Tool = {
    type: 'function',
    name: 'toggle',
    description: 'toggle',
    parameters: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled']
    }
  }
  const text = `<|tool_call>call:toggle{enabled:true}<tool_call|>`
  const result = parseGemma4NativeFormat(text, [boolTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls[0]?.arguments?.enabled, true)
})

test('parseGemma4NativeFormat: nested object arg is parsed correctly', (t) => {
  const searchTool: Tool = {
    type: 'function',
    name: 'search',
    description: 'search',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, filters: { type: 'object' } },
      required: ['query']
    }
  }
  const text = `<|tool_call>call:search{query:<|"|>test<|"|>,filters:{active:true,limit:10}}<tool_call|>`
  const result = parseGemma4NativeFormat(text, [searchTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments?.filters, { active: true, limit: 10 })
  t.is(result.toolCalls[0]?.arguments?.query, 'test')
})

test('parseGemma4NativeFormat: nested array arg is parsed correctly', (t) => {
  const arrayTool: Tool = {
    type: 'function',
    name: 'get_weather',
    description: 'weather',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' }, ids: { type: 'array' } },
      required: ['city']
    }
  }
  const text = `<|tool_call>call:get_weather{city:<|"|>Paris<|"|>,ids:[1,2,3]}<tool_call|>`
  const result = parseGemma4NativeFormat(text, [arrayTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments?.ids, [1, 2, 3])
})

test('parseGemma4NativeFormat: tab char in string value round-trips correctly', (t) => {
  const text = `<|tool_call>call:get_weather{city:<|"|>col1\tcol2<|"|>}<tool_call|>`
  const result = parseGemma4NativeFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls[0]?.arguments?.city, 'col1\tcol2')
})

test('parseGemma4NativeFormat: CR char in string value round-trips correctly', (t) => {
  const text = `<|tool_call>call:get_weather{city:<|"|>line1\rline2<|"|>}<tool_call|>`
  const result = parseGemma4NativeFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls[0]?.arguments?.city, 'line1\rline2')
})

test('parseGemma4NativeFormat: multiple tool calls are all parsed', (t) => {
  const text = `<|tool_call>call:get_weather{city:<|"|>London<|"|>}<tool_call|>
<|tool_call>call:get_horoscope{sign:<|"|>Leo<|"|>}<tool_call|>`
  const result = parseGemma4NativeFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 2)
  t.is(result.toolCalls[0]?.name, 'get_weather')
  t.is(result.toolCalls[1]?.name, 'get_horoscope')
})

test('parseGemma4NativeFormat: unknown tool name surfaces UNKNOWN_TOOL', (t) => {
  const text = `<|tool_call>call:unknown_fn{x:<|"|>y<|"|>}<tool_call|>`
  const result = parseGemma4NativeFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'UNKNOWN_TOOL')
})

test('parseGemma4NativeFormat: malformed args (trailing comma) surface PARSE_ERROR', (t) => {
  const text = `<|tool_call>call:get_weather{city:<|"|>Paris<|"|>,}<tool_call|>`
  const result = parseGemma4NativeFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseQwen35Format: empty integer param surfaces PARSE_ERROR (not 0)', (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count']
    }
  }
  const text = `<tool_call><function=typed><parameter=count></parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseQwen35Format: whitespace-only number param surfaces PARSE_ERROR (not 0)', (t) => {
  const typedTool: Tool = {
    type: 'function',
    name: 'typed',
    description: 'typed',
    parameters: {
      type: 'object',
      properties: { score: { type: 'number' } },
      required: ['score']
    }
  }
  const text = `<tool_call><function=typed><parameter=score>   </parameter></function></tool_call>`
  const result = parseQwen35Format(text, [typedTool])
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseGemma4NativeFormat: hyphenated tool name parses correctly', (t) => {
  const hyphenTool: Tool = {
    type: 'function',
    name: 'get-weather',
    description: 'Get current weather',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city']
    }
  }
  const text = `<|tool_call>call:get-weather{city:<|"|>Tokyo<|"|>}<tool_call|>`
  const result = parseGemma4NativeFormat(text, [hyphenTool])
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get-weather')
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseToolCalls(default): Qwen3.5 XML format is recovered without explicit dialect', (t) => {
  const text = `<tool_call><function=get_weather><parameter=city>Berlin</parameter></function></tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, pythonicTools)
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Berlin' })
})

// --- DeepSeek DSML (V3.2 / V4) ---

const searchTool: Tool = {
  type: 'function',
  name: 'search',
  description: 'Search a corpus',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      limit: { type: 'integer' },
      recent: { type: 'boolean' },
      filters: { type: 'array' },
      score: { type: 'number' },
      meta: { type: 'object' }
    },
    required: ['query']
  }
}

const dsmlTools: Tool[] = [getWeatherTool, getHoroscopeTool, searchTool]

test('parseDsmlFormat: single invoke with a string parameter', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather">
<｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_weather')
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseDsmlFormat: multiple invokes in one block', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather">
<｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter>
<｜DSML｜parameter name="country" string="true">JP</｜DSML｜parameter>
</｜DSML｜invoke>
<｜DSML｜invoke name="get_horoscope">
<｜DSML｜parameter name="sign" string="true">Aquarius</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 2)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo', country: 'JP' })
  t.is(result.toolCalls[1]?.name, 'get_horoscope')
  t.alike(result.toolCalls[1]?.arguments, { sign: 'Aquarius' })
})

test('parseDsmlFormat: multiple tool_calls blocks', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>
then<｜DSML｜tool_calls><｜DSML｜invoke name="get_horoscope"><｜DSML｜parameter name="sign" string="true">Leo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 2)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
  t.alike(result.toolCalls[1]?.arguments, { sign: 'Leo' })
})

test('parseDsmlFormat: string="false" parameters are JSON-decoded', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="search">
<｜DSML｜parameter name="query" string="true">tokyo weather</｜DSML｜parameter>
<｜DSML｜parameter name="limit" string="false">5</｜DSML｜parameter>
<｜DSML｜parameter name="recent" string="false">true</｜DSML｜parameter>
<｜DSML｜parameter name="filters" string="false">["news", "blogs"]</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, {
    query: 'tokyo weather',
    limit: 5,
    recent: true,
    filters: ['news', 'blogs']
  })
})

test('parseDsmlFormat: string="true" is honoured over the declared parameter type', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="search"><｜DSML｜parameter name="query" string="true">tokyo</｜DSML｜parameter><｜DSML｜parameter name="limit" string="true">5</｜DSML｜parameter><｜DSML｜parameter name="recent" string="true">true</｜DSML｜parameter><｜DSML｜parameter name="score" string="true">1.5</｜DSML｜parameter><｜DSML｜parameter name="filters" string="true">["news"]</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, {
    query: 'tokyo',
    limit: '5',
    recent: 'true',
    score: '1.5',
    filters: '["news"]'
  })
})

test('parseDsmlFormat: missing string attribute falls back to the declared type', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="search"><｜DSML｜parameter name="query">tokyo</｜DSML｜parameter><｜DSML｜parameter name="limit">5</｜DSML｜parameter><｜DSML｜parameter name="recent">true</｜DSML｜parameter><｜DSML｜parameter name="score">1.5</｜DSML｜parameter><｜DSML｜parameter name="filters">["news"]</｜DSML｜parameter><｜DSML｜parameter name="meta">{"lang":"en"}</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, {
    query: 'tokyo',
    limit: 5,
    recent: true,
    score: 1.5,
    filters: ['news'],
    meta: { lang: 'en' }
  })
})

test('parseDsmlFormat: string="false" on a declared-string parameter hard-fails the call', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="search"><｜DSML｜parameter name="query" string="false">tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: a repeated parameter name keeps the last value', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter><｜DSML｜parameter name="city" string="true">Osaka</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Osaka' })
})

test('parseDsmlFormat: an empty string parameter value is kept as an empty string', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true"></｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, { city: '' })
})

test('parseDsmlFormat: an empty name attribute is treated as missing', (t) => {
  const invoke = `<｜DSML｜tool_calls><｜DSML｜invoke name=""><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const invokeResult = parseDsmlFormat(invoke, dsmlTools)
  t.is(invokeResult.toolCalls.length, 0)
  t.is(invokeResult.errors[0]?.code, 'PARSE_ERROR')

  const param = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const paramResult = parseDsmlFormat(param, dsmlTools)
  t.is(paramResult.toolCalls.length, 0)
  t.is(paramResult.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: parameters and close tags outside an invoke are ignored', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜parameter name="city" string="true">Osaka</｜DSML｜parameter><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseDsmlFormat: a mismatched wrapper close tag does not affect the invokes', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseDsmlFormat: a nested invoke yields the inner call and reports the outer as unclosed', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather">
<｜DSML｜invoke name="get_horoscope">
<｜DSML｜parameter name="sign" string="true">Leo</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_horoscope')
  t.alike(result.toolCalls[0]?.arguments, { sign: 'Leo' })
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: interleaved invokes attribute each parameter to the opener above it', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter><｜DSML｜invoke name="get_horoscope"><｜DSML｜parameter name="sign" string="true">Leo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_horoscope')
  t.alike(
    result.toolCalls[0]?.arguments,
    { sign: 'Leo' },
    'the city parameter stays with the outer'
  )
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: a tab or a carriage return separates a tag from its attributes', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke\tname="get_weather"><｜DSML｜parameter\rname="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseDsmlFormat: an invoke tag without a separator before its attributes is not an invoke', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invokename="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: a parameter tag without a separator before its attributes is not a parameter', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parametername="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'VALIDATION_ERROR')
})

test('parseDsmlFormat: a run of unclosed invokes is reported without a quadratic scan', (t) => {
  const count = 20000
  const text = `<｜DSML｜tool_calls>${'<｜DSML｜invoke name="get_weather">x'.repeat(count)}`
  const started = Date.now()
  const result = parseDsmlFormat(text, dsmlTools)
  const elapsed = Date.now() - started
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, count)
  t.ok(elapsed < 1000, `parsed ${count} unclosed invokes in ${elapsed}ms`)
})

test('parseDsmlFormat: a value that does not fit the declared type surfaces PARSE_ERROR', (t) => {
  for (const value of ['five', '1.5']) {
    const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="search"><｜DSML｜parameter name="query">tokyo</｜DSML｜parameter><｜DSML｜parameter name="limit">${value}</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
    const result = parseDsmlFormat(text, dsmlTools)
    t.is(result.toolCalls.length, 0, `limit=${value}`)
    t.is(result.errors.length, 1, `limit=${value}`)
    t.is(result.errors[0]?.code, 'PARSE_ERROR', `limit=${value}`)
  }
})

test('parseDsmlFormat: V3.2 function_calls block name', (t) => {
  const text = `<｜DSML｜function_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Osaka</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Osaka' })
})

test('parseDsmlFormat: multiline string parameter keeps its line breaks', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">line1
line2</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls[0]?.arguments?.city, 'line1\nline2')
})

test('parseDsmlFormat: invoke is recovered from an unterminated block', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather">
<｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter>
</｜DSML｜invoke>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseDsmlFormat: a truncated invoke does not absorb the next invoke', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather">
<｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter>
<｜DSML｜invoke name="get_horoscope">
<｜DSML｜parameter name="sign" string="true">Leo</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_horoscope')
  t.alike(result.toolCalls[0]?.arguments, { sign: 'Leo' })
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: a trailing truncated block keeps its complete invoke', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>
<｜DSML｜tool_calls><｜DSML｜invoke name="get_horoscope"><｜DSML｜parameter name="sign" string="true">Leo</｜DSML｜parameter></｜DSML｜invoke>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 2)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
  t.alike(result.toolCalls[1]?.arguments, { sign: 'Leo' })
})

test('parseDsmlFormat: plain text does not match', (t) => {
  const result = parseDsmlFormat('The weather in Tokyo is sunny.', dsmlTools)
  t.is(result.matched, false)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 0)
})

test('parseDsmlFormat: block without an invoke surfaces PARSE_ERROR', (t) => {
  const text = `<｜DSML｜tool_calls>get_weather(Tokyo)</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: invoke without a name attribute surfaces PARSE_ERROR', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: attributes merely ending in name or string are ignored', (t) => {
  const unnamed = `<｜DSML｜tool_calls><｜DSML｜invoke xname="get_weather"><｜DSML｜parameter yname="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const unnamedResult = parseDsmlFormat(unnamed, dsmlTools)
  t.is(unnamedResult.toolCalls.length, 0)
  t.is(unnamedResult.errors.length, 1)
  t.is(unnamedResult.errors[0]?.code, 'PARSE_ERROR')

  const lookalike = `<｜DSML｜tool_calls><｜DSML｜invoke name="search"><｜DSML｜parameter name="query" xstring="false">tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const lookalikeResult = parseDsmlFormat(lookalike, dsmlTools)
  t.is(lookalikeResult.errors.length, 0)
  t.alike(lookalikeResult.toolCalls[0]?.arguments, { query: 'tokyo' })
})

test('parseDsmlFormat: malformed string="false" payload surfaces PARSE_ERROR', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="search"><｜DSML｜parameter name="query" string="true">tokyo</｜DSML｜parameter><｜DSML｜parameter name="limit" string="false">five</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseDsmlFormat: unknown tool surfaces UNKNOWN_TOOL', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="launch_rocket"><｜DSML｜parameter name="pad" string="true">39A</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'UNKNOWN_TOOL')
})

test('parseDsmlFormat: missing required parameter surfaces VALIDATION_ERROR', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="country" string="true">JP</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'VALIDATION_ERROR')
})

test('parseDsmlFormat: valid invoke survives a malformed sibling', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke>
<｜DSML｜invoke name="launch_rocket"><｜DSML｜parameter name="pad" string="true">39A</｜DSML｜parameter></｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, dsmlTools)
  t.is(result.toolCalls.length, 1)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
  t.is(result.errors.length, 1)
  t.is(result.errors[0]?.code, 'UNKNOWN_TOOL')
})

test('parseToolCalls(dialect=dsml): parses DSML tool calls', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseToolCalls(dialect=dsml): reasoning before the block is stripped', (t) => {
  const text = `<think>The user wants the weather, I should call get_weather.</think>
<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.alike(toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseToolCalls(dialect=dsml): falls back to hermes JSON', (t) => {
  const text = `<tool_call>{"name": "get_weather", "arguments": {"city": "Seoul"}}</tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.alike(toolCalls[0]?.arguments, { city: 'Seoul' })
})

test('parseToolCalls(dialect=dsml): DSML opener without an invoke falls through to hermes', (t) => {
  const text = `<｜DSML｜tool_calls>
<tool_call>{"name":"get_weather","arguments":{"city":"Tokyo"}}</tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseToolCalls(dialect=dsml): an unusable DSML invoke still lets the hermes fallback run', (t) => {
  const text = `<｜DSML｜invoke>
<tool_call>{"name":"get_weather","arguments":{"city":"Tokyo"}}</tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseToolCalls(dialect=dsml): a truncated DSML invoke does not swallow a following JSON call', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather">
<tool_call>{"name":"get_weather","arguments":{"city":"Osaka"}}</tool_call>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.alike(toolCalls[0]?.arguments, { city: 'Osaka' })
})

test('parseToolCalls(dialect=dsml): a JSON parameter value does not trigger the fallback', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="launch_rocket"><｜DSML｜parameter name="meta" string="false">{"name": "falcon"}</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'UNKNOWN_TOOL')
})

test('parseToolCalls(dialect=dsml): malformed DSML still surfaces PARSE_ERROR', (t) => {
  const text = `<｜DSML｜tool_calls>get_weather(Tokyo)</｜DSML｜tool_calls>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

test('parseToolCalls(default): DSML is recovered without explicit dialect', (t) => {
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Berlin</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools)
  t.is(errors.length, 0)
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'get_weather')
  t.alike(toolCalls[0]?.arguments, { city: 'Berlin' })
})

test('matchToolDialectFromName: DeepSeek V3.2 / V4 variants → dsml', (t) => {
  const cases: Array<[string | undefined, string]> = [
    [undefined, '/cache/abc_DeepSeek-V4-Flash-0731-UD-IQ2_M-00001-of-00003.gguf'],
    ['DEEPSEEK_V4_FLASH_UD_IQ2_M', '/Users/x/.qvac/models/abc_deepseek-v4-flash.gguf'],
    [undefined, '/cache/abc_deepseek_v4_pro-Q4_K_M.gguf'],
    [undefined, '/cache/abc_DeepSeek-V3.2-Exp-Q4_K_M.gguf'],
    [undefined, '/cache/abc_deepseek-v3-2-exp.gguf']
  ]

  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), 'dsml', `name=${name} path=${path}`)
  }
})

test('matchToolDialectFromName: DeepSeek sizes and quants are not DSML versions', (t) => {
  const cases: Array<[string | undefined, string]> = [
    [undefined, '/cache/abc_deepseek-32b-instruct-Q4_K_M.gguf'],
    ['DEEPSEEK_32B_INSTRUCT', '/Users/x/.qvac/models/abc_deepseek-32b-instruct.gguf'],
    [undefined, '/cache/abc_deepseek-4bit.gguf']
  ]

  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), undefined, `name=${name} path=${path}`)
  }
})

// --- nullable and union parameter types ---

const nullableTool: Tool = {
  type: 'function',
  name: 'search',
  description: 'search',
  parameters: {
    type: 'object',
    properties: {
      limit: { type: ['integer', 'null'] },
      offset: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
      filter: { type: 'object', properties: { tag: { type: 'string' } } }
    }
  }
}

test('parseQwen35Format: nullable and anyOf types coerce to their non-null member', (t) => {
  const text = `<tool_call><function=search><parameter=limit>7</parameter><parameter=offset>null</parameter><parameter=filter>{"tag":"a"}</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [nullableTool])
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, { limit: 7, offset: null, filter: { tag: 'a' } })
})

test('parseDsmlFormat: nullable and anyOf types coerce to their non-null member', (t) => {
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="search">
<｜DSML｜parameter name="limit">null</｜DSML｜parameter>
<｜DSML｜parameter name="offset">3</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const result = parseDsmlFormat(text, [nullableTool])
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, { limit: null, offset: 3 })
})

// Unions try each branch in declaration order with `string` last.
const unionCases: Array<[string, Record<string, unknown>, string, unknown]> = [
  [
    'anyOf [integer, string] with text',
    { anyOf: [{ type: 'integer' }, { type: 'string' }] },
    'abc',
    'abc'
  ],
  [
    'anyOf [integer, string] with a number',
    { anyOf: [{ type: 'integer' }, { type: 'string' }] },
    '42',
    42
  ],
  ["type ['string', 'object'] with JSON", { type: ['string', 'object'] }, '{"a":1}', { a: 1 }],
  ["type ['string', 'object'] with text", { type: ['string', 'object'] }, 'hello', 'hello'],
  [
    'oneOf [boolean, integer] with a boolean',
    { oneOf: [{ type: 'boolean' }, { type: 'integer' }] },
    'true',
    true
  ],
  [
    'oneOf [boolean, integer] with a number',
    { oneOf: [{ type: 'boolean' }, { type: 'integer' }] },
    '7',
    7
  ],
  [
    'enum-only branch beside integer',
    { anyOf: [{ enum: ['auto', 'off'] }, { type: 'integer' }] },
    'auto',
    'auto'
  ],
  [
    'enum-only branch beside integer with a number',
    { anyOf: [{ enum: ['auto', 'off'] }, { type: 'integer' }] },
    '3',
    3
  ],
  ["type ['object', 'array'] with an array", { type: ['object', 'array'] }, '[1,2]', [1, 2]]
]

function unionTool(schema: Record<string, unknown>): Tool {
  return {
    type: 'function',
    name: 'pick',
    description: 'pick',
    parameters: { type: 'object', properties: { v: schema } }
  }
}

for (const [label, schema, raw, expected] of unionCases) {
  test(`union coercion (qwen35): ${label}`, (t) => {
    const text = `<tool_call><function=pick><parameter=v>${raw}</parameter></function></tool_call>`
    const result = parseQwen35Format(text, [unionTool(schema)])
    t.is(result.errors.length, 0)
    t.alike(result.toolCalls[0]?.arguments, { v: expected })
  })

  test(`union coercion (dsml): ${label}`, (t) => {
    const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="pick">
<｜DSML｜parameter name="v">${raw}</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜tool_calls>`
    const result = parseDsmlFormat(text, [unionTool(schema)])
    t.is(result.errors.length, 0)
    t.alike(result.toolCalls[0]?.arguments, { v: expected })
  })
}

test('union coercion: no branch accepts the value → PARSE_ERROR', (t) => {
  const tool = unionTool({ anyOf: [{ type: 'integer' }, { type: 'boolean' }] })
  const text = `<tool_call><function=pick><parameter=v>abc</parameter></function></tool_call>`
  const result = parseQwen35Format(text, [tool])
  t.is(result.toolCalls.length, 0)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

// --- inkling ---

function inklingCall(name: string, args: Record<string, unknown>) {
  return `<|message_model|>${name}<|content_invoke_tool_json|>${JSON.stringify({ name, args })}<|end_message|>`
}

test('matchToolDialectFromName: Inkling variants → inkling', (t) => {
  const cases: Array<[string | undefined, string]> = [
    ['INKLING2_MINI_26B_A3B_MULTIMODAL_UD_Q4_K_M', '/cache/abc_Inkling-2-Mini-UD-Q4_K_M.gguf'],
    [undefined, '/cache/abc_Inkling-2-Mini-UD-Q2_K_XL.gguf']
  ]
  for (const [name, path] of cases) {
    t.is(matchToolDialectFromName(name, path), 'inkling', `name=${name} path=${path}`)
  }
})

test('parseInklingFormat: reasoning, an answer block and a call', (t) => {
  const text =
    '<|message_model|><|content_thinking|>Need the weather.<|end_message|>' +
    '<|message_model|><|content_text|>Checking.<|end_message|>' +
    inklingCall('get_weather', { city: 'Tokyo' })
  const result = parseInklingFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.errors.length, 0)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]?.name, 'get_weather')
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

test('parseInklingFormat: parallel calls in order', (t) => {
  const text =
    inklingCall('get_weather', { city: 'Tokyo' }) + inklingCall('get_weather', { city: 'Paris' })
  const result = parseInklingFormat(text, pythonicTools)
  t.alike(
    result.toolCalls.map((c) => c.arguments),
    [{ city: 'Tokyo' }, { city: 'Paris' }]
  )
})

test('parseInklingFormat: a call quoted inside reasoning is not made', (t) => {
  const text =
    '<|message_model|><|content_thinking|>I could emit <|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"X"}}<|end_message|>' +
    '<|message_model|><|content_text|>No call.<|end_message|>'
  const result = parseInklingFormat(text, pythonicTools)
  t.is(result.matched, false)
})

test('parseInklingFormat: a call inside an answer block is not made', (t) => {
  const text =
    '<|message_model|><|content_text|>Use <|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"X"}}<|end_message|>'
  t.is(parseInklingFormat(text, pythonicTools).matched, false)
  t.alike(
    parseInklingFormat(
      text + inklingCall('get_weather', { city: 'Rome' }),
      pythonicTools
    ).toolCalls.map((c) => c.arguments),
    [{ city: 'Rome' }]
  )
})

test('parseInklingFormat: Inkling markup inside a JSON string stays in the argument', (t) => {
  const result = parseInklingFormat(
    inklingCall('get_weather', { city: '<|content_text|>Rome' }),
    pythonicTools
  )
  t.is(result.errors.length, 0)
  t.alike(
    result.toolCalls.map((c) => c.arguments),
    [{ city: '<|content_text|>Rome' }]
  )
})

test('parseInklingFormat: real Inkling 2 Mini output with parallel calls', (t) => {
  const text =
    '<|message_model|><|content_thinking|>The user asks for weather in Tokyo and Paris. Need get_weather for both. Parallel independent calls. Then answer.<|end_message|>' +
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Tokyo"}}<|end_message|>' +
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Paris"}}<|end_message|>'
  const result = parseInklingFormat(text, pythonicTools)
  t.is(result.errors.length, 0)
  t.alike(
    result.toolCalls.map((c) => [c.name, c.arguments]),
    [
      ['get_weather', { city: 'Tokyo' }],
      ['get_weather', { city: 'Paris' }]
    ]
  )
})

test('parseInklingFormat: header name is used when the payload has none', (t) => {
  const text =
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"args":{"city":"Rome"}}<|end_message|>'
  const result = parseInklingFormat(text, pythonicTools)
  t.is(result.toolCalls[0]?.name, 'get_weather')
  t.alike(result.toolCalls[0]?.arguments, { city: 'Rome' })
})

test('parseInklingFormat: a call quoted with its header inside a block is made', (t) => {
  const text =
    '<|message_model|><|content_thinking|>I could emit ' + inklingCall('get_weather', { city: 'X' })
  t.alike(
    parseInklingFormat(text, pythonicTools).toolCalls.map((c) => c.arguments),
    [{ city: 'X' }]
  )
})

test('parseInklingFormat: a call after a block left open is made', (t) => {
  for (const block of ['<|content_text|>Let me look.', '<|content_thinking|>Need the weather.']) {
    const text = '<|message_model|>' + block + inklingCall('get_weather', { city: 'Lima' })
    const result = parseInklingFormat(text, pythonicTools)
    t.alike(
      result.toolCalls.map((c) => c.arguments),
      [{ city: 'Lima' }],
      block
    )
  }
})

test('parseInklingFormat: malformed payload → PARSE_ERROR', (t) => {
  const text =
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":'
  const result = parseInklingFormat(text, pythonicTools)
  t.is(result.matched, true)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseToolCalls: inkling dialect and the default chain both parse Inkling', (t) => {
  const text = inklingCall('get_weather', { city: 'Lima' })
  for (const dialect of ['inkling', undefined] as const) {
    const { toolCalls, errors } = parseToolCalls(text, pythonicTools, dialect)
    t.is(errors.length, 0, `dialect=${dialect}`)
    t.alike(toolCalls[0]?.arguments, { city: 'Lima' }, `dialect=${dialect}`)
  }
})

test('parseInklingFormat: args written as a JSON string are decoded', (t) => {
  const text =
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":"{\\"city\\":\\"Tokyo\\"}"}<|end_message|>'
  const result = parseInklingFormat(text, pythonicTools)
  t.is(result.errors.length, 0)
  t.alike(result.toolCalls[0]?.arguments, { city: 'Tokyo' })
})

// --- GLM 4.5+ key/value calls ---

const glmTool: Tool = {
  type: 'function',
  name: 'book',
  description: 'Book a table',
  parameters: {
    type: 'object',
    properties: {
      place: { type: 'string' },
      guests: { type: 'integer' },
      outdoor: { type: 'boolean' },
      dishes: { type: 'array' },
      when: { type: 'object' },
      note: { type: ['string', 'null'] },
      code: { type: 'string' }
    },
    required: ['place']
  }
}

const glmTools: Tool[] = [getWeatherTool, glmTool]

// As the GLM-5.3 template writes a call: strings as they are, other values as JSON.
function glmCall(name: string, args: Record<string, unknown>) {
  const pairs = Object.entries(args)
    .map(
      ([k, v]) =>
        `<arg_key>${k}</arg_key><arg_value>${typeof v === 'string' ? v : JSON.stringify(v)}</arg_value>`
    )
    .join('')
  return `<tool_call>${name}${pairs}</tool_call>`
}

test('parseToolCalls(dialect=glm): types each value by the tool schema', (t) => {
  const args = {
    place: 'Café "Le Nord"',
    guests: 4,
    outdoor: true,
    dishes: ['soup', 'bread'],
    when: { day: 'Friday', hour: 20 },
    note: null,
    code: '0042'
  }
  const { toolCalls, errors } = parseToolCalls(glmCall('book', args), glmTools, 'glm')
  t.alike(errors, [])
  t.is(toolCalls.length, 1)
  t.is(toolCalls[0]?.name, 'book')
  t.alike(toolCalls[0]?.arguments, args)
})

test('parseToolCalls(dialect=glm): broken JSON in an array or object value is repaired', (t) => {
  const text =
    '<tool_call>book<arg_key>place</arg_key><arg_value>Le Nord</arg_value>' +
    '<arg_key>dishes</arg_key><arg_value>["soup", "bread",]</arg_value>' +
    "<arg_key>when</arg_key><arg_value>{'day': 'Friday'}</arg_value></tool_call>"
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, {
    place: 'Le Nord',
    dishes: ['soup', 'bread'],
    when: { day: 'Friday' }
  })
})

test('parseToolCalls: a broken bare call opening with an id is a failed call', (t) => {
  const text = '{"id": "c1", "name": "get_weather", "parameters": {"city": "Paris",}}'
  const { toolCalls, errors } = parseToolCalls(text, [getWeatherTool], 'hermes')
  t.alike(toolCalls, [])
  t.is(errors.length, 1)
})

test('parseToolCalls(dialect=glm): parallel calls after reasoning', (t) => {
  const text =
    '<think>Two cities, two calls.</think>' +
    glmCall('get_weather', { city: 'Tokyo' }) +
    '\n' +
    glmCall('get_weather', { city: 'Paris', country: 'FR' })
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(
    toolCalls.map((c) => c.arguments),
    [{ city: 'Tokyo' }, { city: 'Paris', country: 'FR' }]
  )
})

test('parseToolCalls(dialect=glm): a frame left open ends at the next one', (t) => {
  const text =
    '<tool_call>get_weather<arg_key>city</arg_key>' + glmCall('get_weather', { city: 'Rome' })
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(
    toolCalls.map((c) => c.arguments),
    [{ city: 'Rome' }]
  )
  t.is(errors.length, 1)
})

test('parseToolCalls(dialect=glm): many calls without arguments parse in linear time', (t) => {
  const ping: Tool = {
    type: 'function',
    name: 'ping',
    description: 'ping',
    parameters: { type: 'object', properties: {} }
  }
  const text = '<tool_call>ping</tool_call>'.repeat(40_000)
  const started = Date.now()
  const { toolCalls } = parseToolCalls(text, [ping], 'glm')
  t.ok(Date.now() - started < 1000, 'linear in the answer length')
  t.is(toolCalls.length, 40_000)
})

test('bare JSON object opening with id: the key after it decides', (t) => {
  const tools = [getWeatherTool]
  const call =
    '{"id": "call_1", "type": "function", "name": "get_weather", "arguments": {"city": "Paris"}}'
  t.is(parseToolCalls(call, tools, 'hermes').toolCalls.length, 1)
  t.is(
    parseToolCalls(
      '{"id": 42, "name": "get_weather", "arguments": {"city": "Paris"}}',
      tools,
      'hermes'
    ).toolCalls.length,
    1
  )
  t.is(
    parseToolCalls(
      '{"id": 42, "title": "x", "name": "get_weather", "arguments": {}}',
      tools,
      'hermes'
    ).toolCalls.length,
    0
  )
})

test('tagged argument values keep <think> text; calls inside reasoning are not made', (t) => {
  const msg = '<think>keep</think>'
  const calls: Array<[ToolDialect, string]> = [
    ['glm', glmCall('get_weather', { city: msg })],
    [
      'qwen35',
      `<tool_call>\n<function=get_weather>\n<parameter=city>${msg}</parameter>\n</function>\n</tool_call>`
    ],
    [
      'dsml',
      `<｜DSML｜ calls>\n<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="true">${msg}</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>`
    ]
  ]
  for (const [dialect, call] of calls) {
    for (const text of [call, `<think>reason</think>${call}`, `${call}<think>Done.</think>`]) {
      const { toolCalls, errors } = parseToolCalls(text, glmTools, dialect)
      t.alike(errors, [], `${dialect}: ${text}`)
      t.alike(
        toolCalls.map((c) => c.arguments),
        [{ city: msg }],
        `${dialect}: ${text}`
      )
    }
    const planned = parseToolCalls(`<think>Plan: ${call}</think>Paris is sunny.`, glmTools, dialect)
    t.alike(planned.toolCalls, [], dialect)
  }
})

test('GLM call without arguments to a namespaced tool, under the hermes dialect', (t) => {
  const tool: Tool = {
    type: 'function',
    name: 'fs:list',
    description: 'List files',
    parameters: { type: 'object', properties: {} }
  }
  for (const dialect of ['hermes', undefined] as const) {
    const { toolCalls, errors } = parseToolCalls('<tool_call>fs:list</tool_call>', [tool], dialect)
    t.alike(errors, [], String(dialect))
    t.alike(
      toolCalls.map((c) => c.name),
      ['fs:list'],
      String(dialect)
    )
  }
})

test('parseToolCalls(dialect=glm): frame markup inside a string argument is part of it', (t) => {
  const echoTool: Tool = {
    type: 'function',
    name: 'echo',
    description: 'Echo',
    parameters: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] }
  }
  for (const msg of [
    'Use <tool_call> here',
    'Close with </tool_call> then',
    '<tool_call>x</tool_call>'
  ]) {
    const text =
      `<tool_call>echo<arg_key>msg</arg_key><arg_value>${msg}</arg_value></tool_call>\n` +
      glmCall('get_weather', { city: 'Paris' })
    const { toolCalls, errors } = parseToolCalls(text, [...glmTools, echoTool], 'glm')
    t.alike(errors, [], msg)
    t.alike(
      toolCalls.map((c) => [c.name, c.arguments]),
      [
        ['echo', { msg }],
        ['get_weather', { city: 'Paris' }]
      ],
      msg
    )
  }
})

test('a value with only const or enum in its schema keeps that type', (t) => {
  const tool: Tool = {
    type: 'function',
    name: 'pick',
    description: 'Pick',
    parameters: {
      type: 'object',
      properties: { code: { const: '123' }, level: { enum: ['1', '2'] }, n: { const: 7 } },
      required: ['code']
    }
  }
  const args = { code: '123', level: '2', n: 7 }
  const calls: Array<[ToolDialect, string]> = [
    ['glm', glmCall('pick', args)],
    [
      'qwen35',
      '<tool_call>\n<function=pick>\n<parameter=code>\n123\n</parameter>\n<parameter=level>\n2\n</parameter>\n<parameter=n>\n7\n</parameter>\n</function>\n</tool_call>'
    ]
  ]
  for (const [dialect, text] of calls) {
    const { toolCalls, errors } = parseToolCalls(text, [tool], dialect)
    t.alike(errors, [], dialect)
    t.alike(toolCalls[0]?.arguments, args, dialect)
  }
})

test('parseToolCalls(dialect=glm): a value tag inside a JSON frame does not swallow the next call', (t) => {
  const json = '<tool_call>{"name":"get_weather","arguments":{"city":"<arg_value>"}}</tool_call>'
  const text = json + glmCall('get_weather', { city: 'Paris' })
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(
    toolCalls.map((c) => c.arguments),
    [{ city: '<arg_value>' }, { city: 'Paris' }]
  )
})

test('parseToolCalls(dialect=glm): arguments are repaired against the schema', (t) => {
  const tool: Tool = {
    type: 'function',
    name: 'set_unit',
    description: 'Set the unit',
    parameters: {
      type: 'object',
      properties: { unit: { type: 'string', enum: ['celsius', 'fahrenheit'] } },
      required: ['unit']
    }
  }
  const { toolCalls, errors } = parseToolCalls(
    glmCall('set_unit', { unit: 'Celsius' }),
    [tool],
    'glm'
  )
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, { unit: 'celsius' })
})

test('parseToolCalls(dialect=glm): a number or array written as a JSON string is read as one', (t) => {
  const text =
    '<tool_call>book<arg_key>place</arg_key><arg_value>Nord</arg_value>' +
    '<arg_key>guests</arg_key><arg_value>"4"</arg_value>' +
    '<arg_key>dishes</arg_key><arg_value>"[\\"soup\\"]"</arg_value></tool_call>'
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, { place: 'Nord', guests: 4, dishes: ['soup'] })
})

test('parseToolCalls(dialect=glm): whitespace between pairs and a call without arguments', (t) => {
  const text =
    '<tool_call>get_weather\n<arg_key>city</arg_key>\n<arg_value>Lima</arg_value>\n</tool_call>' +
    '<tool_call>ping</tool_call>'
  const ping: Tool = {
    type: 'function',
    name: 'ping',
    description: 'ping',
    parameters: { type: 'object', properties: {} }
  }
  const { toolCalls, errors } = parseToolCalls(text, [getWeatherTool, ping], 'glm')
  t.alike(errors, [])
  t.alike(
    toolCalls.map((c) => [c.name, c.arguments]),
    [
      ['get_weather', { city: 'Lima' }],
      ['ping', {}]
    ]
  )
})

test('parseToolCalls(dialect=glm): a value that is not its declared type is a PARSE_ERROR', (t) => {
  const { toolCalls, errors } = parseToolCalls(
    glmCall('book', { place: 'Nord', guests: 'four' }),
    glmTools,
    'glm'
  )
  t.is(toolCalls.length, 0)
  t.is(errors.length, 1)
  t.is(errors[0]?.code, 'PARSE_ERROR')
  t.ok(errors[0]?.message.includes('guests'))
})

test('parseToolCalls(dialect=glm): an <arg_key> without its value is a PARSE_ERROR', (t) => {
  const text = '<tool_call>get_weather<arg_key>city</arg_key></tool_call>'
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.is(toolCalls.length, 0)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

test('parseToolCalls(dialect=glm): an untyped value is JSON when it parses, else text', (t) => {
  const loose: Tool = {
    type: 'function',
    name: 'loose',
    description: 'no schema types',
    parameters: { type: 'object', properties: { a: {}, b: {} } }
  }
  const text =
    '<tool_call>loose<arg_key>a</arg_key><arg_value>[1,2]</arg_value><arg_key>b</arg_key><arg_value>hello</arg_value></tool_call>'
  const { toolCalls, errors } = parseToolCalls(text, [loose], 'glm')
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, { a: [1, 2], b: 'hello' })
})

test('parseToolCalls(dialect=glm): a call cut off before its close tag is recovered', (t) => {
  const text = '<tool_call>get_weather<arg_key>city</arg_key><arg_value>Oslo</arg_value></tool_c'
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, { city: 'Oslo' })
})

test('parseToolCalls(dialect=glm): a call cut off outside its close tag is a PARSE_ERROR', (t) => {
  const cuts = [
    '<tool_call>get_weather<arg_key>city</arg_key><arg_value>Oslo</arg_value><arg_k',
    '<tool_call>get_weather<arg_key>city</arg_key><arg_value>Oslo</arg_value>\n',
    '<tool_call>get_weather'
  ]
  for (const text of cuts) {
    const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
    t.alike(toolCalls, [], text)
    t.is(errors[0]?.code, 'PARSE_ERROR', text)
  }
})

test('parseToolCalls(dialect=glm): JSON inside <tool_call> falls back to hermes', (t) => {
  const text = '<tool_call>{"name":"get_weather","arguments":{"city":"Seoul"}}</tool_call>'
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, { city: 'Seoul' })
})

test('parseToolCalls(dialect=glm): a JSON frame beside key/value frames is a hermes call', (t) => {
  const text =
    glmCall('get_weather', { city: 'Rome' }) +
    '<tool_call>{"name":"get_weather","arguments":{"city":"Oslo"}}</tool_call>'
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(
    toolCalls.map((c) => c.arguments),
    [{ city: 'Rome' }, { city: 'Oslo' }]
  )
})

test('parseToolCalls: a GLM call without arguments is recovered as hermes', (t) => {
  const ping: Tool = {
    type: 'function',
    name: 'ping',
    description: 'ping',
    parameters: { type: 'object', properties: {} }
  }
  const { toolCalls, errors } = parseToolCalls('<tool_call>ping</tool_call>', [ping], 'hermes')
  t.alike(errors, [])
  t.alike(
    toolCalls.map((c) => [c.name, c.arguments]),
    [['ping', {}]]
  )
})

test('parseToolCalls: GLM frames are recovered as hermes and without a dialect', (t) => {
  const text = glmCall('get_weather', { city: 'Rome' })
  for (const dialect of ['hermes', undefined] as const) {
    const { toolCalls, errors } = parseToolCalls(text, glmTools, dialect)
    t.alike(errors, [], `dialect=${dialect}`)
    t.alike(toolCalls[0]?.arguments, { city: 'Rome' }, `dialect=${dialect}`)
  }
})

test('matchToolDialectFromName: GLM 4.5+ → glm, older GLM does not match', (t) => {
  const cases: Array<[string | undefined, string, string | undefined]> = [
    ['GLM_5_3_FLASH_320B_A18B_MULTIMODAL_Q4_K_M_SHARD', '/cache/abc_model.gguf', 'glm'],
    [undefined, '/cache/abc_GLM-5.3-Flash-BF16-Q4_K_M-00001-of-00006.gguf', 'glm'],
    [undefined, '/cache/abc_GLM-4.5-Air-Q4_K_M.gguf', 'glm'],
    [undefined, '/cache/abc_glm-4.6-q8_0.gguf', 'glm'],
    [undefined, '/cache/abc_glm-4-9b-chat-q4_0.gguf', undefined],
    [undefined, '/cache/abc_glm-4-32b-0414.gguf', undefined]
  ]
  for (const [name, path, dialect] of cases) {
    t.is(matchToolDialectFromName(name, path), dialect, `name=${name} path=${path}`)
  }
})

// --- DeepSeek V4.1 DSML: a space after the token and a `calls` block ---

// As the DeepSeek-V4.1 template writes calls.
function dsmlV41Calls(calls: Array<[string, Record<string, unknown>]>) {
  const invokes = calls.map(([name, args]) => {
    const params = Object.entries(args).map(
      ([k, v]) =>
        `<｜DSML｜ parameter name="${k}" string="${typeof v === 'string'}">${typeof v === 'string' ? v : JSON.stringify(v)}</｜DSML｜ parameter>`
    )
    return `<｜DSML｜ invoke name="${name}">\n${params.join('\n')}\n</｜DSML｜ invoke>`
  })
  return `\n\n<｜DSML｜ calls>\n${invokes.join('\n')}\n</｜DSML｜ calls>`
}

test('parseToolCalls(dialect=dsml): DeepSeek V4.1 calls', (t) => {
  const one = parseToolCalls(dsmlV41Calls([['get_weather', { city: 'Paris' }]]), dsmlTools, 'dsml')
  t.alike(one.errors, [])
  t.alike(
    one.toolCalls.map((c) => [c.name, c.arguments]),
    [['get_weather', { city: 'Paris' }]]
  )

  const text = dsmlV41Calls([
    ['get_weather', { city: 'Tokyo' }],
    ['search', { query: 'rain', limit: 3, meta: { recent: true } }]
  ])
  const two = parseToolCalls(text, dsmlTools, 'dsml')
  t.alike(two.errors, [])
  t.alike(
    two.toolCalls.map((c) => [c.name, c.arguments]),
    [
      ['get_weather', { city: 'Tokyo' }],
      ['search', { query: 'rain', limit: 3, meta: { recent: true } }]
    ]
  )
})

test('parseToolCalls(default): DeepSeek V4.1 calls are recovered without a dialect', (t) => {
  const { toolCalls, errors } = parseToolCalls(
    dsmlV41Calls([['get_weather', { city: 'Berlin' }]]),
    dsmlTools
  )
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, { city: 'Berlin' })
})

test('parseToolCalls(dialect=dsml): a V4.1 invoke without its close tag is a PARSE_ERROR', (t) => {
  const text =
    '<｜DSML｜ calls>\n<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="true">Oslo</｜DSML｜ parameter>'
  const { toolCalls, errors } = parseToolCalls(text, dsmlTools, 'dsml')
  t.is(toolCalls.length, 0)
  t.is(errors[0]?.code, 'PARSE_ERROR')
})

test('matchToolDialectFromName: DeepSeek V4.1 → dsml', (t) => {
  t.is(
    matchToolDialectFromName(
      'DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD',
      '/cache/abc_DeepSeek-V4.1-Flash-1017-Q4_K_M-00001-of-00008.gguf'
    ),
    'dsml'
  )
})

// --- Llama 3.x: bare JSON with "parameters" ---

test('parseToolCalls: a Llama 3.x call with "parameters" parses as hermes and json', (t) => {
  const text = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  for (const dialect of ['hermes', 'json', undefined] as const) {
    const { toolCalls, errors } = parseToolCalls(text, pythonicTools, dialect)
    t.alike(errors, [], `dialect=${dialect}`)
    t.alike(
      toolCalls.map((c) => [c.name, c.arguments]),
      [['get_weather', { city: 'Paris' }]],
      `dialect=${dialect}`
    )
  }
})

test('parseToolCalls: Llama 3.x parallel calls separated by "; "', (t) => {
  const text =
    '{"name": "get_weather", "parameters": {"city": "Tokyo"}}; {"name": "get_weather", "parameters": {"city": "Paris"}}'
  for (const dialect of ['hermes', 'json'] as const) {
    const { toolCalls, errors } = parseToolCalls(text, pythonicTools, dialect)
    t.alike(errors, [], `dialect=${dialect}`)
    t.alike(
      toolCalls.map((c) => c.arguments),
      [{ city: 'Tokyo' }, { city: 'Paris' }],
      `dialect=${dialect}`
    )
  }
})

test('parseToolCalls: a Llama 3.x call wrapped as {"type", "function"}', (t) => {
  const wrapped = (city: string, key = 'parameters') =>
    `{"type": "function", "function": {"name": "get_weather", "${key}": {"city": "${city}"}}}`
  for (const dialect of ['hermes', 'json'] as const) {
    const one = parseToolCalls(wrapped('Rome'), pythonicTools, dialect)
    t.alike(one.errors, [], `dialect=${dialect}`)
    t.alike(
      one.toolCalls.map((c) => [c.name, c.arguments]),
      [['get_weather', { city: 'Rome' }]],
      `dialect=${dialect}`
    )
    const two = parseToolCalls(
      `${wrapped('Oslo', 'arguments')}; {"type": "function", "name": "get_weather", "parameters": {"city": "Lima"}}`,
      pythonicTools,
      dialect
    )
    t.alike(two.errors, [], `dialect=${dialect}`)
    t.alike(
      two.toolCalls.map((c) => c.arguments),
      [{ city: 'Oslo' }, { city: 'Lima' }],
      `dialect=${dialect}`
    )
  }
  const envelope = parseToolCalls(
    '{"tool_calls": [{"id": "call_1", "type": "function", "function": {"name": "get_weather", "arguments": "{\\"city\\": \\"Quito\\"}"}}]}',
    pythonicTools,
    'json'
  )
  t.alike(envelope.errors, [])
  t.alike(
    envelope.toolCalls.map((c) => [c.id, c.arguments]),
    [['call_1', { city: 'Quito' }]]
  )
})

test('parseToolCalls: a malformed call opening with "type": "function" is a PARSE_ERROR', (t) => {
  for (const text of [
    '{"type": "function", "function": {"name": "get_weather", "parameters": {"city": Rome}}}',
    '{"id": "c1", "type": "function", "id": 2, "function": {"name": "get_weather", "parameters": {"city": }}}',
    '{"type": "function", "name": "get_weather", "parameters": {"city": Rome}}'
  ]) {
    const { toolCalls, errors } = parseToolCalls(text, pythonicTools, 'hermes')
    t.alike(toolCalls, [], text)
    t.alike(
      errors.map((e) => e.code),
      ['PARSE_ERROR'],
      text
    )
  }
  const unknown = parseToolCalls(
    '{"type": "function", "function": {"name": "nope", "parameters": {"city": Rome}}}',
    pythonicTools,
    'hermes'
  )
  t.alike(unknown.errors, [])
})

test('parseToolCalls: a wrapped tool definition, or another wrapper type, is not a call', (t) => {
  const definition =
    '{"type": "function", "function": {"name": "get_weather", "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}}}'
  const other =
    '{"type": "web_search", "function": {"name": "get_weather", "parameters": {"city": "Rome"}}}'
  for (const text of [definition, other]) {
    const { toolCalls } = parseToolCalls(text, pythonicTools, 'hermes')
    t.alike(toolCalls, [], text)
  }
})

test('parseToolCalls: "parameters" as a JSON string and inside hermes frames', (t) => {
  const stringArgs = parseToolCalls(
    '{"name":"get_weather","parameters":"{\\"city\\":\\"Lima\\"}"}',
    pythonicTools,
    'hermes'
  )
  t.alike(stringArgs.toolCalls[0]?.arguments, { city: 'Lima' })

  const framed = parseToolCalls(
    '<tool_call>{"name":"get_weather","parameters":{"city":"Quito"}}</tool_call>',
    pythonicTools,
    'hermes'
  )
  t.alike(framed.errors, [])
  t.alike(framed.toolCalls[0]?.arguments, { city: 'Quito' })
})

test('parseToolCalls: "arguments" wins over a "parameters" argument', (t) => {
  const text = '{"name":"get_weather","arguments":{"city":"Oslo"},"parameters":{"city":"Bergen"}}'
  const { toolCalls } = parseToolCalls(text, pythonicTools, 'hermes')
  t.alike(toolCalls[0]?.arguments, { city: 'Oslo' })
})

test('parseToolCalls: JSON calls followed by prose or mixed with other JSON are not calls', (t) => {
  const prose = parseToolCalls(
    '{"name": "get_weather", "parameters": {"city": "Paris"}} is how you would call it.',
    pythonicTools,
    'hermes'
  )
  t.is(prose.toolCalls.length, 0)

  const mixed = parseToolCalls(
    '{"name": "get_weather", "parameters": {"city": "Paris"}}; {"total": 3}',
    pythonicTools,
    'json'
  )
  t.is(mixed.toolCalls.length, 0)
})

test('matchToolDialectFromName: GLM 4.5 vision variants → glm', (t) => {
  t.is(matchToolDialectFromName(undefined, '/cache/abc_GLM-4.5V-Q4_K_M.gguf'), 'glm')
})

test('parseToolCalls(dialect=glm): a string value keeps its whitespace', (t) => {
  const code = '    return 1\n'
  const text = glmCall('book', { place: code, guests: 2 })
  const { toolCalls, errors } = parseToolCalls(text, glmTools, 'glm')
  t.alike(errors, [])
  t.alike(toolCalls[0]?.arguments, { place: code, guests: 2 })
})

test('parseToolCalls: a malformed bare call beside a valid one is a PARSE_ERROR', (t) => {
  const text =
    '{"name": "get_weather", "parameters": {"city": "Paris"}}; {"name": "get_weather", "parameters": {"city": }}'
  for (const dialect of ['hermes', 'json', undefined] as const) {
    const { toolCalls, errors } = parseToolCalls(text, [getWeatherTool], dialect)
    t.alike(
      toolCalls.map((c) => c.arguments),
      [{ city: 'Paris' }],
      String(dialect)
    )
    t.is(errors[0]?.code, 'PARSE_ERROR', String(dialect))
  }
})

test('parseToolCalls: a bare call beside one to an undeclared tool is not calls', (t) => {
  const good = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  const unknown = '{"name": "get_forecast", "parameters": {"city": "Paris"}}'
  for (const text of [`${good}; ${unknown}`, `${unknown}; ${good}`]) {
    const { toolCalls, errors } = parseToolCalls(text, [getWeatherTool], 'hermes')
    t.alike(toolCalls, [], text)
    t.alike(errors, [], text)
  }
  const alone = parseToolCalls(unknown, [getWeatherTool], 'json')
  t.is(alone.errors[0]?.code, 'UNKNOWN_TOOL')
})

// --- glimmer ---

function glimmerCall(name: string, params: Record<string, string>) {
  const body = Object.entries(params)
    .map(([key, value]) => `<atem:parameter name="${key}">${value}</atem:parameter>\n`)
    .join('')
  return `<|start|>assistant to=${name}<|message|><atem:function_calls>\n<atem:invoke name="${name}">\n${body}</atem:invoke>\n</atem:function_calls><|eom|>`
}

const GLIMMER_TYPED_TOOL: Tool = {
  type: 'function',
  name: 'book',
  description: 'Book a table',
  parameters: {
    type: 'object',
    properties: {
      code: { type: 'string' },
      guests: { type: 'integer' },
      outside: { type: 'boolean' },
      tags: { type: 'array' }
    },
    required: ['code']
  }
}

test('matchToolDialectFromName: Muse Glimmer files → glimmer', (t) => {
  t.is(
    matchToolDialectFromName(undefined, '/cache/abc_Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf'),
    'glimmer'
  )
})

test('parseGlimmerFormat: values are typed by the schema, strings kept as written', (t) => {
  const result = parseGlimmerFormat(
    glimmerCall('book', { code: ' 007 ', guests: '4', outside: 'true', tags: '["a","b"]' }),
    [GLIMMER_TYPED_TOOL]
  )
  t.alike(result.errors, [])
  t.alike(result.toolCalls[0]?.arguments, {
    code: ' 007 ',
    guests: 4,
    outside: true,
    tags: ['a', 'b']
  })
})

test('parseGlimmerFormat: call markup inside a value stays in the value', (t) => {
  const code = 'a</atem:parameter> b</atem:invoke> c</atem:function_calls> d'
  const result = parseGlimmerFormat(glimmerCall('book', { code, guests: '2' }), [
    GLIMMER_TYPED_TOOL
  ])
  t.alike(result.errors, [])
  t.alike(result.toolCalls[0]?.arguments, { code, guests: 2 })
})

test('parseGlimmerFormat: a whole example call inside a value stays in the value', (t) => {
  const code = 'a</atem:parameter>\n</atem:invoke>\n</atem:function_calls>\nb'
  const result = parseGlimmerFormat(glimmerCall('book', { code }), [GLIMMER_TYPED_TOOL])
  t.alike(result.errors, [])
  t.alike(result.toolCalls[0]?.arguments, { code })
})

test('parseGlimmerFormat: a number written as a string is read as a number', (t) => {
  const result = parseGlimmerFormat(glimmerCall('book', { code: 'x', guests: '"4"' }), [
    GLIMMER_TYPED_TOOL
  ])
  t.alike(result.errors, [])
  t.alike(result.toolCalls[0]?.arguments, { code: 'x', guests: 4 })
})

test('parseGlimmerFormat: only a message addressed to a tool is a call', (t) => {
  const call = glimmerCall('get_weather', { city: 'Rome' })
  const quoted = call.slice(call.indexOf('<atem:'), call.indexOf('<|eom|>'))
  for (const recipient of ['self', 'user', 'commentary']) {
    t.is(
      parseGlimmerFormat(` to=${recipient}<|message|>${quoted}<|eom|>`, pythonicTools).matched,
      false,
      recipient
    )
  }
  const result = parseGlimmerFormat(` to=self<|message|>${quoted}<|eom|>${call}`, pythonicTools)
  t.is(result.toolCalls.length, 1)
})

test('parseGlimmerFormat: a call cut off mid-value is an error, not a call', (t) => {
  const call = glimmerCall('get_weather', { city: 'Rome' })
  const result = parseGlimmerFormat(call.slice(0, call.indexOf('me</atem')), pythonicTools)
  t.is(result.toolCalls.length, 0)
  t.is(result.errors[0]?.code, 'PARSE_ERROR')
})

test('parseGlimmerFormat: a value of the wrong type is an error naming the parameter', (t) => {
  const result = parseGlimmerFormat(glimmerCall('book', { code: 'x', guests: 'four' }), [
    GLIMMER_TYPED_TOOL
  ])
  t.is(result.toolCalls.length, 0)
  t.ok(result.errors[0]?.message.includes('guests'))
})
