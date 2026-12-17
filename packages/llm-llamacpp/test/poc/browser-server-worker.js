'use strict'

const Llm = require('../../index.js')
const binding = require('../../binding.browser.js')

const history = [{ role: 'user', content: 'Repeat green with a space after each word.' }]
const grammar = 'root ::= "green " root'
const fourGiB = 4 * 1024 ** 3

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function observeWasmMemory() {
  let memory
  let initialBytes
  // Observe the actual memory exported by Emscripten's module before the addon loads a model.
  for (const method of ['instantiateStreaming', 'instantiate']) {
    const instantiate = WebAssembly[method]
    WebAssembly[method] = async (...args) => {
      const result = await instantiate(...args)
      const instance = result.instance ?? result
      memory = Object.values(instance.exports).find((value) => value instanceof WebAssembly.Memory)
      initialBytes = memory?.buffer.byteLength
      return result
    }
  }
  return () => {
    assert(memory, 'Could not observe the Wasm engine memory')
    return { initialBytes, currentBytes: memory.buffer.byteLength }
  }
}

function observeGpuDevice() {
  const { GPUAdapter } = globalThis
  assert(typeof GPUAdapter === 'function', 'WebGPU adapters are unavailable in the Worker')
  const { requestDevice } = GPUAdapter.prototype
  let deviceInfo
  GPUAdapter.prototype.requestDevice = async function (...args) {
    const device = await requestDevice.apply(this, args)
    if (device.features.has('shader-f16')) {
      const { vendor, architecture, description, isFallbackAdapter } = this.info
      deviceInfo = { vendor, architecture, description, isFallbackAdapter, shaderF16: true }
    }
    return device
  }
  return () => deviceInfo
}

async function stageModel(url, name) {
  const root = await navigator.storage.getDirectory()
  const file = await root.getFileHandle(name, { create: true })
  const response = await fetch(url)
  assert(response.ok, `Could not fetch ${url} (${response.status})`)
  await response.body.pipeTo(await file.createWritable())
}

async function start(model, predict, prompt = history, outputGrammar = grammar, runOptions) {
  const response = await model.run(prompt, {
    ...runOptions,
    generationParams: { predict, temp: 0, seed: 7, reasoning_budget: 0, grammar: outputGrammar }
  })
  let output = ''
  let settled = false
  let first
  const started = new Promise((resolve) => {
    first = resolve
  })
  response.onUpdate((chunk) => {
    if (chunk) first()
    output += chunk
  })
  const done = response
    .await()
    .then(
      () => ({ output, stats: response.stats }),
      (error) => ({ error })
    )
    .finally(() => {
      settled = true
    })
  return {
    response,
    done,
    started: Promise.race([started, done]),
    isRunning: () => !!output && !settled
  }
}

function verify(job, predict, device) {
  if (job.error) throw job.error
  assert(/^(green )+g?r?e?e?n? ?$/.test(job.output), `Unexpected streamed output ${job.output}`)
  assert(job.stats.generatedTokens === predict, `Expected ${predict} generated tokens`)
  assert(job.stats.backendDevice === device, `Expected ${device}, got ${job.stats.backendDevice}`)
  return job
}

function verifyGpu(adapter, nvidia) {
  assert(adapter?.isFallbackAdapter === false, 'Expected a hardware WebGPU adapter with shader-f16')
  if (nvidia) assert(adapter.vendor === 'nvidia', `Expected NVIDIA, got ${adapter.vendor}`)
}

async function colorImage(color) {
  const canvas = new globalThis.OffscreenCanvas(224, 224)
  const context = canvas.getContext('2d')
  context.fillStyle = color
  context.fillRect(0, 0, canvas.width, canvas.height)
  const type = color === 'red' ? 'image/png' : 'image/jpeg'
  return new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer())
}

function colorPrompt(content) {
  return [
    { role: 'user', type: 'media', content },
    { role: 'user', content: 'What is the dominant color? Reply with one word, red or blue.' }
  ]
}

function verifyCorruptImage(error) {
  const { name, message, code } = error ?? {}
  assert(code === '[ General :: InvalidArgument ]', `Unexpected corrupt-image code: ${code}`)
  assert(
    message ===
      '[ImagePixelLimit] Unsupported or corrupt image: cannot determine dimensions before decoding.',
    `Unexpected corrupt-image error: ${message}`
  )
  return { name, message, code }
}

async function runImages(device) {
  await stageModel('/projector.gguf', 'browser-projector.gguf')
  const model = new Llm({
    files: { model: ['/browser-poc.gguf'], projectionModel: '/browser-projector.gguf' },
    config: {
      device,
      'ctx-size': '4096',
      threads: '1',
      'batch-size': '256',
      'image-tile-mode': 'disabled',
      'cache-share-across-keys': 'off'
    },
    opts: { stats: true }
  })
  const orderedImages = (first, second) => [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Consider these two images in order. First image:' },
        { type: 'media', content: first },
        { type: 'text', text: 'Second image:' },
        { type: 'media', content: second },
        { type: 'text', text: 'What color is the first image? Reply with one word, red or blue.' }
      ]
    }
  ]
  const classifyImages = (prompt) => start(model, 8, prompt, 'root ::= "red" | "blue"')
  async function checkImage(prompt, expected, tiles) {
    const result = await (await classifyImages(prompt)).done
    if (result.error) throw result.error
    assert(result.output.trim() === expected, `Expected ${expected}, got ${result.output}`)
    assert(
      result.stats.backendDevice === device,
      `Expected ${device}, got ${result.stats.backendDevice}`
    )
    assert(
      result.stats.visionEncodeTiles === tiles,
      `Expected ${tiles} image tiles, got ${result.stats.visionEncodeTiles}`
    )
    return result
  }
  try {
    await model.load()
    const malformed = await classifyImages(colorPrompt(new Uint8Array([1, 2, 3])))
    const invalidImage = verifyCorruptImage((await malformed.done).error)
    const [red, blue] = await Promise.all([colorImage('red'), colorImage('blue')])
    const single = await checkImage(colorPrompt(red), 'red', 1)
    const ordered = await checkImage(orderedImages(red, blue), 'red', 2)
    const reversed = await checkImage(orderedImages(blue, red), 'blue', 2)
    return { invalidImage, single, ordered, reversed }
  } finally {
    await model.unload()
  }
}

async function runImageCache(device, cachePhase) {
  const root = await navigator.storage.getDirectory()
  const state = (name) => `image-cache-${name}.bin`
  const [red, blue] = await Promise.all([colorImage('red'), colorImage('blue')])
  const first = colorPrompt(red)
  const followUp = [
    ...first,
    { role: 'assistant', content: 'red' },
    {
      role: 'user',
      content: 'Look at the image again. Is it red or blue? Reply with just the color.'
    }
  ]
  async function withModel(work, parallel = 1) {
    const model = new Llm({
      files: { model: ['/browser-poc.gguf'], projectionModel: '/browser-projector.gguf' },
      config: {
        device,
        parallel: String(parallel),
        'ctx-size': '4096',
        threads: '1',
        'batch-size': '256',
        'image-tile-mode': 'disabled',
        'cache-share-across-keys': 'off'
      },
      opts: { stats: true }
    })
    try {
      await model.load()
      return await work(model)
    } finally {
      await model.unload()
    }
  }
  async function run(model, prompt, options) {
    const job = await start(model, 8, prompt, 'root ::= "red" | "blue"', options)
    const result = await job.done
    if (result.error) throw result.error
    assert(
      result.stats.backendDevice === device,
      `Expected ${device}, got ${result.stats.backendDevice}`
    )
    return result
  }
  async function fileInfo(name) {
    const handle = await root.getFileHandle(state(name))
    const file = await handle.getFile()
    const bytes = new Uint8Array(
      await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    )
    return {
      size: file.size,
      sha256: Array.from(bytes, (c) => c.toString(16).padStart(2, '0')).join('')
    }
  }
  function expected(result, color, label) {
    assert(result.output.trim() === color, `${label}: expected ${color}, got ${result.output}`)
  }
  if (cachePhase === 'write') {
    const result = await withModel(async (model) => {
      const explicit = await run(model, first, { cacheKey: state('explicit') })
      expected(explicit, 'red', 'explicit seed')
      await model.saveCache(state('explicit'))
      const saved = await fileInfo('explicit')
      const automatic = await run(model, first, { cacheKey: state('auto') })
      expected(automatic, 'red', 'autosave seed')
      return { explicit, automatic, saved }
    })
    return { ...result, autosaved: await fileInfo('auto') }
  }
  const coldRed = await withModel((model) =>
    run(model, followUp, { cacheKey: state('cold-red'), ephemeral: true })
  )
  const coldBlue = await withModel((model) =>
    run(model, colorPrompt(blue), { cacheKey: state('cold-blue'), ephemeral: true })
  )
  expected(coldRed, 'red', 'cold red continuation')
  expected(coldBlue, 'blue', 'cold blue')
  const explicit = await withModel((model) => run(model, followUp, { cacheKey: state('explicit') }))
  const automatic = await withModel((model) => run(model, followUp, { cacheKey: state('auto') }))
  for (const [label, warm] of Object.entries({ explicit, automatic })) {
    expected(warm, 'red', label)
    assert(
      warm.output === coldRed.output,
      `${label}: resumed answer differs from the cold continuation`
    )
    assert(
      warm.stats.promptTokens < coldRed.stats.promptTokens,
      `${label}: resumed image did not reduce evaluated prompt tokens (${warm.stats.promptTokens} vs ${coldRed.stats.promptTokens})`
    )
  }
  const changedImage = await withModel((model) =>
    run(model, colorPrompt(blue), { cacheKey: state('explicit') })
  )
  expected(changedImage, 'blue', 'changed image on same key')
  assert(
    changedImage.output === coldBlue.output,
    'A changed image reused red content from the prior image'
  )
  assert(
    changedImage.stats.promptTokens === coldBlue.stats.promptTokens,
    'A changed image reused prompt work from the prior image'
  )
  const concurrent = await withModel(
    (model) =>
      Promise.all([
        run(model, colorPrompt(red), { cacheKey: state('parallel-red'), ephemeral: true }),
        run(model, colorPrompt(blue), { cacheKey: state('parallel-blue'), ephemeral: true })
      ]),
    2
  )
  expected(concurrent[0], 'red', 'concurrent red')
  expected(concurrent[1], 'blue', 'concurrent blue')
  for (const { stats } of concurrent) {
    assert(
      !('visionEncodeMs' in stats) && !('visionEncodeTiles' in stats),
      'Concurrent vision stats exposed serial-only counters'
    )
  }
  return { coldRed, coldBlue, explicit, automatic, changedImage, concurrent }
}

function batchItem(id, predict, prompt = history, outputGrammar = grammar) {
  return {
    id,
    prompt,
    runOptions: {
      generationParams: { predict, temp: 0, seed: 7, reasoning_budget: 0, grammar: outputGrammar }
    }
  }
}

async function startBatch(model, items) {
  const response = await model.run(items)
  const { ids } = response
  assert(ids.length === items.length, `Expected ${items.length} sequence IDs, got ${ids}`)
  assert(new Set(ids).size === ids.length, `Duplicate sequence IDs in ${ids}`)
  for (const [index, item] of items.entries()) {
    if (item.id) assert(ids[index] === item.id, `Expected ${item.id} at position ${index}`)
    else assert(/^batch-\d+$/.test(ids[index]), `Expected an assigned ID, got ${ids[index]}`)
  }

  const chunks = new Map()
  const events = []
  let firstChunk
  let allStreaming
  const first = new Promise((resolve) => {
    firstChunk = resolve
  })
  const all = new Promise((resolve) => {
    allStreaming = resolve
  })
  response.onUpdate(({ id, chunk }) => {
    events.push('output')
    chunks.set(id, (chunks.get(id) ?? '') + chunk)
    if (chunk) firstChunk()
    if (ids.every((id) => chunks.get(id))) allStreaming()
  })
  response.on('stats', () => events.push('stats'))
  response.on('end', () => events.push('end'))
  response.on('error', () => events.push('error'))
  const done = response.await().then(
    (results) => ({ results, stats: response.stats }),
    (error) => ({ error })
  )
  return {
    response,
    ids,
    chunks,
    events,
    done,
    first: Promise.race([first, done]),
    all: Promise.race([all, done]),
    active: () => !events.includes('end') && !events.includes('error')
  }
}

async function rejection(action) {
  try {
    await action()
  } catch (error) {
    return { name: error.name, message: error.message, code: error.code ?? null }
  }
  throw new Error('Expected a rejection')
}

function verifyBatchEvents(job, terminal) {
  const { events } = job
  assert(events.at(-1) === terminal, `Expected final ${terminal} event, got ${events.at(-1)}`)
  const expected = terminal === 'end' ? 'stats,end' : 'error'
  const actual = events.filter((event) => event !== 'output').join(',')
  assert(actual === expected, `Expected ${expected} response events, got ${actual}`)
  for (const id of job.chunks.keys()) {
    assert(job.ids.includes(id), `Unexpected output for ${id} routed to ${job.ids}`)
  }
}

async function verifyBatch(job, device, predict) {
  const { results, stats, error } = await job.done
  if (error) throw error
  verifyBatchEvents(job, 'end')
  assert(results.length === job.ids.length, `Missing results for ${job.ids}`)
  for (const [index, { id, output }] of results.entries()) {
    assert(id === job.ids[index], `Result ${id} at position ${index} is out of order`)
    assert(output === (job.chunks.get(id) ?? ''), `${id} result did not match its streamed output`)
  }
  assert(stats.backendDevice === device, `Expected ${device}, got ${stats.backendDevice}`)
  assert(stats.generatedTokens > 0, `Expected generated tokens for ${job.ids}`)
  if (predict !== undefined) {
    assert(
      stats.generatedTokens === predict,
      `Expected ${predict} generated tokens, got ${stats.generatedTokens}`
    )
    assert(
      stats.stopReason === 'predictionLimit',
      `Expected a prediction limit, got ${stats.stopReason}`
    )
  }
  return { results, stats }
}

async function runBatchSuite(device, vision) {
  if (vision) await stageModel('/projector.gguf', 'browser-projector.gguf')
  const modelFor = (parallel) =>
    new Llm({
      files: {
        model: ['/browser-poc.gguf'],
        ...(vision && { projectionModel: '/browser-projector.gguf' })
      },
      config: {
        device,
        parallel: String(parallel),
        'ctx-size': vision ? '4096' : '2048',
        threads: '1',
        'batch-size': vision ? '256' : '64',
        'image-tile-mode': 'disabled',
        'cache-share-across-keys': 'off'
      },
      opts: { stats: true }
    })
  if (!vision) {
    const sequential = modelFor(1)
    try {
      await sequential.load()
      const error = await rejection(() => sequential.run([batchItem('sequential', 8)]))
      assert(
        /parallel >= 2/.test(error.message),
        `Unexpected sequential batch refusal: ${error.message}`
      )
    } finally {
      await sequential.unload()
    }
  }

  const model = modelFor(4)
  try {
    await model.load()
    if (vision) {
      const red = batchItem(
        'red',
        8,
        colorPrompt(await colorImage('red')),
        'root ::= "red" | "blue"'
      )
      const text = batchItem('green', 16)
      const mixed = await verifyBatch(await startBatch(model, [text, red]), device)
      assert(
        mixed.results[1].output.trim() === 'red',
        'Nonzero image prompt produced the wrong answer'
      )
      assert(/^(green )+/.test(mixed.results[0].output), 'Image data leaked into the text prompt')
      assert(
        !('stopReason' in mixed.stats),
        'Prompts with different stop reasons should omit the group reason'
      )
      const reversed = await verifyBatch(await startBatch(model, [red, text]), device)
      assert(
        reversed.results[0].output.trim() === 'red',
        'First image prompt produced the wrong answer'
      )
      assert(
        reversed.results[1].output === mixed.results[0].output,
        'Image position changed the text output'
      )
      for (const { stats } of [mixed, reversed]) {
        assert(
          stats.generatedTokens === 17,
          `Expected 17 mixed tokens, got ${stats.generatedTokens}`
        )
        assert(!('visionEncodeTiles' in stats), 'Group statistics included per-image tile counts')
      }
      const invalid = batchItem('invalid', 8, colorPrompt(new Uint8Array([1, 2, 3])))
      const unrelated = await startBatch(model, [batchItem('unrelated', 15)])
      const invalidImage = verifyCorruptImage(await rejection(() => model.run([text, invalid])))
      const completed = await verifyBatch(unrelated, device, 15)
      const recovered = await verifyBatch(
        await startBatch(model, [text, { ...red, id: invalid.id }]),
        device
      )
      assert(
        recovered.results[1].output.trim() === 'red',
        'Image batch did not recover after an invalid item'
      )
      return { mixed, reversed, invalidImage, completed, recovered }
    }

    const [first, second] = await Promise.all([
      startBatch(model, [
        batchItem('alpha', 28),
        batchItem('beta', 13, history, 'root ::= "blue " root')
      ]),
      startBatch(model, [
        batchItem('gamma', 20, history, 'root ::= "red " root'),
        batchItem('delta', 8, history, 'root ::= "yellow " root')
      ])
    ])
    await Promise.all([first.all, second.all])
    assert(
      first.active() && second.active(),
      'Both groups must stream before either group finishes'
    )
    const [ordered, concurrent] = await Promise.all([
      verifyBatch(first, device, 41),
      verifyBatch(second, device, 28)
    ])
    const expectedPrefixes = { alpha: 'green', beta: 'blue', gamma: 'red', delta: 'yellow' }
    for (const { id, output } of [...ordered.results, ...concurrent.results]) {
      assert(output.startsWith(expectedPrefixes[id]), `${id} received another prompt's output`)
    }
    for (const { stats } of [ordered, concurrent]) {
      assert(stats.promptTokens > 0, 'A first-use group must report evaluated prompt tokens')
      assert(
        stats.avgConcurrentSeq > 1 && stats.avgConcurrentSeq <= 4,
        `Unexpected concurrency: ${stats.avgConcurrentSeq}`
      )
    }

    const [victim, peer] = await Promise.all([
      startBatch(model, [batchItem('alpha', 144), batchItem('beta', 144)]),
      startBatch(model, [batchItem('gamma', 30), batchItem('delta', 22)])
    ])
    await Promise.all([victim.all, peer.all])
    assert(victim.active() && peer.active(), 'Both groups must be streaming at cancellation')
    await victim.response.cancel()
    const cancelled = await verifyBatch(victim, device)
    assert(cancelled.stats.generatedTokens < 288, 'The group finished without cancellation')
    assert(
      cancelled.stats.stopReason === 'none',
      'Active cancellation changed the group stop reason'
    )
    const survivor = await verifyBatch(peer, device, 52)

    const full = await startBatch(
      model,
      Array.from({ length: 4 }, (_, i) => batchItem(`full-${i}`, 96))
    )
    await full.all
    assert(full.active(), 'The four sequences must still be occupying slots')
    const busy = await rejection(() => model.run(history, { rejectWhenBusy: true }))
    assert(busy.code === 'RUN_BUSY', `Expected RUN_BUSY for a full sequence pool, got ${busy.code}`)
    const queued = await startBatch(model, [batchItem('queued', 24), batchItem('queued-peer', 24)])
    await queued.response.cancel()
    const queueCancel = await rejection(() => queued.response.await())
    assert(queued.chunks.size === 0, 'A wholly queued group emitted output after cancellation')
    const queuedSingle = await startBatch(model, [batchItem('queued-single', 24)])
    await queuedSingle.response.cancel()
    const queuedSingleResult = await queuedSingle.done
    if (queuedSingleResult.error) throw queuedSingleResult.error
    assert(
      queuedSingleResult.results[0].output === '',
      'A cancelled queued single item produced output'
    )
    const queuedStats = queuedSingleResult.stats
    for (const field of ['generatedTokens', 'promptTokens', 'CacheTokens']) {
      assert(queuedStats[field] === 0, `A cancelled queued single item reported ${field}`)
    }
    assert(!('stopReason' in queuedStats), 'A cancelled queued single item reported a stop reason')
    const fullResult = await verifyBatch(full, device, 384)

    // An idle model must accept a group wider than the available slots even with fail-fast on.
    const overflowItems = Array.from({ length: 5 }, (_, i) => batchItem(`overflow-${i}`, 96))
    overflowItems[0].runOptions.rejectWhenBusy = true
    const overflow = await startBatch(model, overflowItems)
    await overflow.first
    assert(
      overflow.active() && overflow.chunks.size < 5,
      'Need an active group with a prompt still queued'
    )
    await overflow.response.cancel()
    const overflowCancel = await rejection(() => overflow.response.await())
    for (const error of [queueCancel, overflowCancel]) {
      // As on the native route, a cancellation carries only its message.
      assert(error.code === null, `Unexpected code for queued batch: ${error.code}`)
      assert(error.message.includes('request cancelled before it could run'), error.message)
    }
    const recovered = await verifyBatch(
      await startBatch(model, [batchItem('queued', 7), batchItem(undefined, 9)]),
      device,
      16
    )
    for (const job of [first, second, victim, peer, full, queuedSingle]) {
      verifyBatchEvents(job, 'end')
    }
    for (const job of [queued, overflow]) verifyBatchEvents(job, 'error')

    // The short prompt fits a 512-token slot, but its positive generation budget does not.
    const overBudget = await startBatch(model, [
      batchItem('valid-first', 8),
      batchItem('over-budget', 512)
    ])
    const budgetError = await rejection(() => overBudget.response.await())
    assert(
      budgetError.code === '[ General :: InvalidArgument ]',
      `Unexpected generation budget error: ${budgetError.message}`
    )
    verifyBatchEvents(overBudget, 'error')
    assert(overBudget.chunks.size === 0, 'An invalid group leaked output from its valid item')
    const afterBudgetError = await verifyBatch(
      await startBatch(model, [batchItem('valid-first', 8), batchItem('over-budget', 9)]),
      device,
      17
    )

    const snapshot = await startBatch(model, [
      batchItem('snapshot-a', 144),
      batchItem('snapshot-b', 144)
    ])
    await snapshot.all
    assert(snapshot.active(), 'The group must be streaming at global cancellation')
    const cancelling = model.cancel()
    const afterCancel = await startBatch(model, [batchItem('after-cancel', 8)])
    await cancelling
    const snapshotResult = await verifyBatch(snapshot, device)
    assert(
      snapshotResult.stats.generatedTokens < 288,
      'Global cancellation did not stop the live group'
    )
    const afterCancelResult = await verifyBatch(afterCancel, device, 8)

    const unloading = await startBatch(model, [
      batchItem('unload-a', 144),
      batchItem('unload-b', 144)
    ])
    await unloading.all
    assert(unloading.active(), 'The group must be streaming at unload')
    await model.unload()
    const unloadResult = await verifyBatch(unloading, device)
    assert(unloadResult.stats.generatedTokens < 288, 'Unload did not stop the live group')

    return {
      ordered,
      concurrent,
      cancelled,
      survivor,
      busy,
      queueCancel,
      queuedSingleResult,
      fullResult,
      overflowCancel,
      recovered,
      budgetError,
      afterBudgetError,
      snapshotResult,
      afterCancelResult,
      unloadResult
    }
  } finally {
    await model.unload()
  }
}

async function runFitChecks(device, suite, budgetMib, vision) {
  const modelPath = '/browser-poc.gguf'
  const gpu = { device: 'gpu' }
  const fitOff = { ...gpu, fit: 'off' }
  if (suite === 'assess') {
    const root = await navigator.storage.getDirectory()
    const corrupt = await (
      await root.getFileHandle('not-gguf.bin', { create: true })
    ).createWritable()
    await corrupt.write(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
    await corrupt.close()
    const assess = (options = {}) => Llm.assessFit({ modelPath, config: gpu, ...options })
    const expect = async (reason, options) => {
      const result = await assess(options)
      assert(
        result.status === 'unknown' && result.reason === reason,
        `Expected ${reason}, got ${JSON.stringify(result)}`
      )
      assert(
        result.devices.length === 0 && Object.keys(result.stats).length === 0,
        'An unknown fit included placement data'
      )
      return result
    }
    const rejected = async (options, matcher, type) => {
      const error = await rejection(() => assess(options))
      assert(matcher.test(error.message), `Unexpected assessFit error: ${error.message}`)
      if (type) assert(error.name === type, `Expected ${type}, got ${error.name}`)
      return error
    }
    const result = {
      omitted: await expect('measurement-failed'),
      nullBudget: await expect('measurement-failed', { minCtxSize: null, marginBytes: null }),
      zeroBudget: await expect('measurement-failed', { minCtxSize: 0, marginBytes: 0 }),
      enabled: await expect('measurement-failed', { minCtxSize: 8192, marginBytes: 1024 ** 2 }),
      disabled: await expect('fit-disabled', { config: fitOff }),
      loraPriority: await expect('lora-adapter', {
        config: { ...fitOff, lora: '/not-downloaded.gguf' },
        minCtxSize: NaN,
        marginBytes: -1
      }),
      cpuPriority: await expect('cpu-load', {
        modelPath: '/not-gguf.bin',
        config: { device: 'cpu', 'ctx-size': 'invalid' },
        marginBytes: NaN
      }),
      cpuShape: await rejected(
        { config: { device: 'cpu' }, marginBytes: '1' },
        /must be a number/,
        'TypeError'
      ),
      malformed: await rejected({ modelPath: '/not-gguf.bin', config: fitOff }, /GGUF metadata/),
      serverOption: await rejected({ config: { ...gpu, port: '8080' } }, /invalid argument: --port/)
    }
    if (vision) {
      await stageModel('/projector.gguf', 'fit-projector.gguf')
      result.projectorOption = await rejected(
        { config: { ...gpu, mmproj: '/fit-projector.gguf' } },
        /invalid argument: --mmproj/
      )
    }
    result.invalid = {}
    for (const key of ['minCtxSize', 'marginBytes']) {
      for (const budget of [-1, NaN, Infinity, -Infinity]) {
        result.invalid[`${key}:${budget}`] = await rejected(
          { config: fitOff, [key]: budget },
          new RegExp(`${key} must be a non-negative`)
        )
      }
    }
    return result
  }

  const common = {
    device,
    parallel: '1',
    threads: '1',
    'batch-size': '32',
    'ubatch-size': '32',
    verbosity: '2',
    'log-verbosity': '4'
  }
  async function place(options) {
    const messages = []
    binding.setLogger((_priority, line) => messages.push(line))
    const model = new Llm({
      files: { model: [modelPath] },
      config: { ...common, ...options },
      opts: { stats: true }
    })
    try {
      await model.load()
      const generated = verify(await (await start(model, 8)).done, 8, device)
      const logs = messages.join('\n')
      const projection =
        /projected to use\s+(\d+) MiB of device memory vs\.\s+(\d+) MiB of free device memory/.exec(
          logs
        )
      const fitted = /fit completed in .*?n_gpu_layers\s*=\s*(-?\d+), n_ctx\s*=\s*(\d+)/.exec(logs)
      const finalContext = [...logs.matchAll(/llama_context:\s+n_ctx\s*=\s*(\d+)/g)].at(-1)
      const offloaded = [...logs.matchAll(/offloaded\s+(\d+)\/(\d+) layers to GPU/g)].at(-1)
      const outputs = [...logs.matchAll(/llama_context:\s+n_outputs_max\s*=\s*(\d+)/g)].at(-1)
      const outputsPerSeq = [
        ...logs.matchAll(/llama_context:\s+n_outputs_max_per_seq\s*=\s*(\d+)/g)
      ].at(-1)
      assert(
        projection && fitted && finalContext && offloaded && outputs && outputsPerSeq,
        `Missing fit or loaded context/placement logs: ${logs.slice(-1800)}`
      )
      assert(Number(outputs[1]) === 32, `Expected 32 reserved output rows, got ${outputs[1]}`)
      return {
        projectedMiB: Number(projection[1]),
        freeMiB: Number(projection[2]),
        fittedLayers: Number(fitted[1]),
        fittedContext: Number(fitted[2]),
        context: Number(finalContext[1]),
        layers: Number(offloaded[1]),
        totalLayers: Number(offloaded[2]),
        outputs: Number(outputs[1]),
        outputsPerSeq: Number(outputsPerSeq[1]),
        generated
      }
    } finally {
      await model.unload()
    }
  }
  const calibration = await place({ 'ctx-size': '4096', 'gpu-layers': '999', 'fit-target': '0' })
  assert(
    calibration.freeMiB > budgetMib && calibration.projectedMiB > budgetMib,
    `A ${budgetMib} MiB budget does not constrain this model's ${calibration.projectedMiB} MiB projection`
  )
  const reserveMiB = calibration.freeMiB - budgetMib
  const cases = [
    ['default-floor', { 'ctx-size': '0' }, 4096],
    ['ctx-first', { 'ctx-size': '0', 'fit-ctx': '8192' }, 8192],
    ['floor-first', { 'fit-ctx': '8192', 'ctx-size': '0' }, 8192],
    ['pinned-context', { 'ctx-size': '6144', 'fit-ctx': '8192' }, 6144]
  ]
  const loads = {}
  for (const [name, options, expected] of cases) {
    const loaded = await place({ 'fit-target': String(reserveMiB), ...options })
    assert(
      loaded.fittedContext === expected && loaded.context === expected,
      `${name}: expected ${expected}, fitted ${loaded.fittedContext} and loaded ${loaded.context}`
    )
    assert(
      loaded.layers === loaded.fittedLayers &&
        loaded.layers > 0 &&
        loaded.layers < loaded.totalLayers,
      `${name}: expected an actually loaded partial offload, fitted ${loaded.fittedLayers} and loaded ${loaded.layers}/${loaded.totalLayers}`
    )
    loads[name] = loaded
  }
  return { budgetMib, reserveMiB, calibration, loads }
}

async function runTraining(device, phase) {
  const modelPath = '/browser-poc.gguf'
  const adapterName = 'trained-lora-adapter.gguf'
  const adapterPath = `/training-output/${adapterName}`
  const datasetPath = '/training.txt'
  const checkpointName = 'training-checkpoints'
  const pausing = phase === 'pause'
  const resuming = phase === 'resume'
  const reading = phase === 'read'
  const root = await navigator.storage.getDirectory()

  if (phase === 'complete' || pausing) {
    await stageModel('/model.gguf', modelPath.slice(1))
    const dataset = await root.getFileHandle(datasetPath.slice(1), { create: true })
    const writer = await dataset.createWritable()
    const line =
      'Once upon a time a little child learned to read and write. The child liked books and stories.\n'
    await writer.write(line.repeat(pausing ? 7 : 3))
    await writer.close()
  }

  const model = new Llm({
    files: { model: [modelPath] },
    config: {
      device,
      'ctx-size': '256',
      threads: '1',
      ...(device === 'cpu' ? { 'cache-type-k': 'f32', 'cache-type-v': 'f32' } : {}),
      ...(reading ? { lora: adapterPath } : {})
    },
    opts: { stats: true }
  })

  async function savedAdapter() {
    const directory = await root.getDirectoryHandle('training-output')
    const file = await (await directory.getFileHandle(adapterName)).getFile()
    assert(
      file.size > 4 && (await file.slice(0, 4).text()) === 'GGUF',
      'Missing persisted GGUF adapter'
    )
    const hash = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    const sha256 = Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('')
    return { bytes: file.size, sha256 }
  }

  async function pauseStep() {
    const checkpoints = await root.getDirectoryHandle(checkpointName)
    for await (const [name, entry] of checkpoints.entries()) {
      const match = /^pause_checkpoint_step_(\d+)$/.exec(name)
      if (!match || entry.kind !== 'directory') continue
      const marker = await entry.getFileHandle('.qvac-complete')
      assert((await marker.getFile()).size > 5, 'Pause checkpoint lacks a completion marker')
      return Number(match[1])
    }
    throw new Error('Training did not persist a pause checkpoint')
  }

  try {
    await model.load()
    if (reading) {
      const inference = verify(await (await start(model, 8)).done, 8, device)
      return { savedAdapter: await savedAdapter(), inference }
    }

    const resumedFrom = resuming ? await pauseStep() : undefined
    const handle = await model.finetune({
      trainDatasetDir: datasetPath,
      outputParametersDir: '/training-output',
      checkpointSaveDir: `/${checkpointName}`,
      numberOfEpochs: pausing || resuming ? 2 : 1,
      contextLength: 32,
      batchSize: 32,
      microBatchSize: 16,
      loraRank: 2,
      loraAlpha: 4,
      loraSeed: 42,
      validation: { type: 'none' }
    })
    const steps = []
    let paused
    handle.on('stats', ({ global_steps: step }) => {
      steps.push(step)
      if (pausing && step === 2 && !paused) paused = model.pause()
    })
    const result = await handle.await()
    const inference = verify(await (await start(model, 8)).done, 8, device)
    assert(
      steps.length > 0 && steps.every((step, i) => !i || step >= steps[i - 1]),
      'Invalid training progress'
    )
    if (pausing) {
      assert(paused && result.status === 'PAUSED', 'Expected training to pause at the second step')
      await paused
      const step = await pauseStep()
      assert(step === 2, `Expected pause checkpoint step 2, got ${step}`)
      return { result, step, steps, inference }
    }
    assert(result.status === 'COMPLETED', 'Training did not complete')
    assert(
      Number.isFinite(result.stats.train_loss) && result.stats.train_loss > 0,
      'Invalid training loss'
    )
    if (resuming) assert(steps[0] > resumedFrom, 'Training restarted before the saved step')
    return { result, resumedFrom, steps, inference, savedAdapter: await savedAdapter() }
  } finally {
    await model.unload()
  }
}

// Modeled on test/integration/generation-params.test.js: a router prompt that the
// model continues from an open assistant message.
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
const ROUTER_PARAMS = { continue_final_message: true, predict: 1, temp: 0, reasoning_budget: 0 }
const ANIMALS_PROMPT = [
  { role: 'system', content: 'You are a helpful assistant.' },
  { role: 'user', content: 'List three random animals.' }
]

function failure(error) {
  return { name: error?.name, code: error?.code ?? null, message: error?.message ?? String(error) }
}

// Records where a request fails: when run() is called, when awaiting the response, or not at all.
async function outcome(model, prompt, generationParams) {
  let response
  try {
    // A batch takes its options per item, so it gets no request-level options.
    response = generationParams
      ? await model.run(prompt, { generationParams })
      : await model.run(prompt)
  } catch (error) {
    return { phase: 'run', ...failure(error) }
  }
  let output = ''
  response.onUpdate((chunk) => {
    output += chunk
  })
  try {
    await response.await()
  } catch (error) {
    return { phase: 'await', output, ...failure(error) }
  }
  return { phase: 'none', output, generatedTokens: response.stats?.generatedTokens }
}

async function withLogprobs(model, prompt, generationParams) {
  const response = await model.run(prompt, { generationParams })
  const events = []
  response.on('logprobs', (entry) => events.push(entry))
  let output = ''
  response.onUpdate((chunk) => {
    output += chunk
  })
  await response.await()
  return { output, events, kept: response.logprobs, stats: response.stats }
}

async function runGenerationParams(device) {
  const checks = []
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, ...(detail ? { detail } : {}) })
  const create = (config = {}) =>
    new Llm({
      files: { model: ['/browser-poc.gguf'] },
      config: { device, 'ctx-size': '1024', threads: '1', 'batch-size': '32', ...config },
      opts: { stats: true }
    })
  const ids = (entries) => entries.map((e) => [e.id, e.topLogprobs.map((top) => top.id)])
  const observed = {}

  const single = create()
  try {
    await single.load()
    // top_logprobs on one request
    const logprobs = await withLogprobs(single, ROUTER_PROMPT, {
      ...ROUTER_PARAMS,
      top_logprobs: 5
    })
    const [entry] = logprobs.events
    observed.topLogprobs = {
      output: logprobs.output,
      events: logprobs.events,
      backendDevice: logprobs.stats.backendDevice
    }
    check('one logprobs event for the one generated token', logprobs.events.length === 1)
    check('backend device', logprobs.stats.backendDevice === device, logprobs.stats.backendDevice)
    if (entry) {
      check('five top tokens', entry.topLogprobs.length === 5)
      check('greedy token is the most likely', entry.topLogprobs[0]?.id === entry.id)
      check('greedy logprob is the top logprob', entry.topLogprobs[0]?.logprob === entry.logprob)
      check('the event names the output token', logprobs.output === entry.text)
      let total = 0
      entry.topLogprobs.forEach(({ logprob, text }, i) => {
        check(`top ${i} logprob is at most 0`, logprob <= 0, logprob)
        if (i > 0) check(`top ${i} sorted`, logprob <= entry.topLogprobs[i - 1].logprob)
        check(`top ${i} has text`, text.length > 0)
        total += Math.exp(logprob)
      })
      check('top probabilities sum to at most 1', total <= 1 + 1e-5, total)
    }
    check(
      'response.logprobs holds the streamed entries',
      JSON.stringify(ids(logprobs.kept)) === JSON.stringify(ids(logprobs.events))
    )
    const late = await single.run(ROUTER_PROMPT, {
      generationParams: { ...ROUTER_PARAMS, top_logprobs: 5 }
    })
    await late.await()
    observed.lateIds = ids(late.logprobs)
    check(
      'read after await(), the response holds the entries',
      JSON.stringify(ids(late.logprobs)) === JSON.stringify(ids(logprobs.events))
    )
    const plain = await withLogprobs(single, ROUTER_PROMPT, ROUTER_PARAMS)
    check('no logprobs events without top_logprobs', plain.events.length === 0)
    check('top_logprobs does not change the output', plain.output === logprobs.output, plain.output)
    observed.topLogprobsRange = {
      zero: await outcome(single, ROUTER_PROMPT, { ...ROUTER_PARAMS, top_logprobs: 0 }),
      tooMany: await outcome(single, ROUTER_PROMPT, { ...ROUTER_PARAMS, top_logprobs: 51 })
    }
    for (const [label, result] of Object.entries(observed.topLogprobsRange)) {
      check(
        `top_logprobs ${label} refused`,
        result.phase !== 'none' &&
          /top_logprobs must be an integer from 1 to 50/.test(result.message),
        result
      )
    }

    // continue_final_message: a valid continuation
    const continued = await outcome(single, ROUTER_PROMPT, { ...ROUTER_PARAMS, predict: 6 })
    observed.continued = continued
    check('continuation completes', continued.phase === 'none', continued)
    check('continuation is not empty', continued.output?.length > 0)
    check(
      'the reply does not restart the JSON object',
      !continued.output?.trimStart().startsWith('{')
    )
    check('the reply goes on with the agent name', /^[a-z]/i.test(continued.output ?? ''))
    check('the prefix is not repeated', !continued.output?.includes('"agent"'))

    // continue_final_message refusals
    const user = { role: 'user', content: 'Name a fruit.' }
    const continueParams = { continue_final_message: true, predict: 4, temp: 0 }
    const refusals = {
      lastNotAssistant: [
        [user],
        continueParams,
        /requires the last message to be an assistant message/
      ],
      toolCalls: [
        [
          user,
          {
            role: 'assistant',
            content: 'x',
            tool_calls: [
              { id: 'call-1', type: 'function', function: { name: 'f', arguments: '{}' } }
            ]
          }
        ],
        continueParams,
        /cannot continue a message with tool_calls/
      ],
      emptyContent: [
        [user, { role: 'assistant', content: '' }],
        continueParams,
        /cannot continue a message with empty content/
      ],
      requestGrammar: [
        ROUTER_PROMPT,
        { ...ROUTER_PARAMS, grammar: 'root ::= "coding"' },
        /cannot be combined with generationParams.grammar/
      ],
      closedReasoningOnly: [
        [user, { role: 'assistant', content: '<think>\nThe user wants a fruit.\n</think>\n\n' }],
        continueParams,
        /empty content/
      ],
      unclosedReasoning: [
        [user, { role: 'assistant', content: '<think>\nThe user wants' }],
        continueParams,
        /reasoning block is not closed/
      ]
    }
    observed.continueRefusals = {}
    for (const [label, [prompt, params, expected]] of Object.entries(refusals)) {
      const result = await outcome(single, prompt, params)
      observed.continueRefusals[label] = result
      check(
        `continue refusal ${label}`,
        result.phase !== 'none' && expected.test(result.message),
        result
      )
    }
    const next = await outcome(single, [user], { predict: 4, temp: 0, reasoning_budget: 0 })
    observed.afterRefusals = next
    check(
      'the model still answers after the refusals',
      next.phase === 'none' && next.output.length > 0,
      next
    )
  } finally {
    await single.unload()
  }

  // A grammar set at load would apply from the start of the reply.
  const grammarModel = create({ grammar: 'root ::= "ABC"' })
  try {
    await grammarModel.load()
    const user = {
      role: 'user',
      content: 'Write the first three letters of the alphabet in capitals.'
    }
    const params = { predict: 4, temp: 0, reasoning_budget: 0 }
    const refused = await outcome(grammarModel, [user, { role: 'assistant', content: 'A' }], {
      ...params,
      continue_final_message: true
    })
    observed.loadGrammar = refused
    check(
      'continue refused with a grammar set at load',
      refused.phase !== 'none' && /grammar or json_schema set at load/.test(refused.message),
      refused
    )
    const plain = await outcome(grammarModel, [user], params)
    observed.loadGrammarPlain = plain
    check(
      'the load-time grammar still applies to an ordinary request',
      plain.output === 'ABC',
      plain
    )
  } finally {
    await grammarModel.unload()
  }

  // top_logprobs on a parallel model: each concurrent run reports its own tokens, and a batch refuses it.
  const parallel = create({ parallel: '2' })
  try {
    await parallel.load()
    const [first, second] = await Promise.all([
      withLogprobs(parallel, ROUTER_PROMPT, { ...ROUTER_PARAMS, predict: 3, top_logprobs: 2 }),
      withLogprobs(parallel, ANIMALS_PROMPT, {
        predict: 2,
        temp: 0,
        reasoning_budget: 0,
        top_logprobs: 1
      })
    ])
    observed.parallel = {
      first: {
        output: first.output,
        ids: ids(first.events),
        text: first.events.map((e) => e.text).join('')
      },
      second: {
        output: second.output,
        ids: ids(second.events),
        text: second.events.map((e) => e.text).join('')
      }
    }
    check('first concurrent run has three events', first.events.length === 3, first.events.length)
    check('second concurrent run has two events', second.events.length === 2, second.events.length)
    for (const e of [...first.events, ...second.events]) {
      check('concurrent greedy token is the most likely', e.topLogprobs[0]?.id === e.id)
    }
    check('event text holds the output', observed.parallel.first.text.startsWith(first.output))
    const batch = await outcome(parallel, [
      {
        id: 'router',
        prompt: ROUTER_PROMPT,
        runOptions: { generationParams: { ...ROUTER_PARAMS, top_logprobs: 2 } }
      },
      {
        id: 'animals',
        prompt: ANIMALS_PROMPT,
        runOptions: { generationParams: { predict: 2, temp: 0, reasoning_budget: 0 } }
      }
    ])
    observed.batchRefusal = batch
    check(
      'a batch refuses top_logprobs',
      batch.phase !== 'none' &&
        /top_logprobs is not supported in a batch run\(\)/.test(batch.message),
      batch
    )
    const batchAfter = await parallel.run([
      {
        id: 'router',
        prompt: ROUTER_PROMPT,
        runOptions: { generationParams: { ...ROUTER_PARAMS, predict: 3 } }
      },
      {
        id: 'animals',
        prompt: ANIMALS_PROMPT,
        runOptions: { generationParams: { predict: 2, temp: 0, reasoning_budget: 0 } }
      }
    ])
    const batchOutputs = await batchAfter.await()
    observed.batchAfterRefusal = {
      outputs: batchOutputs,
      generatedTokens: batchAfter.stats?.generatedTokens
    }
    check(
      'the same batch runs without top_logprobs',
      batchAfter.stats?.generatedTokens > 0,
      batchAfter.stats
    )
  } finally {
    await parallel.unload()
  }

  const failed = checks.filter(({ ok }) => !ok)
  assert(
    failed.length === 0,
    `Generation parameter checks failed: ${JSON.stringify({ failed, observed })}`
  )
  return { checks: checks.length, observed }
}

// Modeled on speculative-decoding.test.js: spec-draft-n-short needs a lattice drafter,
// which a DSpark draft run as draft-dflash is not.
async function runSpecNShort(device) {
  await stageModel('/projector.gguf', 'spec-draft.gguf')
  const create = (extra, speculative = true) =>
    new Llm({
      files: { model: ['/browser-poc.gguf'] },
      config: {
        device,
        'ctx-size': '4096',
        threads: '1',
        ...(speculative
          ? { 'spec-type': 'draft-dflash', 'spec-draft-model': '/spec-draft.gguf' }
          : {}),
        ...extra
      },
      opts: { stats: true }
    })
  const counters = (stats) => ({
    generatedTokens: stats.generatedTokens,
    draftTokens: stats.draftTokens ?? null,
    draftAcceptedTokens: stats.draftAcceptedTokens ?? null,
    stopReason: stats.stopReason,
    backendDevice: stats.backendDevice
  })
  const prompt = [{ role: 'user', content: 'Count from one to ten in words, separated by commas.' }]
  const params = { predict: 32, temp: 0, seed: 7, reasoning_budget: 0 }

  const rejected = create({ 'spec-draft-n-short': '2' })
  let failedLoad
  let unloadError = null
  try {
    await rejected.load()
  } catch (error) {
    failedLoad = failure(error)
  } finally {
    try {
      await rejected.unload()
    } catch (error) {
      unloadError = failure(error)
    }
  }
  assert(failedLoad, 'spec-draft-n-short 2 loaded a drafter that is not a lattice drafter')
  assert(
    /spec-draft-n-short needs --spec-type draft-dflash with a lattice draft/.test(
      failedLoad.message
    ),
    `Unexpected n-short load error: ${failedLoad.message}`
  )

  async function generate(model) {
    const response = await model.run(prompt, { generationParams: params })
    let text = ''
    response.onUpdate((chunk) => (text += chunk))
    await response.await()
    assert(
      response.stats.backendDevice === device,
      `Expected ${device}, got ${response.stats.backendDevice}`
    )
    return { text, counters: counters(response.stats) }
  }
  const accepted = create({ 'spec-draft-n-short': '0' })
  let zero
  try {
    await accepted.load()
    zero = await generate(accepted)
  } finally {
    await accepted.unload()
  }
  const plainModel = create({}, false)
  let plain
  try {
    await plainModel.load()
    plain = await generate(plainModel)
  } finally {
    await plainModel.unload()
  }
  assert(zero.counters.generatedTokens > 0, 'The n-short 0 load did not generate')
  return { failedLoad, unloadError, zero, plain, matchesPlain: zero.text === plain.text }
}

async function run({
  device,
  batch,
  largeHeap,
  nvidia,
  vision,
  engineUrl,
  phase,
  trainingSuite,
  fitSuite,
  fitBudgetMib,
  generationSuite,
  specNShort
}) {
  const getHeap = observeWasmMemory()
  const getGpu = device === 'gpu' ? observeGpuDevice() : () => undefined
  const { default: createEngine } = await import(engineUrl)
  binding._setEngineFactoryForTest(createEngine)
  if (trainingSuite) {
    const training = await runTraining(device, phase)
    const adapter = getGpu()
    if (device === 'gpu') verifyGpu(adapter, nvidia)
    return { ...training, adapter }
  }
  if (phase) {
    if (phase === 'write') {
      await stageModel('/model.gguf', 'browser-poc.gguf')
      await stageModel('/projector.gguf', 'browser-projector.gguf')
    }
    const cache = await runImageCache(device, phase)
    const adapter = getGpu()
    if (device === 'gpu') verifyGpu(adapter, nvidia)
    return { ...cache, adapter }
  }
  await stageModel('/model.gguf', 'browser-poc.gguf')
  if (fitSuite) {
    const fit = await runFitChecks(device, fitSuite, fitBudgetMib, vision)
    const adapter = getGpu()
    verifyGpu(adapter, nvidia)
    return { fit, adapter }
  }
  if (generationSuite || specNShort) {
    const result = generationSuite ? await runGenerationParams(device) : await runSpecNShort(device)
    const adapter = getGpu()
    if (device === 'gpu') verifyGpu(adapter, nvidia)
    return { [generationSuite ? 'generation' : 'specNShort']: result, adapter }
  }
  if (batch) {
    const batches = await runBatchSuite(device, vision)
    const adapter = getGpu()
    if (device === 'gpu') verifyGpu(adapter, nvidia)
    return { batches, adapter }
  }
  if (vision) {
    const images = await runImages(device)
    const adapter = getGpu()
    if (device === 'gpu') verifyGpu(adapter, nvidia)
    return { images, adapter }
  }
  const modelFor = (parallel) =>
    new Llm({
      files: { model: ['/browser-poc.gguf'] },
      config: {
        device,
        parallel: String(parallel),
        'ctx-size': largeHeap ? '40960' : '1024',
        threads: '1',
        'batch-size': '32'
      },
      opts: { stats: true }
    })

  const single = modelFor(1)
  let first
  let heap
  try {
    await single.load()
    const { initialBytes, currentBytes: afterLoadBytes } = getHeap()
    const count = await single.calcTokens({ text: 'green green' })
    assert(count > 0, 'Token counting returned no tokens')
    first = verify(await (await start(single, 8)).done, 8, device)
    first.tokenCount = count
    heap = { initialBytes, afterLoadBytes, afterGenerationBytes: getHeap().currentBytes }
    if (largeHeap) {
      assert(initialBytes <= fourGiB, `The Wasm heap started above 4 GiB (${initialBytes} bytes)`)
      assert(
        heap.afterGenerationBytes > fourGiB,
        `The workload did not grow the Wasm heap past 4 GiB (${heap.afterGenerationBytes} bytes)`
      )
      return { first, heap }
    }
  } finally {
    await single.unload()
  }

  const shared = modelFor(2)
  try {
    await shared.load()
    const [victim, peer] = await Promise.all([start(shared, 384), start(shared, 64)])
    await Promise.all([victim.started, peer.started])
    assert(
      victim.isRunning() && peer.isRunning(),
      'Both requests must be streaming at cancellation'
    )
    await victim.response.cancel()
    const cancelled = await victim.done
    if (cancelled.error) throw cancelled.error
    assert(
      cancelled.stats.generatedTokens < 384,
      'The targeted request finished without cancellation'
    )
    const completed = verify(await peer.done, 64, device)
    const recovered = verify(await (await start(shared, 8)).done, 8, device)
    assert(
      recovered.stats.promptTokens < first.stats.promptTokens,
      'The follow-up request did not reuse the in-memory prompt'
    )
    const adapter = getGpu()
    if (device === 'gpu') verifyGpu(adapter, nvidia)
    return { first, cancelled, completed, recovered, heap, adapter }
  } finally {
    await shared.unload()
  }
}

globalThis.onmessage = ({ data }) => {
  const engineLogs = []
  binding.setLogger((_, line) => {
    engineLogs.push(line)
    if (engineLogs.length > 50) engineLogs.shift()
  })
  run(data).then(
    (result) => globalThis.postMessage({ result }),
    (error) =>
      globalThis.postMessage({ error: [error.stack ?? String(error), ...engineLogs].join('\n') })
  )
}
