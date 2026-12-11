'use strict'

// Repro: Inkling 2 with generationParams.json_schema.
//
// The JSON grammar starts at the first generated token, so the reply must open
// with "{" before the model can write <|message_model|><|content_text|>. The
// JSON lands outside any text block and its string field fills with "..." or
// words copied from the prompt.
//
//   MODEL=/path/to/Inkling-2-Mini-UD-Q4_K_M.gguf bare inkling-json-schema-repro.js
//
// Each message is asked for a chat title three times (seeds 1 to 3), two ways:
//   json_schema       what the SDK sends for a response format
//   grammar + opener  the same JSON grammar after <|message_model|><|content_text|>
// A run passes when the reply opens a text block and the title is about the
// message. Exits 1 while json_schema fails; a fix makes both arms pass.

const LlmLlamacpp = require('../index')
const { version } = require('../package.json')
const os = require('bare-os')
const path = require('bare-path')

const MODEL = os.getEnv('MODEL')
if (!MODEL) {
  console.error('usage: MODEL=/path/to/Inkling-2-Mini-UD-Q4_K_M.gguf bare inkling-json-schema-repro.js')
  Bare.exit(2)
}

const SEEDS = [1, 2, 3]
const OPENER = '<|message_model|><|content_text|>'

const cases = [
  {
    message: 'What is the capital of Australia? Answer in one sentence.',
    about: /australia|capital|canberra/i
  },
  {
    message:
      'Write a Python function that returns the n-th Fibonacci number iteratively, with a short docstring. Reply with only the code.',
    about: /fibonacci/i
  },
  {
    message:
      'Search the web for who won the 2026 Nobel Prize in Literature, and tell me in one sentence with the source.',
    about: /nobel/i
  },
  {
    message: 'Count from 1 to 300, one number per line, nothing else.',
    about: /count|number|300|hundred/i
  },
  {
    message:
      'Write a story of about 300 words about a lighthouse keeper who finds a message in a bottle.',
    about: /lighthouse|bottle|keeper/i
  },
  {
    message: 'Plan a three-day trip to Kyoto in April for two people on a mid-range budget.',
    about: /kyoto/i
  }
]

const prompt = (message) =>
  'Generate a short, descriptive title of 3 to 6 words for a conversation that begins with the ' +
  `message below. Name the conversation; do not answer it.\n\nMessage:\n${message}`

const schema = {
  type: 'object',
  properties: { title: { type: 'string' } },
  required: ['title'],
  additionalProperties: false
}

// json_schema_to_grammar's output for the schema above, with root renamed to obj
const jsonRules = String.raw`
char ::= [^"\\\x7F\x00-\x1F] | [\\] (["\\bfnrt] | "u" [0-9a-fA-F]{4})
space ::= | " " | "\n"{1,2} [ \t]{0,20}
string ::= "\"" char* "\"" space
title-kv ::= "\"title\"" space ":" space string
obj ::= "{" space title-kv "}" space
`

const arms = [
  { name: 'json_schema', params: { json_schema: schema } },
  {
    name: 'grammar + opener',
    params: {
      grammar: 'root ::= <|message_model|> <|content_text|> obj <|end_message|>' + jsonRules
    }
  }
]

function titleOf (raw) {
  const at = raw.lastIndexOf('<|content_text|>')
  const body = (at < 0 ? raw : raw.slice(at + '<|content_text|>'.length))
    .replace(/<\|end_message\|>[\s\S]*$/, '')
    .trim()
  try {
    return String(JSON.parse(body).title)
  } catch {
    return body
  }
}

async function main () {
  const model = new LlmLlamacpp({
    files: { model: [MODEL] },
    config: { device: 'gpu', gpu_layers: '99', ctx_size: '4096', tools: 'true', verbosity: '0' },
    opts: { stats: true }
  })
  await model.load()

  console.log(`@qvac/llm-llamacpp ${version}, ${path.basename(MODEL)}\n`)

  const totals = new Map(arms.map((arm) => [arm.name, { opened: 0, about: 0, runs: 0 }]))
  for (const { message, about } of cases) {
    console.log(message)
    for (const arm of arms) {
      for (const seed of SEEDS) {
        const response = await model.run([{ role: 'user', content: prompt(message) }], {
          generationParams: { reasoning_budget: 0, predict: 256, seed, ...arm.params }
        })
        let raw = ''
        for await (const token of response.iterate()) raw += token

        const title = titleOf(raw)
        const opened = raw.includes(OPENER)
        const onTopic = about.test(title)
        const total = totals.get(arm.name)
        total.runs++
        if (opened) total.opened++
        if (onTopic) total.about++

        const verdict = opened && onTopic ? 'PASS' : 'FAIL'
        const why = [opened ? null : 'no text block', onTopic ? null : 'not about the message']
        console.log(
          `  ${verdict}  ${arm.name.padEnd(16)} seed ${seed}  ${JSON.stringify(title)}` +
            (verdict === 'FAIL' ? `  (${why.filter(Boolean).join(', ')})` : '')
        )
        console.log(`        raw: ${JSON.stringify(raw)}`)
      }
    }
    console.log()
  }
  await model.unload()

  for (const [name, { opened, about, runs }] of totals) {
    console.log(
      `${name.padEnd(16)} opens a text block: ${opened} of ${runs}   title about the message: ${about} of ${runs}`
    )
  }
  const broken = totals.get('json_schema')
  Bare.exitCode = broken.opened === broken.runs && broken.about === broken.runs ? 0 : 1
}

main()
