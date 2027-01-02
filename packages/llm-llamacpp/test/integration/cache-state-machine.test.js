'use strict'

const path = require('bare-path')
const fs = require('bare-fs')
const LlmLlamacpp = require('../../index.js')
const { cleanupIntegrationCacheFiles, ensureModel, safeTest: integrationTest } = require('./utils')
const { attachSpecLogger } = require('./spec-logger')
const os = require('bare-os')

const platform = os.platform()
const arch = os.arch()
const isDarwinX64 = platform === 'darwin' && arch === 'x64'
const isLinuxArm64 = platform === 'linux' && arch === 'arm64'
const isDesktopRunner = platform !== 'ios' && platform !== 'android'
const useCpu = isDarwinX64 || isLinuxArm64
const isGpuDesktopRunner = isDesktopRunner && !useCpu
const prefillCancelSegments = isGpuDesktopRunner ? 2500 : isDesktopRunner ? 1880 : 640
const prefillCancelCtxSize = isGpuDesktopRunner ? '32768' : isDesktopRunner ? '24576' : '8192'

function safeTest(name, opts, fn) {
  integrationTest(name, { ...opts, skip: opts.skip || isDarwinX64 }, fn)
}

const DEFAULT_MODEL = {
  name: 'Llama-3.2-1B-Instruct-Q4_0.gguf',
  url: 'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_0.gguf'
}

const SYSTEM_MESSAGE = {
  role: 'system',
  content: 'You are a helpful, respectful and honest assistant.'
}

const BASE_PROMPT = [SYSTEM_MESSAGE, { role: 'user', content: 'Respond with a single color name.' }]

const BASE_CONFIG = {
  device: useCpu ? 'cpu' : 'gpu',
  gpu_layers: '999',
  ctx_size: '2048',
  n_predict: '256',
  temp: '0.7',
  seed: '1',
  verbosity: '2'
}

const FOLLOW_UP_MESSAGE = {
  role: 'user',
  content: 'Reference the cached conversation and confirm the color again.'
}

const STOP_PROMPT = [SYSTEM_MESSAGE, { role: 'user', content: 'Tell a long story.' }]

const LONG_PREFILL_TEXT = Array.from(
  { length: prefillCancelSegments },
  (_, index) => `prefill segment ${index} keeps the decoder busy before cancellation.`
).join(' ')

const isCancellationError = (err) => {
  if (!err) return false
  const message = err.message || String(err)
  return /cancel|aborted|stopp?ed/i.test(message)
}

const toNumber = (value) => (typeof value === 'number' ? value : Number(value || 0))

function assertCacheMatchesTokens(t, stats, description) {
  const expected = stats.promptTokens + stats.generatedTokens
  const delta = Math.abs(stats.CacheTokens - expected)
  t.ok(
    delta <= 1,
    description ||
      `CacheTokens (${stats.CacheTokens}) should approximately equal prompt+generated (${expected}) [diff=${delta}]`
  )
}

function normalizeStats(rawStats = {}, extra = {}) {
  return {
    ...rawStats,
    ...extra,
    CacheTokens: toNumber(rawStats?.CacheTokens),
    promptTokens: toNumber(rawStats?.promptTokens),
    generatedTokens: toNumber(rawStats?.generatedTokens),
    TTFT: toNumber(rawStats?.TTFT),
    TPS: toNumber(rawStats?.TPS),
    ppTPS: toNumber(rawStats?.ppTPS)
  }
}

// Cached turns resend the whole conversation: the base prompt, the answer it
// got, then the follow-up.
function buildPrompt(options = {}) {
  if (options.followUp) {
    return [...BASE_PROMPT, { role: 'assistant', content: options.answer || '' }, FOLLOW_UP_MESSAGE]
  }
  return [...BASE_PROMPT]
}

// A full-history follow-up decodes only what follows the prefix it shares with
// the cache, so what it reused is what the cache holds beyond that.
function assertFollowUpReusesCache(t, firstStats, followUpStats) {
  const reused =
    followUpStats.CacheTokens - followUpStats.promptTokens - followUpStats.generatedTokens
  t.ok(
    reused > 0 && reused <= firstStats.CacheTokens,
    `follow-up reused ${reused} cached tokens of ${firstStats.CacheTokens} (cache=${followUpStats.CacheTokens}, prompt=${followUpStats.promptTokens}, generated=${followUpStats.generatedTokens})`
  )
  t.ok(
    followUpStats.CacheTokens > firstStats.CacheTokens,
    'the cache now holds the whole conversation'
  )
}

// Tokens a request found already in memory: what the cache holds beyond what
// it decoded.
function reusedTokens(stats) {
  return stats.CacheTokens - stats.promptTokens - stats.generatedTokens
}

function buildLongPrefillPrompt() {
  return [
    SYSTEM_MESSAGE,
    {
      role: 'user',
      content: `Read the following text and cache it without generating a reply. ${LONG_PREFILL_TEXT}`
    }
  ]
}

function cacheOpts(sessionName, extra = {}) {
  if (!sessionName) return undefined
  return { cacheKey: sessionName, ...extra }
}

function cleanupRunOptionsCache(runOptions) {
  if (typeof runOptions?.cacheKey === 'string') {
    cleanupIntegrationCacheFiles(runOptions.cacheKey)
  }
}

async function setupModel(t, overrides = {}) {
  const [modelName, dirPath] = await ensureModel({
    modelName: DEFAULT_MODEL.name,
    downloadUrl: DEFAULT_MODEL.url
  })

  const modelPath = path.join(dirPath, modelName)
  const config = { ...BASE_CONFIG, ...overrides }
  const specLogger = attachSpecLogger({ forwardToConsole: true })
  let loggerReleased = false
  const releaseLogger = () => {
    if (loggerReleased) return
    loggerReleased = true
    specLogger.release()
  }

  const model = new LlmLlamacpp({
    files: { model: [modelPath] },
    config,
    logger: console,
    opts: { stats: true }
  })

  try {
    await model.load()
  } catch (err) {
    releaseLogger()
    throw err
  }

  t.teardown(async () => {
    await model.unload().catch(() => {})
    releaseLogger()
  })

  return { model, config, dirPath }
}

async function runAndCollectStats(model, prompt, runOptions) {
  cleanupRunOptionsCache(runOptions)
  const response = await model.run(prompt, runOptions)
  let chunkCount = 0
  const chunks = []

  let chain = response.onUpdate((data) => {
    chunkCount++
    chunks.push(data)
  })

  if (typeof response.onError === 'function') {
    chain = chain.onError((err) => {
      throw err
    })
  }

  await chain.await()
  return normalizeStats(response.stats, { _chunkCount: chunkCount, _output: chunks.join('') })
}

async function runAndCancelAfterFirstToken(model, prompt, runOptions) {
  cleanupRunOptionsCache(runOptions)
  const response = await model.run(prompt, runOptions)
  let chunkCount = 0
  let stopRequested = false
  let chain = response.onUpdate(async () => {
    if (stopRequested) return
    chunkCount++
    stopRequested = true
    await model.cancel()
  })
  if (typeof response.onError === 'function') {
    chain = chain.onError((err) => {
      if (isCancellationError(err)) return
      throw err
    })
  }
  try {
    await chain.await()
  } catch (err) {
    if (!isCancellationError(err)) throw err
  }
  return normalizeStats(response.stats, { _chunkCount: chunkCount })
}

async function runWithPrefillCancellation(model, prompt, runOptions, cancelViaResponse = false) {
  cleanupRunOptionsCache(runOptions)
  // run() resolves right after the job is admitted, while the long prefill is
  // still in flight, so cancelling through the resolved response (or the
  // model) lands mid-prefill.
  const response = await model.run(prompt, { ...runOptions, prefill: true })
  const cancelRequested = response._status === 'running'
  if (cancelRequested) {
    if (cancelViaResponse) {
      await response.cancel()
    } else {
      await model.cancel()
    }
  }

  try {
    await response.await()
  } catch (err) {
    if (!isCancellationError(err)) throw err
  }
  return normalizeStats(response.stats, { _chunkCount: 0, _cancelRequested: cancelRequested })
}

safeTest(
  'Keyless single-slot generation reports an empty cache with sharing disabled',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t, {
      parallel: '1',
      n_predict: '8',
      cache_share_across_keys: 'false'
    })
    const first = await runAndCollectStats(model, buildPrompt())
    const second = await runAndCollectStats(model, buildPrompt())
    t.ok(
      first.promptTokens > 0 && first.generatedTokens > 0,
      'the first request did inference work'
    )
    t.is(first.CacheTokens, 0, 'the first request leaves no reusable cache')
    t.is(second.promptTokens, first.promptTokens, 'the second request prefilled the whole prompt')
    t.is(second.CacheTokens, 0, 'the second request leaves no reusable cache')
  }
)

safeTest('A prompt without cacheKey keeps its state in memory', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t)
  const stats = await runAndCollectStats(model, buildPrompt())
  assertCacheMatchesTokens(t, stats, 'the context holds the prompt and the answer')
  t.ok(stats.promptTokens > 0, 'prompt tokens tracked without a cacheKey')
  t.ok(stats.generatedTokens > 0, 'generated tokens tracked without a cacheKey')
})

safeTest('cacheKey stores tokens but stays under n_predict', { timeout: 600_000 }, async (t) => {
  const { model, config, dirPath } = await setupModel(t, { n_predict: '768', ctx_size: '4096' })
  const sessionName = path.join(dirPath, 'cache-basic.bin')
  const firstStats = await runAndCollectStats(model, buildPrompt(), cacheOpts(sessionName))
  const secondStats = await runAndCollectStats(
    model,
    buildPrompt({ followUp: true, answer: firstStats._output }),
    cacheOpts(sessionName)
  )
  t.ok(firstStats.CacheTokens > 0, 'session usage records cache tokens')
  assertCacheMatchesTokens(t, firstStats, 'session run caches prompt + generated tokens')
  t.ok(firstStats.ppTPS > 0, 'ppTPS reported on completed run')
  assertFollowUpReusesCache(t, firstStats, secondStats)
  t.ok(
    secondStats.generatedTokens <= Number(config.n_predict),
    'generated tokens respect n_predict limit'
  )
})

safeTest(
  'Cancelling after first token commits the streamed prefix',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const sessionName = path.join(dirPath, 'cache-cancel.bin')
    // Warm with a prefill-only turn so the baseline holds exactly the prompt.
    const warmStats = await runAndCollectStats(model, buildPrompt(), {
      ...cacheOpts(sessionName),
      prefill: true
    })
    const stats = await runAndCancelAfterFirstToken(model, buildPrompt(), cacheOpts(sessionName))
    const delta = toNumber(stats.CacheTokens) - toNumber(warmStats.CacheTokens)
    // Cancel commits what the caller received: the streamed tokens stay
    // resident on top of the warm prompt, like a prediction-limit stop.
    // Allow ±1 for the final prompt token the addon re-decodes to refresh
    // logits on a fully cached prompt.
    t.ok(delta > 0, `cache grew by ${delta} after a cancelled generation`)
    t.ok(
      Math.abs(delta - stats.generatedTokens) <= 1,
      `cache delta (${delta}) matches the streamed tokens (${stats.generatedTokens})`
    )
    const threshold = 20
    t.ok(
      stats.generatedTokens > 0,
      `at least one token generated before cancellation (generatedTokens=${stats.generatedTokens} > 0)`
    )
    t.ok(
      stats.generatedTokens < threshold,
      `generatedTokens (${stats.generatedTokens}) should be less than threshold (${threshold})`
    )
    t.ok(stats.TTFT > 0, 'TTFT recorded before cancellation')
    // TPS may be 0 when only 1 token is generated due to timing precision
    t.ok(stats.TPS >= 0, 'TPS is non-negative')
    t.ok(stats.ppTPS > 0, 'ppTPS is positive (prompt processing completes before first token)')
  }
)

safeTest(
  'Cancelling after first token only stores one generation chunk',
  { timeout: 600_000 },
  async (t) => {
    // ctx_size must exceed prompt + n_predict so generation can start (no context overflow)
    const { model, config } = await setupModel(t, { n_predict: '1024', ctx_size: '4096' })
    const noCachePrompt = [...STOP_PROMPT]
    const stopStats = await runAndCancelAfterFirstToken(model, noCachePrompt)
    t.is(stopStats._chunkCount, 1, 'cancelled immediately after first chunk')
    t.ok(stopStats.TTFT > 0, 'TTFT recorded before cancellation')
    // TPS may be 0 when only 1 token is generated due to timing precision
    t.ok(stopStats.TPS >= 0, 'TPS is non-negative')
    t.ok(stopStats.ppTPS > 0, 'ppTPS is positive (prompt processing completes before first token)')
    const threshold = 2048
    t.ok(
      stopStats.generatedTokens > 0,
      `at least one token generated before cancellation (generatedTokens=${stopStats.generatedTokens} > 0)`
    )
    t.ok(
      stopStats.generatedTokens < threshold,
      `generatedTokens (${stopStats.generatedTokens}) should be less than threshold (${threshold})`
    )
    t.ok(
      stopStats.generatedTokens <= Number(config.n_predict),
      'generated tokens stay within prediction budget'
    )
  }
)

safeTest(
  'Cancelling prefill-only request rolls back cache (via model.cancel())',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, {
      n_predict: '1',
      ctx_size: prefillCancelCtxSize,
      batch_size: '8'
    })
    const sessionName = path.join(dirPath, 'cache-preempt.bin')
    const stats = await runWithPrefillCancellation(
      model,
      buildLongPrefillPrompt(),
      cacheOpts(sessionName)
    )
    t.ok(stats._cancelRequested, 'cancel requested while prefill response was still active')
    t.is(stats._chunkCount, 0, 'prefill-only cancellation emits no chunks')
    t.is(stats.generatedTokens, 0, 'prefill-only cancellation generates no tokens')
    t.is(stats.TTFT, 0, 'prefill-only cancellation has no time-to-first-token')
    t.is(stats.TPS, 0, 'prefill-only cancellation has no generation TPS')
    // A cancel during prefill rolls back to the state before the prompt was
    // sent: the caller received nothing, so nothing is kept or persisted.
    t.is(stats.CacheTokens, 0, 'cancelled prefill rolls cache back to the pre-request cursor')
    t.absent(fs.existsSync(sessionName), 'cancelled prefill does not persist cache to disk')
  }
)

safeTest(
  'Cancelling prefill-only request rolls back cache (via QvacResponse.cancel)',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, {
      n_predict: '1',
      ctx_size: prefillCancelCtxSize,
      batch_size: '8'
    })
    const sessionName = path.join(dirPath, 'cache-preempt-qvacresponse.bin')
    const stats = await runWithPrefillCancellation(
      model,
      buildLongPrefillPrompt(),
      cacheOpts(sessionName),
      true
    )
    t.ok(stats._cancelRequested, 'cancel requested while prefill response was still active')
    t.is(stats._chunkCount, 0, 'prefill-only cancellation emits no chunks')
    t.is(stats.generatedTokens, 0, 'prefill-only cancellation generates no tokens')
    t.is(stats.TTFT, 0, 'prefill-only cancellation has no time-to-first-token')
    t.is(stats.TPS, 0, 'prefill-only cancellation has no generation TPS')
    // A cancel during prefill rolls back to the state before the prompt was
    // sent: the caller received nothing, so nothing is kept or persisted.
    t.is(stats.CacheTokens, 0, 'cancelled prefill rolls cache back to the pre-request cursor')
    t.absent(fs.existsSync(sessionName), 'cancelled prefill does not persist cache to disk')
  }
)

safeTest(
  'A prompt without cacheKey after a cached one reuses its prefix',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const sessionName = path.join(dirPath, 'cache-clear-test.bin')

    const cachedStats = await runAndCollectStats(model, buildPrompt(), cacheOpts(sessionName))
    t.ok(cachedStats.CacheTokens > 0, 'first inference with cache has CacheTokens')
    const initialCacheTokens = cachedStats.CacheTokens

    const noCacheStats = await runAndCollectStats(model, buildPrompt())
    t.ok(
      reusedTokens(noCacheStats) > 0,
      `prompt without cacheKey reused ${reusedTokens(noCacheStats)} tokens of the cached one`
    )
    t.ok(noCacheStats.promptTokens > 0, 'prompt tokens tracked in single-shot inference')
    t.ok(noCacheStats.generatedTokens > 0, 'generated tokens tracked in single-shot inference')

    const reCachedStats = await runAndCollectStats(
      model,
      buildPrompt({ followUp: true, answer: cachedStats._output }),
      cacheOpts(sessionName)
    )
    t.ok(reCachedStats.CacheTokens > 0, 'cache can be re-enabled with cacheKey')
    assertFollowUpReusesCache(t, { CacheTokens: initialCacheTokens }, reCachedStats)
  }
)

safeTest('Switching cacheKey keeps each conversation', { timeout: 600_000 }, async (t) => {
  const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
  const session1 = path.join(dirPath, 'cache-switch-1.bin')
  const session2 = path.join(dirPath, 'cache-switch-2.bin')

  const firstStats = await runAndCollectStats(model, buildPrompt(), cacheOpts(session1))
  t.ok(firstStats.CacheTokens > 0, 'first cache session has CacheTokens')
  const firstCacheInitial = firstStats.CacheTokens

  const secondStats = await runAndCollectStats(model, buildPrompt(), cacheOpts(session2))
  t.ok(secondStats.CacheTokens > 0, 'second cache session has CacheTokens')
  t.ok(
    reusedTokens(secondStats) > 0,
    `the new cacheKey reused ${reusedTokens(secondStats)} tokens of the first conversation`
  )

  const backToFirstStats = await runAndCollectStats(
    model,
    buildPrompt({ followUp: true, answer: firstStats._output }),
    cacheOpts(session1)
  )
  t.ok(backToFirstStats.CacheTokens > 0, 'switching back to first cache works')
  assertFollowUpReusesCache(t, { CacheTokens: firstCacheInitial }, backToFirstStats)
})

safeTest(
  'baseCacheKey starts a new conversation from a primed file',
  { timeout: 600_000 },
  async (t) => {
    const primer = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const base = path.join(primer.dirPath, 'cache-base-primed.bin')
    const session = path.join(primer.dirPath, 'cache-base-session.bin')
    cleanupIntegrationCacheFiles(base, session)
    // The helper skips paths it has already cleaned, so the files written
    // below are removed directly.
    t.teardown(() => {
      for (const file of [base, session]) {
        if (fs.existsSync(file)) fs.unlinkSync(file)
      }
    })
    await runAndCollectStats(primer.model, buildPrompt(), cacheOpts(base, { prefill: true }))
    await primer.model.saveCache(base)
    await primer.model.unload()
    t.ok(fs.existsSync(base), 'the primed file was written')
    const primedBytes = fs.readFileSync(base)

    const { model } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const stats = await runAndCollectStats(
      model,
      buildPrompt(),
      cacheOpts(session, { baseCacheKey: base })
    )
    t.ok(
      reusedTokens(stats) > 0,
      `the new conversation reused ${reusedTokens(stats)} tokens of its baseCacheKey`
    )
    t.ok(fs.readFileSync(base).equals(primedBytes), 'the base file is unchanged')
  }
)

safeTest(
  'baseCacheKey without a cacheKey starts from the primed file and writes nothing',
  { timeout: 600_000 },
  async (t) => {
    const primer = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const base = path.join(primer.dirPath, 'cache-base-keyless.bin')
    cleanupIntegrationCacheFiles(base)
    // See the test above: the helper would not remove the file again.
    t.teardown(() => {
      if (fs.existsSync(base)) fs.unlinkSync(base)
    })
    await runAndCollectStats(primer.model, buildPrompt(), cacheOpts(base, { prefill: true }))
    await primer.model.saveCache(base)
    await primer.model.unload()
    const primedBytes = fs.readFileSync(base)
    const listCacheFiles = () =>
      fs
        .readdirSync(primer.dirPath)
        .filter((name) => name.endsWith('.bin'))
        .sort()
    const filesBefore = listCacheFiles()

    const { model } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const stats = await runAndCollectStats(model, buildPrompt(), { baseCacheKey: base })
    t.ok(
      reusedTokens(stats) > 0,
      `the keyless request reused ${reusedTokens(stats)} tokens of its baseCacheKey`
    )
    await model.unload()
    t.ok(fs.readFileSync(base).equals(primedBytes), 'the base file is unchanged')
    t.alike(listCacheFiles(), filesBefore, 'the keyless request wrote no cache file')
  }
)

safeTest('Single-shot inferences reuse the prefix they share', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })

  const stats1 = await runAndCollectStats(model, buildPrompt())
  t.is(reusedTokens(stats1), 0, 'first single-shot inference starts cold')
  t.ok(stats1.promptTokens > 0, 'prompt tokens tracked')
  t.ok(stats1.generatedTokens > 0, 'generated tokens tracked')

  const stats2 = await runAndCollectStats(model, buildPrompt())
  t.ok(reusedTokens(stats2) > 0, 'second single-shot inference reuses the first one')
  t.ok(stats2.promptTokens > 0, 'prompt tokens tracked in second inference')
  t.ok(stats2.generatedTokens > 0, 'generated tokens tracked in second inference')

  const stats3 = await runAndCollectStats(model, buildPrompt())
  t.ok(reusedTokens(stats3) > 0, 'third single-shot inference reuses the second one')
})

safeTest(
  'Cache to no-cache to cache transition works correctly',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const sessionName = path.join(dirPath, 'cache-transition.bin')

    const cachedStats = await runAndCollectStats(model, buildPrompt(), cacheOpts(sessionName))
    t.ok(cachedStats.CacheTokens > 0, 'cached inference has CacheTokens')
    const initialCacheTokens = cachedStats.CacheTokens

    const noCacheStats = await runAndCollectStats(model, buildPrompt())
    t.ok(reusedTokens(noCacheStats) > 0, 'no-cache inference reuses the cached prefix')

    const reCachedStats = await runAndCollectStats(
      model,
      buildPrompt({ followUp: true, answer: cachedStats._output }),
      cacheOpts(sessionName)
    )
    t.ok(reCachedStats.CacheTokens > 0, 'cache can be re-enabled after being cleared')
    assertFollowUpReusesCache(t, { CacheTokens: initialCacheTokens }, reCachedStats)
  }
)

safeTest('Canceled runs produce smaller stats than full runs', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t, { n_predict: '1024', ctx_size: '4096', batch_size: '32' })

  // Use prompt without session so cache is not used and n_past starts from prompt only
  const noCachePrompt = [...STOP_PROMPT]

  // Run full inference without cancelling
  const fullStats = await runAndCollectStats(model, noCachePrompt)

  // Run and cancel after first token
  const cancelAfterFirstStats = await runAndCancelAfterFirstToken(model, noCachePrompt)

  // Verify cancel-after-first-token stats are smaller than full run
  // On Windows compare <= due to less responsive threads, which can lead to timeout false positives in CI
  // since we are testing asynchronously, the timeout may not have been able to cancel the run in time, leading to false positives.
  if (os.platform() === 'win32') {
    t.ok(
      cancelAfterFirstStats.generatedTokens <= fullStats.generatedTokens,
      `cancel-after-first generatedTokens (${cancelAfterFirstStats.generatedTokens}) <= full run (${fullStats.generatedTokens}) [WindowsCI flaky]`
    )
  } else {
    t.ok(
      cancelAfterFirstStats.generatedTokens < fullStats.generatedTokens,
      `cancel-after-first generatedTokens (${cancelAfterFirstStats.generatedTokens}) < full run (${fullStats.generatedTokens})`
    )
  }
  t.ok(
    cancelAfterFirstStats.CacheTokens <= fullStats.CacheTokens,
    `cancel-after-first CacheTokens (${cancelAfterFirstStats.CacheTokens}) <= full run (${fullStats.CacheTokens})`
  )
  t.ok(
    cancelAfterFirstStats._chunkCount <= fullStats._chunkCount,
    `cancel-after-first chunkCount (${cancelAfterFirstStats._chunkCount}) <= full run (${fullStats._chunkCount})`
  )
})

safeTest(
  'Options: cacheKey enables caching with non-zero CacheTokens',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const sessionName = path.join(dirPath, 'opts-cache-basic.bin')
    const stats = await runAndCollectStats(model, [...BASE_PROMPT], { cacheKey: sessionName })
    t.ok(stats.CacheTokens > 0, `CacheTokens (${stats.CacheTokens}) > 0 with cacheKey option`)
    t.ok(stats.promptTokens > 0, 'prompt tokens tracked')
    t.ok(stats.generatedTokens > 0, 'generated tokens tracked')
  }
)

safeTest('Options: follow-up with same cacheKey reuses cache', { timeout: 600_000 }, async (t) => {
  const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
  const sessionName = path.join(dirPath, 'opts-cache-followup.bin')

  const firstStats = await runAndCollectStats(model, [...BASE_PROMPT], { cacheKey: sessionName })
  t.ok(firstStats.CacheTokens > 0, 'first run has CacheTokens')

  const secondStats = await runAndCollectStats(
    model,
    buildPrompt({ followUp: true, answer: firstStats._output }),
    { cacheKey: sessionName }
  )
  assertFollowUpReusesCache(t, firstStats, secondStats)
})

safeTest(
  'Options: switching cacheKey auto-saves previous session',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const session1 = path.join(dirPath, 'opts-switch-1.bin')
    const session2 = path.join(dirPath, 'opts-switch-2.bin')

    await runAndCollectStats(model, [...BASE_PROMPT], { cacheKey: session1 })
    t.absent(fs.existsSync(session1), 'nothing is written while the session is active')

    const secondStats = await runAndCollectStats(model, [{ role: 'user', content: 'New topic.' }], {
      cacheKey: session2
    })
    t.ok(secondStats.CacheTokens > 0, 'second cache session has CacheTokens')
    t.ok(fs.existsSync(session1), 'the switch wrote the previous session to its file')
    t.absent(fs.existsSync(session2), 'the active session is not written')
  }
)

safeTest('Validation: cacheKey must be a string', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t)
  const cases = [123, true, []]
  for (const bad of cases) {
    try {
      await model.run([...BASE_PROMPT], { cacheKey: bad })
      t.fail('should have thrown for cacheKey: ' + JSON.stringify(bad))
    } catch (err) {
      t.ok(
        /cacheKey must be a string/.test(err.message),
        'rejects cacheKey: ' + JSON.stringify(bad)
      )
    }
  }
})

safeTest('Validation: removed saveCacheToDisk is rejected', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t)
  for (const value of [true, false]) {
    try {
      await model.run([...BASE_PROMPT], { saveCacheToDisk: value })
      t.fail('should have thrown for saveCacheToDisk: ' + value)
    } catch (err) {
      t.ok(
        /saveCacheToDisk was removed/.test(err.message) &&
          /saveCache\(cacheKey\)/.test(err.message),
        'rejects saveCacheToDisk: ' + value + ' and points to saveCache()'
      )
    }
  }
})

safeTest('Validation: ephemeral must be a boolean', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t)
  for (const bad of [1, 'yes', [], {}]) {
    try {
      await model.run([...BASE_PROMPT], { ephemeral: bad })
      t.fail('should have thrown for ephemeral: ' + JSON.stringify(bad))
    } catch (err) {
      t.ok(
        /ephemeral must be a boolean/.test(err.message),
        'rejects ephemeral: ' + JSON.stringify(bad)
      )
    }
  }
})

safeTest('Validation: baseCacheKey must be a string', { timeout: 600_000 }, async (t) => {
  const { model } = await setupModel(t)
  for (const bad of [42, true, [], {}]) {
    try {
      await model.run([...BASE_PROMPT], { baseCacheKey: bad })
      t.fail('should have thrown for baseCacheKey: ' + JSON.stringify(bad))
    } catch (err) {
      t.ok(
        /baseCacheKey must be a string/.test(err.message),
        'rejects baseCacheKey: ' + JSON.stringify(bad)
      )
    }
  }
})

safeTest(
  'Options: a cached run writes no file until saveCache()',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const sessionName = path.join(dirPath, 'opts-save-cache-explicit.bin')

    const stats = await runAndCollectStats(model, [...BASE_PROMPT], { cacheKey: sessionName })
    t.ok(stats.CacheTokens > 0, 'cache active in RAM')
    t.absent(fs.existsSync(sessionName), 'a cached run does not write its file')

    await model.saveCache(sessionName)
    t.ok(fs.existsSync(sessionName), 'saveCache() writes the file')
    t.ok(fs.statSync(sessionName).size > 0, 'the written file is non-empty')
    const written = fs.statSync(sessionName).mtimeMs
    await model.saveCache(sessionName)
    t.is(fs.statSync(sessionName).mtimeMs, written, 'a current file is not written again')
  }
)

safeTest('saveCache() rejects a key nothing is cached under', { timeout: 600_000 }, async (t) => {
  const { model, dirPath } = await setupModel(t)
  await t.exception(
    model.saveCache(path.join(dirPath, 'never-cached.bin')),
    /no conversation is cached/
  )
  // TypeError is a native error, which plain t.exception rethrows.
  await t.exception.all(model.saveCache(''), /non-empty string/)
})

safeTest(
  'Options: prefill then saveCache() persists cache file',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const sessionName = path.join(dirPath, 'opts-prefill-save.bin')

    const stats = await runAndCollectStats(model, [SYSTEM_MESSAGE], {
      cacheKey: sessionName,
      prefill: true
    })
    await model.saveCache(sessionName)

    t.is(stats.generatedTokens, 0, 'prefill reports zero generated tokens')
    t.ok(stats.CacheTokens > 0, 'prefill ingests prompt into cache')
    t.ok(fs.existsSync(sessionName), 'saveCache() after a prefill writes the cache file')
    t.ok(fs.statSync(sessionName).size > 0, 'persisted prefill cache file is non-empty')
  }
)

safeTest(
  'saveCache() to an unwritable path rejects and keeps the conversation',
  { timeout: 600_000 },
  async (t) => {
    const { model } = await setupModel(t)
    const badDir = path.join(os.tmpdir(), 'qvac-nonexistent-dir-' + Date.now())
    const badPath = path.join(badDir, 'session.bin')
    t.teardown(() => fs.rmSync(badDir, { recursive: true, force: true }))
    const stats = await runAndCollectStats(model, [...BASE_PROMPT], { cacheKey: badPath })
    t.ok(stats.CacheTokens > 0, 'the run itself succeeds')
    await t.exception(
      model.saveCache(badPath),
      /failed to save session file|failed to promote tmp file/,
      'rejection message identifies the save failure'
    )
    fs.mkdirSync(badDir, { recursive: true })
    await model.saveCache(badPath)
    t.ok(fs.existsSync(badPath), 'the retry writes the conversation kept in memory')
  }
)

safeTest(
  'Options: ephemeral conversation is never written automatically',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '64', ctx_size: '4096' })
    const session1 = path.join(dirPath, 'opts-ephemeral-1.bin')
    const session2 = path.join(dirPath, 'opts-ephemeral-2.bin')

    await runAndCollectStats(model, [...BASE_PROMPT], { cacheKey: session1, ephemeral: true })
    await runAndCollectStats(model, [{ role: 'user', content: 'New topic.' }], {
      cacheKey: session2
    })
    t.absent(
      fs.existsSync(session1),
      'the switch dropped the ephemeral session instead of writing it'
    )

    await model.unload()
    t.ok(fs.existsSync(session2), 'the unload wrote the non-ephemeral session')
    t.absent(fs.existsSync(session1), 'the ephemeral session was never written')
  }
)

safeTest(
  'Options: prefilled cache primes a follow-up conversation',
  { timeout: 600_000 },
  async (t) => {
    const { model, dirPath } = await setupModel(t, { n_predict: '256', ctx_size: '4096' })
    const sessionName = path.join(dirPath, 'opts-prefill-followup.bin')

    // Prime the cache once with the system prompt — the typical "warm-up"
    // performed once per session before any user turns.
    const primeStats = await runAndCollectStats(model, [SYSTEM_MESSAGE], {
      cacheKey: sessionName,
      prefill: true
    })

    // Real-world turn: send the full conversation, system prompt included.
    // The addon should prefix-match against the primed cache and only evaluate
    // the new user message.
    const turnStats = await runAndCollectStats(model, [...BASE_PROMPT], { cacheKey: sessionName })

    const delta = toNumber(turnStats.CacheTokens) - toNumber(primeStats.CacheTokens)
    const expectedDelta = turnStats.promptTokens + turnStats.generatedTokens

    t.ok(primeStats.CacheTokens > 0, 'prime stored prefilled tokens in cache')
    t.ok(turnStats.generatedTokens > 0, 'follow-up turn generated output')
    t.ok(
      Math.abs(delta - expectedDelta) <= 1,
      `cache grew by exactly the new tokens (delta=${delta}, expected=${expectedDelta}); system prompt was reused from cache`
    )
  }
)
