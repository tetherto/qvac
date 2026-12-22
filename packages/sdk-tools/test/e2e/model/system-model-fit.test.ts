import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { useModelServer } from '../helpers/server.js'
import { assertStatusAndError } from '../helpers/http.js'
import { runCli } from '../helpers/cli.js'
import { writeConfigDir } from '../helpers/config.js'

const ALIAS = 'fit-llm'
const VERDICTS = ['fits', 'does-not-fit', 'unknown']

// preload:false: the point of the endpoint is asking before anything loads.
const FIT_CONFIG = {
  serve: {
    models: {
      [ALIAS]: { model: 'QWEN3_600M_INST_Q4', preload: false, config: { ctxSize: 2048 } }
    }
  }
}

interface Metric {
  status: string
  value?: unknown
}

interface SystemResult {
  object: string
  capabilities: { memory: { totalBytes: Metric } }
  sample?: { sampledAt: number; memory: { usedBytes: Metric } }
}

interface FitResult {
  object: string
  verdict: string
  settings: { strategy: string; reserveBytes?: number }
  pools: Array<{
    id: string
    unified: boolean
    usedBytes: number
    reserveBytes?: number
    limitBytes?: number
  }>
  models: Array<{
    model: string
    status: string
    engineStatus: string
    devices: Array<{ id: string; name: string; unified: boolean; usedBytes: number }>
    stats: Record<string, unknown>
    reason?: string
  }>
}

const FIT_EXIT_CODES: Record<string, number> = { fits: 0, 'does-not-fit': 2, unknown: 3 }

const TOTAL_MEMORY = {
  strategy: 'use-total-memory',
  reserveBytes: 2147483648
} as const

// Free memory moves between two calls, so the answer is compared without it.
// Under use-total-memory the memory available stays put and is compared too.
function answer(result: FitResult) {
  return {
    verdict: result.verdict,
    settings: result.settings,
    pools: result.pools.map(({ id, unified, usedBytes, reserveBytes, limitBytes }) => ({
      id,
      unified,
      usedBytes,
      reserveBytes,
      limitBytes
    })),
    models: result.models.map(({ model, status, engineStatus, stats, reason, devices }) => ({
      model,
      status,
      engineStatus,
      stats,
      reason,
      devices: devices.map(({ id, name, unified, usedBytes }) => ({ id, name, unified, usedBytes }))
    }))
  }
}

describe('qvac system and models/fit: real host', () => {
  const server = useModelServer(FIT_CONFIG)

  function fit(payload: unknown) {
    return server().inject({
      method: 'POST',
      url: '/qvac/v1/models/fit',
      payload: payload as object
    })
  }

  it('reports total memory, without a sample by default', async () => {
    const res = await server().inject({ method: 'GET', url: '/qvac/v1/system' })
    assert.equal(res.statusCode, 200, res.payload)

    const body = res.json() as SystemResult
    assert.equal(body.object, 'system')
    const total = body.capabilities.memory.totalBytes
    assert.equal(total.status, 'supported')
    assert.ok(typeof total.value === 'number' && total.value > 0)
    assert.equal(body.sample, undefined)
  })

  it('adds a sample when asked', async () => {
    const res = await server().inject({ method: 'GET', url: '/qvac/v1/system?sample=true' })
    assert.equal(res.statusCode, 200, res.payload)

    const sample = (res.json() as SystemResult).sample
    assert.ok(sample, 'expected a sample')
    assert.ok(sample.sampledAt > 0)
    assert.equal(sample.memory.usedBytes.status, 'supported')
  })

  it('assesses a configured alias without loading it', async () => {
    const res = await fit({ models: [{ model: ALIAS }] })
    assert.equal(res.statusCode, 200, res.payload)

    const body = res.json() as FitResult
    assert.equal(body.object, 'model_fit')
    assert.ok(VERDICTS.includes(body.verdict), `unexpected verdict ${body.verdict}`)
    assert.equal(body.models.length, 1)
    assert.equal(body.models[0]!.model, ALIAS)
    assert.ok(VERDICTS.includes(body.models[0]!.status))
    assert.ok(Array.isArray(body.pools))
    assert.ok(Array.isArray(body.models[0]!.devices))
    assert.equal(typeof body.models[0]!.stats, 'object')
    assert.equal(body.settings.reserveBytes, undefined, 'no reserve was set')
    for (const pool of body.pools.filter((entry) => entry.limitBytes !== undefined)) {
      assert.ok(
        pool.reserveBytes !== undefined && pool.reserveBytes <= 1024 ** 3,
        `pool ${pool.id} keeps ${pool.reserveBytes} bytes, over the 1 GiB default`
      )
    }

    const entry = server().qvac.registry.getEntry(ALIAS)
    assert.notEqual(entry?.state, server().qvac.registry.STATES.READY, 'fit must not load')
  })

  it('answers a config value the engine refuses with a 400', async () => {
    const res = await fit({ models: [{ model: ALIAS, modelConfig: { ctxSize: 'bad' } }] })
    assertStatusAndError(res, 400, 'invalid_model_config')
  })

  it('assesses an alias and a constant together, in request order', async () => {
    const res = await fit({
      models: [
        { model: ALIAS, modelConfig: { ctxSize: 4096 } },
        { model: 'EMBEDDINGGEMMA_300M_Q4_0' }
      ]
    })
    assert.equal(res.statusCode, 200, res.payload)

    const body = res.json() as FitResult
    assert.ok(VERDICTS.includes(body.verdict), `unexpected verdict ${body.verdict}`)
    assert.deepEqual(
      body.models.map((m) => m.model),
      [ALIAS, 'EMBEDDINGGEMMA_300M_Q4_0']
    )
    for (const model of body.models) {
      assert.ok(VERDICTS.includes(model.status), `unexpected status ${model.status}`)
    }
  })

  it('judges by the settings the request names, and reports them', async () => {
    const res = await fit({ models: [{ model: ALIAS }], ...TOTAL_MEMORY })
    assert.equal(res.statusCode, 200, res.payload)

    const body = res.json() as FitResult
    assert.deepEqual(body.settings, TOTAL_MEMORY)
    assert.ok(VERDICTS.includes(body.models[0]!.engineStatus))
    for (const pool of body.pools) {
      assert.equal(typeof pool.limitBytes, 'number', `pool ${pool.id} has no memory available`)
    }
  })

  it('answers a negative reserve with a 400', async () => {
    const res = await fit({ models: [{ model: ALIAS }], reserveBytes: -1 })
    assertStatusAndError(res, 400, 'invalid_request')
  })

  it('gives the same answer as qvac-sdk fit for the same input', async (t) => {
    const res = await fit({
      models: [
        { model: ALIAS, modelConfig: { ctxSize: 4096 } },
        { model: 'EMBEDDINGGEMMA_300M_Q4_0' }
      ],
      ...TOTAL_MEMORY
    })
    assert.equal(res.statusCode, 200, res.payload)
    const fromRoute = res.json() as FitResult

    const cli = await runCli(
      [
        'fit',
        ALIAS,
        'EMBEDDINGGEMMA_300M_Q4_0',
        '--set',
        `${ALIAS}:ctxSize=4096`,
        '--strategy',
        TOTAL_MEMORY.strategy,
        '--reserve-bytes',
        String(TOTAL_MEMORY.reserveBytes),
        '--json'
      ],
      { cwd: await writeConfigDir(t, FIT_CONFIG), timeoutMs: 120_000 }
    )
    const fromCli = JSON.parse(cli.stdout) as FitResult

    assert.deepEqual(answer(fromCli), answer(fromRoute))
    assert.equal(cli.code, FIT_EXIT_CODES[fromCli.verdict], cli.stderr)
  })
})
