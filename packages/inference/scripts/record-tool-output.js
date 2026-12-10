// Checks tool calling on a real model and prints its raw output as an entry for
// test/fixtures/recorded-tool-output.ts. Exits 1 when a check fails. Run from
// this package after `npm run build`; see docs/tool-dialects.md.
//
//   bare scripts/record-tool-output.js <model.gguf> [--ctx-size 8192]

import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { z } from 'zod'
import { completion, loadModel, registerPlugin, unloadModel } from '../dist/index.js'
import { llmPlugin } from '../dist/plugins/builtin/llamacpp-completion/plugin.js'
import { classifyToolDialect, resolveToolDialectMatch } from '../dist/utils/tools/index.js'
import { readGgufArchitecture } from '../dist/utils/gguf-architecture.js'

const args = Bare.argv.slice(2)
const option = (flag, fallback) => {
  const i = args.indexOf(flag)
  return i === -1 ? fallback : args[i + 1]
}
const modelPath = args.find((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'))
if (!modelPath) {
  console.error('usage: bare scripts/record-tool-output.js <model.gguf> [--ctx-size 8192]')
  Bare.exit(2)
}
const ctxSize = Number(option('--ctx-size', '8192'))

// Markers of every supported format: `<|x|>`, Gemma 4 `<|x>` and `<x|>`,
// DeepSeek `<｜`, `<tool_call>` and `<think>`.
const MARKUP = /<\|[a-z_]+\|?>|<[a-z_]+\|>|<｜|<\/?(?:tool_call|think)>/

const weather = {
  name: 'get_weather',
  description: 'Get the current weather for a city',
  parameters: z.object({ city: z.string().describe('City name') }),
  handler: async ({ city }) => ({
    city,
    temperature: city === 'Tokyo' ? 21 : 14,
    condition: 'sunny'
  })
}

const SCENARIOS = {
  toolCall: {
    history: [{ role: 'user', content: "What's the weather in Paris right now?" }],
    tools: true
  },
  parallelToolCalls: {
    history: [{ role: 'user', content: "What's the weather in Tokyo and in Paris?" }],
    tools: true
  },
  thinking: {
    history: [
      { role: 'user', content: 'Is 391 a prime number? Answer yes or no and why, briefly.' }
    ],
    tools: false
  }
}

const failures = []
function check(name, ok, detail = '') {
  if (!ok) failures.push(name)
  console.error(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}

async function run(modelId, params) {
  const stream = completion({ modelId, stream: true, captureThinking: true, ...params })
  const out = { content: '', thinking: '', calls: [], errors: [], raw: '' }
  for await (const event of stream.events) {
    if (event.type === 'contentDelta') out.content += event.text
    else if (event.type === 'thinkingDelta') out.thinking += event.text
    else if (event.type === 'toolCall') out.calls.push(event.call)
    else if (event.type === 'toolError') out.errors.push(event.error)
    else if (event.type === 'completionDone') out.raw = event.raw?.fullText ?? ''
  }
  out.final = await stream.final
  return out
}

function addonVersion() {
  try {
    const manifest = path.resolve('node_modules/@qvac/llm-llamacpp/package.json')
    return JSON.parse(fs.readFileSync(manifest, 'utf8')).version
  } catch {
    return 'unknown'
  }
}

async function main() {
  const file = path.basename(modelPath)
  const architecture = await readGgufArchitecture(modelPath)
  const resolved = await resolveToolDialectMatch(undefined, modelPath)
  const byArchitecture = classifyToolDialect(undefined, 'model.gguf', architecture)
  console.error(
    `${file}: architecture ${architecture ?? '(unreadable)'}, dialect ${resolved.dialect} from ${resolved.source}`
  )
  check('dialect is not a guess', resolved.source !== 'unknown')
  check(
    'GGUF architecture alone selects the same dialect',
    byArchitecture.dialect === resolved.dialect && byArchitecture.source !== 'unknown',
    `${byArchitecture.dialect} from ${byArchitecture.source}`
  )

  registerPlugin(llmPlugin)
  const modelId = await loadModel({
    modelSrc: modelPath,
    modelType: 'llamacpp-completion',
    modelConfig: { ctxSize, tools: true }
  })

  const recording = {
    file,
    architecture,
    dialect: resolved.dialect,
    addon: `@qvac/llm-llamacpp@${addonVersion()}`,
    recordedOn: new Date().toISOString().slice(0, 10),
    platform: `${os.platform()}-${os.arch()}`,
    parallelCalls: false,
    reasons: false,
    raw: {}
  }

  try {
    for (const [name, scenario] of Object.entries(SCENARIOS)) {
      const out = await run(modelId, {
        history: scenario.history,
        ...(scenario.tools && { tools: [weather] })
      })
      recording.raw[name] = out.raw
      console.error(`\n--- ${name}\nraw: ${JSON.stringify(out.raw)}`)
      check(`${name}: no tool errors`, out.errors.length === 0, JSON.stringify(out.errors))
      check(
        `${name}: no markup in content`,
        !MARKUP.test(out.content),
        JSON.stringify(out.content.slice(0, 120))
      )
      check(`${name}: no markup in reasoning`, !MARKUP.test(out.thinking))

      if (name === 'toolCall') {
        check(
          'toolCall: one get_weather call for Paris',
          out.calls.length === 1 && out.calls[0].arguments?.city === 'Paris',
          JSON.stringify(out.calls.map((c) => c.arguments))
        )
        const calls = await out.final.toolCalls
        const results = await Promise.all(calls.map((c) => c.invoke?.()))
        check(
          'toolCall: the call runs through invoke()',
          results.length === 1 && results[0]?.city === 'Paris'
        )
      }
      if (name === 'parallelToolCalls') {
        // Harmony ends the turn after one call: recorded as `parallelCalls: false`.
        const cities = out.calls.map((c) => c.arguments?.city).sort()
        recording.parallelCalls = cities.length > 1
        check(
          'parallelToolCalls: calls for Paris and Tokyo, or one of them',
          ['["Paris","Tokyo"]', '["Paris"]', '["Tokyo"]'].includes(JSON.stringify(cities)),
          JSON.stringify(cities)
        )
      }
      if (name === 'thinking') {
        recording.reasons = out.thinking.trim().length > 0
        check('thinking: an answer', out.content.trim().length > 0)
        check(
          'thinking: reasoning is not in the answer',
          out.thinking.trim() === '' || !out.content.includes(out.thinking.trim().slice(0, 40))
        )
        const cached = out.final.cacheableAssistantContent
        check(
          'thinking: the cacheable answer has no markup',
          typeof cached === 'string' && !MARKUP.test(cached),
          JSON.stringify(cached)
        )
      }
    }

    const key = `record-${Date.now()}`
    const first = [{ role: 'user', content: 'Name one planet in the solar system. One word.' }]
    const turn1 = await run(modelId, { history: first, kvCache: key })
    const turn2 = await run(modelId, {
      history: [
        ...first,
        { role: 'assistant', content: turn1.final.cacheableAssistantContent ?? '' },
        { role: 'user', content: 'Name a different one. One word.' }
      ],
      kvCache: key
    })
    check(
      'kvCache: a second turn answers without markup',
      turn2.content.trim().length > 0 && !MARKUP.test(turn2.content),
      JSON.stringify(turn2.content.trim())
    )
  } finally {
    await unloadModel({ modelId, autoClose: true })
  }

  console.error(
    `\n${failures.length === 0 ? 'All checks passed' : `${failures.length} check(s) failed: ${failures.join('; ')}`}`
  )
  console.error('Fixture for test/fixtures/recorded-tool-output.ts:\n')
  console.log(JSON.stringify(recording, null, 2))
  Bare.exitCode = failures.length === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  Bare.exitCode = 1
})
