'use strict'

const test = require('brittle')
const LlmLlamacpp = require('../../index.js')
const fs = require('bare-fs')
const path = require('bare-path')
const os = require('bare-os')

const modelPath = Bare.argv[2]
if (!modelPath) throw new Error('Pass an absolute GGUF path; this test does not download a model')

const prompt = [{ role: 'user', content: 'Write a long story about a dragon.' }]
const generationParams = { predict: 24, seed: 123, temp: 0 }

function createModel(parallel = 2) {
  return new LlmLlamacpp({
    files: { model: [modelPath] },
    config: {
      device: 'cpu',
      ctx_size: '2048',
      parallel: String(parallel),
      threads: '2',
      'chat-template': 'chatml'
    },
    opts: { stats: true }
  })
}

test('server service through the unchanged JS API', { timeout: 60_000 }, async (t) => {
  const model = createModel()
  t.teardown(() => model.unload())
  await model.load()
  t.is(model.getState().configLoaded, true)
  t.ok((await model.calcTokens({ text: 'Once upon a time' })) > 0)
  const counted = await model.calcTokens({ history: prompt, text: 'Continue' })
  t.is(
    counted,
    await model.calcTokens({ history: [...prompt, { role: 'user', content: 'Continue' }] }),
    'history token count includes the appended text'
  )
  const first = await model.run(prompt, { generationParams })
  const chunks = []
  first.onUpdate((chunk) => chunks.push(chunk))
  await first.await()
  t.ok(chunks.join('').length > 0, 'streams text')
  t.ok(first.stats.generatedTokens > 0, 'reports usage')
  t.ok(first.stats.TPS > 0 && first.stats.ppTPS > 0, 'reports server timings')
  t.is(first.stats.backendDevice, 'cpu')
  const repeat = await model.run(prompt, { generationParams })
  await repeat.await()
  t.is(repeat.output.join(''), chunks.join(''), 'seeded request repeats')
  await model.unload()
  t.is(model.getState().configLoaded, false)
  await model.load()
  const reloaded = await model.run(prompt, { generationParams })
  await reloaded.await()
  t.is(reloaded.output.join(''), chunks.join(''), 'reload creates a usable new engine')
})

test('targeted cancellation leaves a concurrent peer running', { timeout: 60_000 }, async (t) => {
  const model = createModel()
  t.teardown(() => model.unload())
  await model.load()
  const cancelled = await model.run(prompt, {
    generationParams: { ...generationParams, predict: 512 }
  })
  let cancelling
  cancelled.onUpdate(() => {
    cancelling ??= cancelled.cancel()
  })
  const peer = await model.run(prompt, { generationParams })
  await Promise.all([cancelled.await(), peer.await()])
  await cancelling
  t.ok(cancelling, 'cancel reached an active response')
  t.ok(peer.stats.generatedTokens > 0, 'peer completes')
  t.ok(peer.output.join('').length > 0)
})

test(
  'single-slot busy contract and persistent cache operations',
  { timeout: 60_000 },
  async (t) => {
    const model = createModel(1)
    const key = path.join(os.tmpdir(), `qvac-server-poc-${Date.now()}.bin`)
    t.teardown(async () => {
      await model.unload()
      fs.rmSync(key, { force: true })
    })
    await model.load()
    const active = await model.run(prompt, {
      generationParams: { ...generationParams, predict: 512 }
    })
    // Queued cancellation rejects before a native request starts; observe it
    // before cancel() can deliver that error on a fast runner.
    const activeDone = active.await().then(
      () => null,
      (error) => error
    )
    try {
      await model.run(prompt, { generationParams })
      t.fail('busy request was accepted')
    } catch (error) {
      t.is(error.code, 'RUN_BUSY')
    }
    await active.cancel()
    const cancellationError = await activeDone
    t.ok(
      cancellationError === null || cancellationError.message === 'Job cancelled',
      'cancel completes an active request or reports queued cancellation'
    )
    const cached = await model.run(prompt, { cacheKey: key, generationParams })
    await cached.await()
    await model.saveCache(key)
    t.ok(fs.existsSync(key), 'saveCache persists the named conversation')
    await model.discardCache(key)
    await t.exception(model.saveCache('unused'), /no conversation is cached/)
    const recovery = await model.run(prompt, { generationParams })
    await recovery.await()
    t.ok(recovery.stats.generatedTokens > 0, 'cache operations leave the engine usable')
  }
)

test('batch streaming and fit retain the JS contract', { timeout: 60_000 }, async (t) => {
  const model = createModel(2)
  t.teardown(() => model.unload())
  await model.load()
  const response = await model.run([
    { id: 'first', prompt, runOptions: { generationParams } },
    { id: 'second', prompt, runOptions: { generationParams } }
  ])
  const streamed = new Set()
  response.onUpdate(({ id }) => streamed.add(id))
  const result = await response.await()
  t.alike(
    result.map(({ id }) => id),
    ['first', 'second'],
    'batch result order'
  )
  t.alike([...streamed].sort(), ['first', 'second'], 'both sequences stream')
  t.ok(
    result.every(({ output }) => output.length > 0),
    'both sequences complete'
  )
  const fit = await LlmLlamacpp.assessFit({ modelPath, config: { device: 'cpu' } })
  t.is(fit.reason, 'cpu-load', 'fit recognizes a CPU load')
})
