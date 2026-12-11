import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { createModelRegistry } from '@/serve/core/model-registry'
import {
  createLoadManager,
  type LoadManagerDeps,
  type LoadModelFn
} from '@/serve/core/load-manager'
import { ensureReady, resolveAndCheckModel } from '@/serve/core/plugins/require-model'
import { createLogger } from '@/logger'
import type { QvacContext } from '@/serve/core/context'
import { HttpError } from '@/serve/lib/http-error'
import { SDK_CLIENT_ERROR_CODES, WorkerStartupError } from '@qvac/sdk'

const logger = createLogger('silent')

const CONFIG_ENTRY = {
  alias: 'm',
  modelSrc: 'hyper://example.invalid/m',
  sdkType: 'llamacpp',
  endpointCategory: 'chat',
  isDefault: false,
  preload: false,
  config: {}
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeCtx(loadFn: LoadModelFn, deps: LoadManagerDeps, cancelOnDisconnect: boolean) {
  const registry = createModelRegistry()
  const loadManager = createLoadManager(
    registry,
    logger,
    { concurrency: 4, timeoutMs: null },
    () => loadFn,
    deps
  )
  const serveConfig = {
    models: new Map([['m', CONFIG_ENTRY]]),
    load: { lazy: true, concurrency: 4, timeoutMs: null, cancelOnDisconnect }
  }
  const recovery = { retryAfterMs: () => 0 }
  return { registry, loadManager, serveConfig, logger, recovery } as unknown as QvacContext
}

function fakeReply() {
  const raw = new EventEmitter()
  return { reply: { raw } as unknown as FastifyReply, raw }
}

// A request and a reply backed by separate streams, so a test can tell which
// one the disconnect signal is bound to.
function fakeExchange(ctx: QvacContext) {
  const reqRaw = new EventEmitter()
  const replyRaw = new EventEmitter()
  return {
    req: { raw: reqRaw, server: { qvac: ctx } } as unknown as FastifyRequest,
    reply: { raw: replyRaw } as unknown as FastifyReply,
    reqRaw,
    replyRaw
  }
}

describe('ensureReady worker startup diagnostics', () => {
  async function httpError(error: unknown): Promise<HttpError> {
    const ctx = makeCtx(() => Promise.reject(error), {}, false)
    try {
      await ensureReady(ctx, 'm', CONFIG_ENTRY, 'm')
      assert.fail('load must fail')
    } catch (err) {
      assert.ok(err instanceof HttpError)
      assert.equal(err.status, 503)
      assert.equal(err.code, 'model_load_failed')
      return err
    }
  }

  function startupError(failure: {
    exitCode?: number | null
    exitSignal?: NodeJS.Signals | null
    timedOut?: boolean
  }) {
    return new WorkerStartupError(
      'Worker failed before signalling ready',
      { exitCode: null, exitSignal: null, timedOut: false, ...failure },
      new Error('/private/worker: private diagnostic marker')
    )
  }

  for (const exit of [
    { exitCode: null, exitSignal: 'SIGABRT' as const },
    { exitCode: 134, exitSignal: null },
    { exitCode: 0, exitSignal: null }
  ]) {
    it(`reports an early exit (${exit.exitCode}, ${exit.exitSignal}) without claiming a timeout`, async () => {
      const result = await httpError(startupError(exit))

      assert.equal(
        result.message,
        `Model "m" failed to load: Worker process exited (${exit.exitSignal ? `signal ${exit.exitSignal}` : `code ${exit.exitCode}`}) before it was ready`
      )
    })
  }

  it('reports a startup timeout without copying SDK diagnostics', async () => {
    const result = await httpError(startupError({ timedOut: true }))
    assert.equal(
      result.message,
      'Model "m" failed to load: Worker did not finish starting before the startup timeout'
    )
  })

  it("reports a worker's own startup error without copying it", async () => {
    const result = await httpError(startupError({}))
    assert.equal(result.message, 'Model "m" failed to load: Worker failed before it was ready')
    assert.doesNotMatch(result.message, /private/)
  })

  it('preserves the original SDK error and its cause', async () => {
    const error = startupError({ exitCode: 1 })
    const cause = error.cause
    const originalMessage = error.message

    await httpError(error)

    assert.equal(error.cause, cause)
    assert.equal(error.message, originalMessage)
  })

  it('leaves ordinary errors, non-errors and untyped lookalikes unchanged', async () => {
    const lookalike = new Error('ordinary error', {
      cause: { timedOut: true, exitCode: 1 }
    })
    for (const error of [lookalike, new Error('plain error'), 'plain failure']) {
      const result = await httpError(error)
      const message = error instanceof Error ? error.message : error
      assert.equal(result.message, `Model "m" failed to load: ${message}`)
    }
  })
})

describe('ensureReady after a worker loss', () => {
  function lossCtx(opts: {
    lazy: boolean
    lost?: boolean
    retryAfterMs?: number
    load?: LoadModelFn
  }) {
    const registry = createModelRegistry()
    const retryAfterMs = () => opts.retryAfterMs ?? 0
    const loadManager = createLoadManager(
      registry,
      logger,
      { concurrency: 4, timeoutMs: null },
      () => opts.load ?? (() => Promise.resolve('sdk')),
      {
        recovery: {
          ensureWatch: () => Promise.resolve(),
          generation: () => 0,
          reportLoss: () => {},
          retryAfterMs
        }
      }
    )
    const serveConfig = {
      models: new Map([['m', CONFIG_ENTRY]]),
      load: { lazy: opts.lazy, concurrency: 4, timeoutMs: null, cancelOnDisconnect: false }
    }
    const recovery = { isLost: () => opts.lost === true, retryAfterMs }
    return { registry, loadManager, serveConfig, logger, recovery } as unknown as QvacContext
  }

  async function rejection(ctx: QvacContext): Promise<HttpError> {
    try {
      await ensureReady(ctx, 'm', CONFIG_ENTRY, 'm')
    } catch (err) {
      assert.ok(err instanceof HttpError)
      return err
    }
    assert.fail('ensureReady must reject')
  }

  it('answers 503 worker_restarting for a lost model with lazy loading off', async () => {
    const err = await rejection(lossCtx({ lazy: false, lost: true, retryAfterMs: 2500 }))
    assert.equal(err.status, 503)
    assert.equal(err.code, 'worker_restarting')
    assert.equal(err.retryAfterSeconds, 3)
  })

  it('keeps 503 model_not_loaded without Retry-After for a model that was never lost', async () => {
    const err = await rejection(lossCtx({ lazy: false }))
    assert.equal(err.code, 'model_not_loaded')
    assert.equal(err.retryAfterSeconds, undefined)
  })

  it('answers 503 worker_restarting while model loads back off', async () => {
    const err = await rejection(lossCtx({ lazy: true, retryAfterMs: 1500 }))
    assert.equal(err.code, 'worker_restarting')
    assert.equal(err.retryAfterSeconds, 2)
  })

  it('adds Retry-After to a load that lost its worker, and to no other load failure', async () => {
    const crashed = Object.assign(new Error('worker crashed'), {
      code: SDK_CLIENT_ERROR_CODES.WORKER_CRASHED
    })
    const lost = await rejection(lossCtx({ lazy: true, load: () => Promise.reject(crashed) }))
    assert.equal(lost.code, 'model_load_failed')
    assert.equal(lost.retryAfterSeconds, 1)

    const broken = new Error('bad weights')
    const failed = await rejection(lossCtx({ lazy: true, load: () => Promise.reject(broken) }))
    assert.equal(failed.code, 'model_load_failed')
    assert.equal(failed.retryAfterSeconds, undefined)
  })
})

describe('ensureReady disconnect handling', () => {
  it('cancels the in-flight load when the client disconnects mid-load', async () => {
    const gate = deferred<string>()
    const loadFn: LoadModelFn = () => {
      const p = gate.promise as Promise<string> & { requestId?: string }
      p.requestId = 'req-d'
      return p
    }
    let cancelledWith: string | null = null
    const ctx = makeCtx(
      loadFn,
      {
        cancel: (rid) => {
          cancelledWith = rid
          return Promise.resolve()
        },
        unload: () => Promise.resolve()
      },
      true
    )
    const { reply, raw } = fakeReply()

    const settled = ensureReady(ctx, 'm', CONFIG_ENTRY, 'm', reply).catch((e) => e)
    await new Promise((r) => setTimeout(r, 0))
    raw.emit('close') // client disconnects

    assert.equal(cancelledWith, 'req-d')
    gate.resolve('sdk-late')
    const err = await settled
    assert.ok(err instanceof HttpError)
    assert.equal(err.code, 'model_load_failed')
  })

  it('keeps loading when cancelOnDisconnect is false', async () => {
    const gate = deferred<string>()
    const loadFn: LoadModelFn = () => {
      const p = gate.promise as Promise<string> & { requestId?: string }
      p.requestId = 'req-n'
      return p
    }
    let cancelCalled = false
    const ctx = makeCtx(
      loadFn,
      {
        cancel: () => {
          cancelCalled = true
          return Promise.resolve()
        },
        unload: () => Promise.resolve()
      },
      false
    )
    const { reply, raw } = fakeReply()

    const settled = ensureReady(ctx, 'm', CONFIG_ENTRY, 'm', reply)
    await new Promise((r) => setTimeout(r, 0))
    raw.emit('close') // disconnect ignored — load continues
    gate.resolve('sdk-ok')

    const entry = await settled
    assert.equal(cancelCalled, false)
    assert.equal(entry.state, ctx.registry.STATES.READY)
  })
})

// `ensureReady` aborts on whatever stream it is handed; which one that is gets
// decided here. These cases pass a distinct request and reply stream so the
// choice is observable.
describe('resolveAndCheckModel disconnect wiring', () => {
  function gatedCtx(requestId: string, cancelOnDisconnect = true) {
    const gate = deferred<string>()
    const loadFn: LoadModelFn = () => {
      const p = gate.promise as Promise<string> & { requestId?: string }
      p.requestId = requestId
      return p
    }
    const cancelled: { rid: string | null } = { rid: null }
    const ctx = makeCtx(
      loadFn,
      {
        cancel: (rid) => {
          cancelled.rid = rid
          return Promise.resolve()
        },
        unload: () => Promise.resolve()
      },
      cancelOnDisconnect
    )
    return { ctx, gate, cancelled }
  }

  it('ignores request-stream close, which Fastify fires once the body is read', async () => {
    const { ctx, gate, cancelled } = gatedCtx('req-body')
    const { req, reply, reqRaw } = fakeExchange(ctx)

    const settled = resolveAndCheckModel(req, reply, 'm', 'chat')
    await new Promise((r) => setTimeout(r, 0))
    reqRaw.emit('close')

    assert.equal(cancelled.rid, null, 'end of the request body must not cancel the load')
    gate.resolve('sdk-ok')

    const model = await settled
    assert.equal(model.entry.state, ctx.registry.STATES.READY)
  })

  it('cancels on reply-stream close, which marks a real client disconnect', async () => {
    const { ctx, gate, cancelled } = gatedCtx('reply-drop')
    const { req, reply, replyRaw } = fakeExchange(ctx)

    const settled = resolveAndCheckModel(req, reply, 'm', 'chat').catch((e) => e)
    await new Promise((r) => setTimeout(r, 0))
    replyRaw.emit('close')

    assert.equal(cancelled.rid, 'reply-drop')
    gate.resolve('sdk-late')

    const err = await settled
    assert.ok(err instanceof HttpError)
    assert.equal(err.code, 'model_load_failed')
  })
})
