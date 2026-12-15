'use strict'

const path = require('bare-path')
const LlmLlamacpp = require('../../index.js')
const { ensureModel, safeTest } = require('./utils')
const { attachSpecLogger } = require('./spec-logger')
const os = require('bare-os')

const isDarwinX64 = os.platform() === 'darwin' && os.arch() === 'x64'
const isLinuxArm64 = os.platform() === 'linux' && os.arch() === 'arm64'
const useCpu = isDarwinX64 || isLinuxArm64

const MODEL = {
  name: 'Qwen3-0.6B-Q8_0.gguf',
  url: 'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q8_0.gguf'
}

const PROMPT = [
  { role: 'system', content: 'You are a helpful assistant.' },
  { role: 'user', content: 'List three random animals.' }
]

async function setupModel(t, configOverrides = {}) {
  const [modelName, dirPath] = await ensureModel({
    modelName: MODEL.name,
    downloadUrl: MODEL.url
  })

  const modelPath = path.join(dirPath, modelName)
  const config = {
    device: useCpu ? 'cpu' : 'gpu',
    gpu_layers: '999',
    ctx_size: '1024',
    n_predict: '64',
    temp: '1.0',
    verbosity: '2',
    ...configOverrides
  }

  const specLogger = attachSpecLogger({ forwardToConsole: true })
  const model = new LlmLlamacpp({
    files: { model: [modelPath] },
    config,
    logger: console,
    opts: { stats: true }
  })

  await model.load()

  t.teardown(async () => {
    await model.unload().catch(() => {})
    specLogger.release()
  })

  return { model }
}

async function collectResponse(response) {
  const chunks = []
  await response
    .onUpdate((data) => {
      chunks.push(data)
    })
    .await()
  return chunks.join('')
}

safeTest('generationParams | predict controls output length', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t, { seed: '42' })

  const responseShort = await model.run(PROMPT, {
    generationParams: { predict: 8 }
  })
  const outputShort = await collectResponse(responseShort)
  const shortTokens = Number(responseShort?.stats?.generatedTokens || 0)

  const responseLong = await model.run(PROMPT, {
    generationParams: { predict: 48 }
  })
  const outputLong = await collectResponse(responseLong)
  const longTokens = Number(responseLong?.stats?.generatedTokens || 0)

  t.ok(shortTokens > 0, `predict=8 generated ${shortTokens} tokens`)
  t.ok(longTokens > 0, `predict=48 generated ${longTokens} tokens`)
  t.ok(shortTokens <= 8, `predict=8 respects limit (got ${shortTokens})`)
  t.ok(
    longTokens > shortTokens,
    `predict=48 (${longTokens} tokens) > predict=8 (${shortTokens} tokens)`
  )
  t.ok(outputLong.length > outputShort.length, 'longer predict produces longer text output')
})

safeTest(
  'generationParams | load-time defaults restored after override',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t, { n_predict: '32', seed: '42' })

    const responseOverride = await model.run(PROMPT, {
      generationParams: { predict: 5 }
    })
    await collectResponse(responseOverride)
    const overrideTokens = Number(responseOverride?.stats?.generatedTokens || 0)

    const responseDefault = await model.run(PROMPT)
    await collectResponse(responseDefault)
    const defaultTokens = Number(responseDefault?.stats?.generatedTokens || 0)

    t.ok(overrideTokens <= 5, `override predict=5 respected (got ${overrideTokens})`)
    t.ok(
      defaultTokens > overrideTokens,
      `default run (${defaultTokens} tokens) exceeds overridden run (${overrideTokens} tokens)`
    )
    t.is(defaultTokens, 32, `default run tokens (${defaultTokens}) should be 32`)
  }
)

const ROUTER_PROMPT = [
  {
    role: 'system',
    content:
      'Pick the agent that should answer the user. Agents: coding, research, writing. ' +
      'Reply with JSON like {"agent": "<name>"}.'
  },
  { role: 'user', content: 'Fix the null pointer exception in my Java code.' },
  { role: 'assistant', content: '{"agent": "' }
]

const ROUTER_PARAMS = {
  continue_final_message: true,
  predict: 1,
  temp: 0,
  reasoning_budget: 0
}

async function runWithLogprobs(model, prompt, generationParams) {
  const response = await model.run(prompt, { generationParams })
  const events = []
  response.on('logprobs', (entry) => events.push(entry))
  const output = await collectResponse(response)
  return { output, events, kept: response.logprobs }
}

safeTest(
  'generationParams | top_logprobs reports the greedy token as the most likely',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t)

    const { output, events } = await runWithLogprobs(model, ROUTER_PROMPT, {
      ...ROUTER_PARAMS,
      top_logprobs: 5
    })
    t.is(events.length, 1, 'one event for the one generated token')
    const [entry] = events
    t.is(entry.topLogprobs.length, 5)
    t.is(entry.topLogprobs[0].id, entry.id, 'temperature 0 picks the most likely token')
    t.is(entry.topLogprobs[0].logprob, entry.logprob)
    t.is(output, entry.text, 'the event names the token the output holds')

    let total = 0
    for (let i = 0; i < entry.topLogprobs.length; i++) {
      const { logprob } = entry.topLogprobs[i]
      t.ok(logprob <= 0, `logprob ${logprob} is at most 0`)
      if (i > 0) t.ok(logprob <= entry.topLogprobs[i - 1].logprob, 'sorted most likely first')
      total += Math.exp(logprob)
    }
    t.ok(total <= 1 + 1e-5, `top probabilities sum to at most 1 (got ${total})`)

    for (const top of entry.topLogprobs) t.ok(top.text.length > 0, `top token ${top.id} has text`)
    t.ok(output.startsWith(entry.text), 'the sampled token starts the generated output')

    const late = await model.run(ROUTER_PROMPT, {
      generationParams: { ...ROUTER_PARAMS, top_logprobs: 5 }
    })
    await late.await()
    // Ids, not values: a cached prompt prefix can shift the logits slightly.
    const ids = (entries) => entries.map((e) => [e.id, e.topLogprobs.map((top) => top.id)])
    t.alike(ids(late.logprobs), ids(events), 'read after await(), the response holds the entries')

    const plain = await runWithLogprobs(model, ROUTER_PROMPT, ROUTER_PARAMS)
    t.is(plain.events.length, 0, 'no logprobs events without top_logprobs')
    t.is(plain.output, output, 'top_logprobs does not change what is generated')
  }
)

safeTest(
  'generationParams | top_logprobs on a parallel model reports each token of its own run',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t, { parallel: '2' })

    const [first, second] = await Promise.all([
      runWithLogprobs(model, ROUTER_PROMPT, { ...ROUTER_PARAMS, predict: 3, top_logprobs: 2 }),
      runWithLogprobs(model, PROMPT, { predict: 2, temp: 0, reasoning_budget: 0, top_logprobs: 1 })
    ])
    t.is(first.events.length, 3)
    t.is(second.events.length, 2)
    for (const entry of [...first.events, ...second.events]) {
      t.is(entry.topLogprobs[0].id, entry.id, 'temperature 0 picks the most likely token')
    }
    // The event text renders special tokens, so an end-of-turn shows there only.
    const eventText = first.events.map((entry) => entry.text).join('')
    t.ok(eventText.startsWith(first.output), `${JSON.stringify(eventText)} holds the output`)
  }
)

safeTest(
  'generationParams | continue_final_message continues the assistant text',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t)

    const continued = await collectResponse(
      await model.run(ROUTER_PROMPT, {
        generationParams: { ...ROUTER_PARAMS, predict: 6 }
      })
    )
    t.ok(continued.length > 0, `continued with ${JSON.stringify(continued)}`)
    t.absent(continued.trimStart().startsWith('{'), 'the reply does not restart the JSON object')
    t.ok(/^[a-z]/i.test(continued), 'the reply goes on with the agent name')
    t.absent(continued.includes('"agent"'), 'the prefix is not repeated')
  }
)

safeTest(
  'generationParams | continue_final_message refuses inline reasoning it cannot continue',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t)
    const user = { role: 'user', content: 'Name a fruit.' }
    const continueParams = { continue_final_message: true, predict: 4, temp: 0 }

    const cases = [
      ['<think>\nThe user wants a fruit.\n</think>\n\n', /empty content/],
      ['<think>\nThe user wants', /reasoning block is not closed/]
    ]
    for (const [content, expected] of cases) {
      await t.exception(
        async () =>
          collectResponse(
            await model.run([user, { role: 'assistant', content }], {
              generationParams: continueParams
            })
          ),
        expected,
        JSON.stringify(content)
      )
    }

    const next = await collectResponse(
      await model.run([user], { generationParams: { predict: 4, temp: 0, reasoning_budget: 0 } })
    )
    t.ok(next.length > 0, 'the model still answers after the refusals')
  }
)

safeTest(
  'generationParams | continue_final_message refuses a grammar set at load',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t, { grammar: 'root ::= "ABC"' })
    const user = {
      role: 'user',
      content: 'Write the first three letters of the alphabet in capitals.'
    }
    const params = { predict: 4, temp: 0, reasoning_budget: 0 }

    await t.exception(
      async () =>
        collectResponse(
          await model.run([user, { role: 'assistant', content: 'A' }], {
            generationParams: { ...params, continue_final_message: true }
          })
        ),
      /grammar or json_schema set at load/
    )

    const plain = await collectResponse(await model.run([user], { generationParams: params }))
    t.is(plain, 'ABC', 'the load-time grammar still applies to an ordinary request')
  }
)
