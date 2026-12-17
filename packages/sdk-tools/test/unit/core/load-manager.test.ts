import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createModelRegistry } from '@/serve/core/model-registry'
import {
  createLoadManager,
  ModelLoadTimeoutError,
  shareKvCacheByDefault,
  type LoadModelFn
} from '@/serve/core/load-manager'
import { createLogger } from '@/logger'
import { SDK_CLIENT_ERROR_CODES, SDK_SERVER_ERROR_CODES } from '@qvac/sdk'
import { LoadSkippedError, WorkerBackoffError } from '@/serve/core/worker-errors'

const logger = createLogger('silent')

function registry(...aliases: string[]) {
  const reg = createModelRegistry()
  for (const alias of aliases) {
    reg.register(alias, {
      modelSrc: `hyper://example.invalid/${alias}`,
      sdkType: 'llamacpp',
      endpointCategory: 'chat',
      config: {}
    })
  }
  return reg
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

// A stub loader whose returned promise carries a `requestId`, so cancel-by-id
// can be asserted the same way it works against the real SDK.
function gatedLoad(requestId: string) {
  const gate = deferred<string>()
  const load: LoadModelFn = () => {
    const p = gate.promise as Promise<string> & { requestId?: string }
    p.requestId = requestId
    return p
  }
  return { load, gate }
}

const OPTS = { concurrency: 4, timeoutMs: null }

describe('load-manager', () => {
  it('forwards GPU backend priorities to SDK loads for LLM, embeddings, and VLA', async () => {
    const reg = createModelRegistry()
    const modelTypes = ['llamacpp-completion', 'llamacpp-embedding', 'ggml-vla']
    for (const sdkType of modelTypes) {
      reg.register(sdkType, {
        modelSrc: `/models/${sdkType}.gguf`,
        sdkType,
        endpointCategory: sdkType === 'llamacpp-embedding' ? 'embedding' : 'chat',
        config: { backend: ['cuda', 'vulkan'] }
      })
    }
    const seen: Parameters<LoadModelFn>[0][] = []
    const load: LoadModelFn = (opts) => {
      seen.push(opts)
      return Promise.resolve(`sdk-${seen.length}`)
    }
    const mgr = createLoadManager(reg, logger, OPTS, () => load)
    for (const sdkType of modelTypes) await mgr.load(sdkType)
    assert.deepEqual(
      seen.map((opts) => ({ modelType: opts.modelType, modelConfig: opts.modelConfig })),
      modelTypes.map((modelType) => ({ modelType, modelConfig: { backend: ['cuda', 'vulkan'] } }))
    )
  })

  it('shares the KV cache across keys for LLMs on loopback unless the config sets it', async () => {
    const reg = createModelRegistry()
    const entries: Array<[string, string, Record<string, unknown>]> = [
      ['llm', 'llamacpp-completion', {}],
      ['legacy', 'llm', { ctxSize: 4096 }],
      ['off', 'llamacpp-completion', { cacheShareAcrossKeys: false }],
      ['embed', 'llamacpp-embedding', {}]
    ]
    for (const [alias, sdkType, config] of entries) {
      reg.register(alias, {
        modelSrc: `/models/${alias}.gguf`,
        sdkType,
        endpointCategory: 'chat',
        config
      })
    }
    const seen = new Map<string, Record<string, unknown>>()
    const load: LoadModelFn = (opts) => {
      seen.set(String(opts.modelSrc), opts.modelConfig)
      return Promise.resolve(`sdk-${seen.size}`)
    }
    const mgr = createLoadManager(
      reg,
      logger,
      { ...OPTS, shareKvCacheAcrossKeys: true },
      () => load
    )
    for (const [alias] of entries) await mgr.load(alias)
    assert.deepEqual(Object.fromEntries(seen), {
      '/models/llm.gguf': { cacheShareAcrossKeys: true },
      '/models/legacy.gguf': { ctxSize: 4096, cacheShareAcrossKeys: true },
      '/models/off.gguf': { cacheShareAcrossKeys: false },
      '/models/embed.gguf': {}
    })
    assert.deepEqual(reg.getEntry('llm')?.config, {})
  })

  it('keeps the SDK cache default off loopback', async () => {
    const reg = createModelRegistry()
    reg.register('llm', {
      modelSrc: '/models/llm.gguf',
      sdkType: 'llamacpp-completion',
      endpointCategory: 'chat',
      config: {}
    })
    const seen: Parameters<LoadModelFn>[0][] = []
    const load: LoadModelFn = (opts) => {
      seen.push(opts)
      return Promise.resolve('sdk-1')
    }
    await createLoadManager(reg, logger, OPTS, () => load).load('llm')
    assert.deepEqual(seen[0]?.modelConfig, {})
  })

  it('shares by default only on an unauthenticated loopback bind', () => {
    assert.equal(shareKvCacheByDefault('127.0.0.1', undefined), true)
    assert.equal(shareKvCacheByDefault('[::1]', undefined), true)
    assert.equal(shareKvCacheByDefault('127.0.0.1', 'secret'), false)
    assert.equal(shareKvCacheByDefault('0.0.0.0', undefined), false)
    assert.equal(shareKvCacheByDefault('192.168.1.5', 'secret'), false)
  })

  it('loads an idle model to READY', async () => {
    const reg = registry('m')
    const mgr = createLoadManager(reg, logger, OPTS, () => () => Promise.resolve('sdk-1'))
    await mgr.load('m')
    assert.equal(reg.getEntry('m')?.state, reg.STATES.READY)
    assert.equal(reg.getEntry('m')?.sdkModelId, 'sdk-1')
  })

  it('forwards an alias modelFitPolicy to the SDK load, and omits it when unset', async () => {
    const reg = createModelRegistry()
    const base = {
      sdkType: 'llamacpp',
      endpointCategory: 'chat',
      config: {}
    }
    reg.register('strict', {
      ...base,
      modelSrc: 'hyper://example.invalid/strict',
      modelFitPolicy: 'refuse'
    })
    reg.register('plain', { ...base, modelSrc: 'hyper://example.invalid/plain' })

    const seen: Parameters<LoadModelFn>[0][] = []
    const load: LoadModelFn = (opts) => {
      seen.push(opts)
      return Promise.resolve(`sdk-${seen.length}`)
    }
    const mgr = createLoadManager(reg, logger, OPTS, () => load)

    await mgr.load('strict')
    await mgr.load('plain')

    assert.equal(seen[0]?.modelFitPolicy, 'refuse')
    assert.equal(seen[1] !== undefined && 'modelFitPolicy' in seen[1], false)
  })

  it('forwards an alias fallbackSrc to the SDK load, and omits it when unset', async () => {
    const reg = createModelRegistry()
    const base = {
      sdkType: 'llamacpp',
      endpointCategory: 'chat',
      config: {}
    }
    reg.register('mirrored', {
      ...base,
      modelSrc: 'hyper://example.invalid/mirrored',
      fallbackSrc: 'https://mirror.example.invalid/model.gguf'
    })
    reg.register('plain', { ...base, modelSrc: 'hyper://example.invalid/plain' })

    const seen: Parameters<LoadModelFn>[0][] = []
    const load: LoadModelFn = (opts) => {
      seen.push(opts)
      return Promise.resolve(`sdk-${seen.length}`)
    }
    const mgr = createLoadManager(reg, logger, OPTS, () => load)

    await mgr.load('mirrored')
    await mgr.load('plain')

    assert.equal(seen[0]?.fallbackSrc, 'https://mirror.example.invalid/model.gguf')
    assert.equal(seen[0] !== undefined && 'fallbackSrc' in seen[0].modelConfig, false)
    assert.equal(seen[1] !== undefined && 'fallbackSrc' in seen[1], false)
  })

  it('dedups concurrent loads of the same alias into one SDK load', async () => {
    const reg = registry('m')
    let calls = 0
    const gate = deferred<string>()
    const load: LoadModelFn = () => {
      calls++
      return gate.promise
    }
    const mgr = createLoadManager(reg, logger, OPTS, () => load)
    const p1 = mgr.load('m')
    const p2 = mgr.load('m')
    gate.resolve('sdk')
    await Promise.all([p1, p2])
    assert.equal(calls, 1)
    assert.equal(reg.getEntry('m')?.state, reg.STATES.READY)
  })

  it('limits concurrency across distinct aliases', async () => {
    const reg = registry('a', 'b', 'c')
    let active = 0
    let peak = 0
    const gates: Record<string, ReturnType<typeof deferred<string>>> = {
      a: deferred(),
      b: deferred(),
      c: deferred()
    }
    const loadFn: LoadModelFn = (opts) => {
      const alias = String(opts.modelSrc).split('/').pop()!
      active++
      peak = Math.max(peak, active)
      return gates[alias]!.promise.then((v) => {
        active--
        return v
      })
    }
    const mgr = createLoadManager(reg, logger, { concurrency: 2, timeoutMs: null }, () => loadFn)
    const pa = mgr.load('a')
    const pb = mgr.load('b')
    const pc = mgr.load('c')
    // a and b run; c is queued behind the concurrency=2 cap.
    await Promise.resolve()
    assert.ok(peak <= 2, `peak concurrency ${peak} should not exceed 2`)
    gates['a']!.resolve('sa')
    gates['b']!.resolve('sb')
    gates['c']!.resolve('sc')
    await Promise.all([pa, pb, pc])
    assert.equal(peak, 2)
    assert.equal(reg.getEntry('c')?.state, reg.STATES.READY)
  })

  it('times out a slow load, cancels it, and resets to IDLE', async () => {
    const reg = registry('m')
    const never = deferred<string>()
    const mgr = createLoadManager(
      reg,
      logger,
      { concurrency: 1, timeoutMs: 20 },
      () => () => never.promise
    )
    await assert.rejects(() => mgr.load('m'), ModelLoadTimeoutError)
    // A timeout is not a fault — the entry is retriable, not stuck in ERROR.
    assert.equal(reg.getEntry('m')?.state, reg.STATES.IDLE)
  })

  it('marks ERROR and rethrows on load failure, then retries next call', async () => {
    const reg = registry('m')
    let attempt = 0
    const load: LoadModelFn = () => {
      attempt++
      return attempt === 1 ? Promise.reject(new Error('boom')) : Promise.resolve('sdk-2')
    }
    const mgr = createLoadManager(reg, logger, OPTS, () => load)
    await assert.rejects(() => mgr.load('m'), /boom/)
    assert.equal(reg.getEntry('m')?.state, reg.STATES.ERROR)
    await mgr.load('m')
    assert.equal(reg.getEntry('m')?.state, reg.STATES.READY)
    assert.equal(attempt, 2)
  })

  it('cancels the SDK load when the last waiter aborts, and unloads a late completion', async () => {
    const reg = registry('m')
    const { load, gate } = gatedLoad('req-x')
    let cancelledWith: string | null = null
    let unloadedWith: string | null = null
    const mgr = createLoadManager(reg, logger, OPTS, () => load, {
      cancel: (rid) => {
        cancelledWith = rid
        return Promise.resolve()
      },
      unload: (id) => {
        unloadedWith = id
        return Promise.resolve()
      }
    })
    const acA = new AbortController()
    const acB = new AbortController()
    const pA = mgr.load('m', acA.signal).catch(() => {})
    const pB = mgr.load('m', acB.signal).catch(() => {})
    await tick()
    acA.abort()
    acB.abort()
    assert.equal(cancelledWith, 'req-x')
    // The SDK load completes anyway (cancel raced it) — the model must be unloaded.
    gate.resolve('sdk-late')
    await Promise.all([pA, pB])
    assert.equal(unloadedWith, 'sdk-late')
    // A disconnect-cancel resets to IDLE (not ERROR), so the model listing
    // doesn't misreport a user-initiated cancel as a failure.
    assert.equal(reg.getEntry('m')?.state, reg.STATES.IDLE)
  })

  it('timeout cancels the in-flight SDK load', async () => {
    const reg = registry('m')
    const { load } = gatedLoad('req-t')
    let cancelledWith: string | null = null
    const mgr = createLoadManager(reg, logger, { concurrency: 1, timeoutMs: 20 }, () => load, {
      cancel: (rid) => {
        cancelledWith = rid
        return Promise.resolve()
      }
    })
    await assert.rejects(() => mgr.load('m'), ModelLoadTimeoutError)
    assert.equal(cancelledWith, 'req-t')
    assert.equal(reg.getEntry('m')?.state, reg.STATES.IDLE)
  })

  it('does not cancel a shared load while another caller still waits', async () => {
    const reg = registry('m')
    const gate = deferred<string>()
    const mgr = createLoadManager(reg, logger, OPTS, () => () => gate.promise)
    const acA = new AbortController()
    const acB = new AbortController()
    const pA = mgr.load('m', acA.signal)
    const pB = mgr.load('m', acB.signal)
    acA.abort() // A leaves; B still waiting → load must continue
    gate.resolve('sdk')
    await Promise.all([pA, pB])
    assert.equal(reg.getEntry('m')?.state, reg.STATES.READY)
  })

  it('isLoading reflects an in-flight load and clears on settle', async () => {
    const reg = registry('m')
    const gate = deferred<string>()
    const mgr = createLoadManager(reg, logger, OPTS, () => () => gate.promise)
    const p = mgr.load('m')
    assert.equal(mgr.isLoading('m'), true)
    gate.resolve('sdk')
    await p
    assert.equal(mgr.isLoading('m'), false)
  })

  describe('with worker recovery', () => {
    function recovery(opts: { retryAfterMs?: number; watch?: Promise<void> } = {}) {
      const reported: number[] = []
      let watchOpens = 0
      return {
        reported,
        watchOpens: () => watchOpens,
        deps: {
          recovery: {
            ensureWatch: () => {
              watchOpens++
              return opts.watch ?? Promise.resolve()
            },
            generation: () => 3,
            reportLoss: (generation: number) => {
              reported.push(generation)
            },
            retryAfterMs: () => opts.retryAfterMs ?? 0
          }
        }
      }
    }

    function sdkError(code: number): Error {
      return Object.assign(new Error(`code ${code}`), { code })
    }

    it('refuses a load during the backoff before it opens a watch or marks it loading', async () => {
      const reg = registry('m')
      const r = recovery({ retryAfterMs: 1500 })
      const mgr = createLoadManager(reg, logger, OPTS, () => () => Promise.resolve('sdk'), r.deps)
      await assert.rejects(
        () => mgr.load('m'),
        (err: unknown) => err instanceof WorkerBackoffError && err.retryAfterMs === 1500
      )
      assert.equal(reg.getEntry('m')?.state, reg.STATES.IDLE)
      assert.equal(r.watchOpens(), 0)
    })

    it('skips the load when beforeStart answers false', async () => {
      const reg = registry('m')
      let calls = 0
      const load: LoadModelFn = () => {
        calls++
        return Promise.resolve('sdk')
      }
      const mgr = createLoadManager(reg, logger, OPTS, () => load, recovery().deps)
      await assert.rejects(
        () => mgr.load('m', undefined, { beforeStart: () => false }),
        LoadSkippedError
      )
      assert.equal(calls, 0)
      assert.equal(reg.getEntry('m')?.state, reg.STATES.IDLE)
    })

    it('ends the watch wait on a disconnect without calling the SDK', async () => {
      const reg = registry('m')
      let calls = 0
      const load: LoadModelFn = () => {
        calls++
        return Promise.resolve('sdk')
      }
      const r = recovery({ watch: new Promise<void>(() => {}) })
      const mgr = createLoadManager(reg, logger, OPTS, () => load, r.deps)
      const ac = new AbortController()
      const loading = mgr.load('m', ac.signal)
      await tick()
      ac.abort()
      await assert.rejects(loading, /cancelled/)
      assert.equal(calls, 0)
      assert.equal(reg.getEntry('m')?.state, reg.STATES.IDLE)
    })

    it('leaves a load whose worker crashed idle and reports the loss', async () => {
      const reg = registry('m')
      const r = recovery()
      const failure = sdkError(SDK_CLIENT_ERROR_CODES.WORKER_CRASHED)
      const mgr = createLoadManager(reg, logger, OPTS, () => () => Promise.reject(failure), r.deps)
      await assert.rejects(() => mgr.load('m'), failure)
      assert.equal(reg.getEntry('m')?.state, reg.STATES.IDLE)
      assert.deepEqual(r.reported, [3])
    })

    for (const [name, code] of [
      ['a failed worker start', SDK_CLIENT_ERROR_CODES.WORKER_STARTUP_FAILED],
      ['a rejected worker config', SDK_SERVER_ERROR_CODES.SET_CONFIG_FAILED]
    ] as const) {
      it(`keeps ${name} as an error and still reports it`, async () => {
        const reg = registry('m')
        const r = recovery()
        const failure = sdkError(code)
        const mgr = createLoadManager(reg, logger, OPTS, () => () => Promise.reject(failure), r.deps)
        await assert.rejects(() => mgr.load('m'), failure)
        assert.equal(reg.getEntry('m')?.state, reg.STATES.ERROR)
        assert.deepEqual(r.reported, [3])
      })
    }
  })

  it('settled resolves even when the load fails', async () => {
    const reg = registry('m')
    const mgr = createLoadManager(reg, logger, OPTS, () => () => Promise.reject(new Error('x')))
    const p = mgr.load('m').catch(() => {})
    await mgr.settled('m')
    await p
    assert.equal(reg.getEntry('m')?.state, reg.STATES.ERROR)
  })
})
