import { after, describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { startCliServer } from '../helpers/cli.js'
import { writeConfigDir } from '../helpers/config.js'

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const workerDir = mkdtempSync(join(PACKAGE_ROOT, '.tmp-crash-worker-'))
after(() => rmSync(workerDir, { recursive: true, force: true }))

const spawnLog = join(workerDir, 'spawns.log')
const sdkRequire = createRequire(import.meta.resolve('@qvac/sdk/package'))
const bareFs = pathToFileURL(sdkRequire.resolve('bare-fs')).href

// Built on the addon-free plugin of plugins.test.ts. Each worker start appends
// to the spawn log, and a model can exit on chosen load attempts, counted in a
// file so the count survives the worker.
const WORKER_ENTRY = `
import { z } from 'zod'
import fs from ${JSON.stringify(bareFs)}
import { startWorker } from '@qvac/sdk/worker'

fs.appendFileSync(${JSON.stringify(spawnLog)}, Date.now() + '\\n')

function countLoad(file) {
  const count = (fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0) + 1
  fs.writeFileSync(file, String(count))
  return count
}

const crashPlugin = {
  modelType: 'crash-plugin',
  displayName: 'Crash',
  addonPackage: '@qvac/crash-plugin',
  loadConfigSchema: z.object({
    counterFile: z.string().optional(),
    exitOnLoads: z.array(z.number()).optional(),
    blockNextLoadFile: z.string().optional()
  }),
  skipPrimaryModelPathValidation: true,
  createModel({ modelConfig }) {
    const { counterFile, exitOnLoads = [], blockNextLoadFile } = modelConfig ?? {}
    return {
      model: {
        load: async function () {
          if (counterFile && exitOnLoads.includes(countLoad(counterFile))) Bare.exit(1)
          if (blockNextLoadFile && fs.existsSync(blockNextLoadFile)) {
            fs.unlinkSync(blockNextLoadFile)
            // Stay in load, not yet registered, until SDK auto-close stops this worker.
            await new Promise(() => {})
          }
        },
        unload: async function () {}
      }
    }
  },
  handlers: {
    echo: {
      requestSchema: z.object({}),
      responseSchema: z.object({ ok: z.boolean() }),
      streaming: false,
      handler: async function () {
        return { ok: true }
      }
    },
    crash: {
      requestSchema: z.object({}),
      responseSchema: z.object({}),
      streaming: false,
      handler: async function () {
        Bare.exit(1)
      }
    },
    exitSoon: {
      requestSchema: z.object({}),
      responseSchema: z.object({ ok: z.boolean() }),
      streaming: false,
      handler: async function () {
        setTimeout(() => Bare.exit(1), 200)
        return { ok: true }
      }
    },
    exitBeforeChunk: {
      requestSchema: z.object({}),
      responseSchema: z.object({ n: z.number() }),
      streaming: true,
      handler: async function* () {
        Bare.exit(1)
      }
    },
    exitAfterChunk: {
      requestSchema: z.object({}),
      responseSchema: z.object({ n: z.number() }),
      streaming: true,
      handler: async function* () {
        yield { n: 1 }
        await new Promise((resolve) => setTimeout(resolve, 200))
        Bare.exit(1)
      }
    }
  }
}

export default function start({ ipc }, ready) {
  return startWorker(ipc, ready, { plugins: [crashPlugin] })
}
`

writeFileSync(join(workerDir, 'worker.entry.mjs'), WORKER_ENTRY)
for (const name of ['a', 'b']) writeFileSync(join(workerDir, `${name}.bin`), '')

// Read once when the SDK client loads, so it has to be set before that import.
process.env['QVAC_WORKER_PATH'] = join(workerDir, 'worker.entry.mjs')
const { useModelServer } = await import('../helpers/server.js')

interface ModelOptions {
  preload?: boolean
  exitOnLoads?: number[]
}

function model(name: 'a' | 'b', opts: ModelOptions = {}) {
  return {
    src: join(workerDir, `${name}.bin`),
    type: 'crash-plugin',
    preload: opts.preload ?? true,
    ...(opts.exitOnLoads !== undefined && {
      config: {
        counterFile: join(mkdtempSync(join(workerDir, 'count-')), 'loads'),
        exitOnLoads: opts.exitOnLoads
      }
    })
  }
}

function spawns(): number[] {
  if (!existsSync(spawnLog)) return []
  return readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean).map(Number)
}

async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(100)
  }
  assert.fail(`timed out waiting for ${what}`)
}

type Inject = (opts: {
  method: 'GET' | 'POST' | 'DELETE'
  url: string
  payload?: object
}) => Promise<{
  statusCode: number
  payload: string
  headers: Record<string, unknown>
  json: () => unknown
}>

function client(inject: Inject) {
  return {
    invoke: (alias: string, handler: string, stream = false) =>
      inject({
        method: 'POST',
        url: '/qvac/v1/plugins/crash-plugin/invoke',
        payload: { model: alias, handler, params: {}, ...(stream && { stream: true }) }
      }),
    states: async (): Promise<Record<string, string>> => {
      const res = await inject({ method: 'GET', url: '/v1/models' })
      const { data } = res.json() as { data: Array<{ id: string; state: string }> }
      return Object.fromEntries(data.map((m) => [m.id, m.state]))
    },
    unload: (alias: string) => inject({ method: 'DELETE', url: `/v1/models/${alias}` })
  }
}

function errorCode(res: { json: () => unknown }): string {
  return (res.json() as { error: { code: string } }).error.code
}

describe('worker crash with lazy loading off', () => {
  const server = useModelServer(
    {
      serve: {
        load: { lazy: false },
        models: { a: model('a'), b: model('b', { exitOnLoads: [2] }) }
      }
    },
    { enableAdmin: true }
  )
  const api = () => client((opts) => server().inject(opts))

  it('reloads both models with no traffic, even when a reload crashes again', async () => {
    assert.equal((await api().invoke('a', 'echo')).statusCode, 200)
    const before = spawns().length

    assert.equal((await api().invoke('a', 'exitSoon')).statusCode, 200)
    const repliedAt = Date.now()
    await waitFor(async () => (await api().states())['a'] !== 'ready', 'a to leave ready')
    await waitFor(async () => {
      const states = await api().states()
      return states['a'] === 'ready' && states['b'] === 'ready' && spawns().length >= before + 2
    }, 'both models to be reloaded after the second crash')

    // The worker exits 200 ms after its reply, then the first reload waits 1 s.
    // b exits on that reload, so the next worker start waits 2 s.
    const [first, second] = spawns().slice(before)
    assert.ok(first! - repliedAt >= 1000, `first restart ${first! - repliedAt} ms after the reply`)
    assert.ok(second! - first! >= 1900, `spawns ${second! - first!} ms apart`)
    assert.equal((await api().invoke('b', 'echo')).statusCode, 200)
  })

  it('answers 503 worker_restarting while a lost model waits, and lets DELETE stop its reload', async () => {
    const crashed = await api().invoke('a', 'crash')
    assert.equal(crashed.statusCode, 503)
    assert.equal(errorCode(crashed), 'worker_restarting')
    assert.ok(Number(crashed.headers['retry-after']) >= 1)

    const waiting = await api().invoke('a', 'echo')
    assert.equal(waiting.statusCode, 503)
    assert.equal(errorCode(waiting), 'worker_restarting')

    assert.equal((await api().unload('a')).statusCode, 200)
    await waitFor(async () => (await api().states())['b'] === 'ready', 'b to be reloaded')
    assert.equal((await api().states())['a'], 'idle')
    assert.equal(errorCode(await api().invoke('a', 'echo')), 'model_not_loaded')
  })
})

describe('last-model DELETE during background recovery', () => {
  const block = join(workerDir, 'block-next-b-load')
  const server = useModelServer(
    {
      serve: {
        load: { lazy: false },
        models: { a: model('a'), b: { ...model('b'), config: { blockNextLoadFile: block } } }
      }
    },
    { enableAdmin: true }
  )

  it('leaves A idle and restores B without inference traffic', async () => {
    const api = client((opts) => server().inject(opts))
    writeFileSync(block, '')
    assert.equal((await api.invoke('a', 'crash')).statusCode, 503)
    await waitFor(async () => {
      const states = await api.states()
      return states['a'] === 'ready' && states['b'] === 'loading' && !existsSync(block)
    }, 'B to enter its reload after A recovered')

    assert.equal((await api.unload('a')).statusCode, 200)
    await waitFor(async () => (await api.states())['b'] === 'ready', 'B to recover from auto-close')
    assert.equal((await api.states())['a'], 'idle')
    assert.equal((await api.invoke('b', 'echo')).statusCode, 200)
  })
})

describe('worker crash with lazy loading on', () => {
  const server = useModelServer(
    { serve: { models: { a: model('a'), b: model('b') } } },
    { enableAdmin: true }
  )
  const api = () => client((opts) => server().inject(opts))

  it('reloads on the next request and never answers 500', async () => {
    assert.equal((await api().invoke('a', 'crash')).statusCode, 503)
    const statuses: number[] = []
    await waitFor(async () => {
      const res = await api().invoke('a', 'echo')
      statuses.push(res.statusCode)
      return res.statusCode === 200
    }, 'a to answer again')
    assert.ok(!statuses.includes(500), `statuses: ${statuses.join(',')}`)
  })

  it('starts one worker for many concurrent retries across models', async () => {
    assert.equal((await api().invoke('a', 'crash')).statusCode, 503)
    await sleep(2_500)
    const before = spawns().length
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => api().invoke(i % 2 === 0 ? 'a' : 'b', 'echo'))
    )
    for (const res of results) assert.ok([200, 503].includes(res.statusCode), res.payload)
    assert.equal(spawns().length, before + 1)
  })

  it('answers 503 with Retry-After for a stream that crashes before its first chunk', async () => {
    await waitFor(async () => (await api().invoke('a', 'echo')).statusCode === 200, 'a to answer')
    const res = await api().invoke('a', 'exitBeforeChunk', true)
    assert.equal(res.statusCode, 503)
    assert.equal(errorCode(res), 'worker_restarting')
    assert.ok(Number(res.headers['retry-after']) >= 1)
  })

  it('ends a stream that crashes after its first chunk with a worker_restarting frame', async () => {
    await waitFor(async () => (await api().invoke('a', 'echo')).statusCode === 200, 'a to answer')
    const res = await api().invoke('a', 'exitAfterChunk', true)
    assert.equal(res.statusCode, 200)
    assert.match(res.payload, /plugin\.invocation\.chunk/)
    assert.match(res.payload, /"code":"worker_restarting"/)
  })

  it('still recovers after DELETE closed the worker and a reload opened a new one', async () => {
    await waitFor(async () => (await api().invoke('a', 'echo')).statusCode === 200, 'a to answer')
    for (const alias of ['a', 'b']) {
      if ((await api().states())[alias] === 'ready') {
        assert.equal((await api().unload(alias)).statusCode, 200)
      }
    }
    await waitFor(async () => (await api().invoke('a', 'echo')).statusCode === 200, 'a to reload')
    assert.equal((await api().invoke('a', 'crash')).statusCode, 503)
    await waitFor(async () => (await api().states())['a'] !== 'ready', 'a to leave ready')
    await waitFor(async () => (await api().invoke('a', 'echo')).statusCode === 200, 'a to recover')
  })
})

describe('worker crash during the backoff before close', () => {
  const server = useModelServer(
    { serve: { load: { lazy: false }, models: { a: model('a') } } },
    { enableAdmin: true }
  )

  it('starts no worker after the server closes', async () => {
    const api = client((opts) => server().inject(opts))
    assert.equal((await api.invoke('a', 'crash')).statusCode, 503)
    const before = spawns().length
    await server().close()
    await sleep(1_500)
    assert.equal(spawns().length, before)
  })
})

describe('cold start through the CLI with a model that exits on its first load', () => {
  for (const order of ['first', 'last'] as const) {
    it(`starts and reloads both models when that model is ${order}`, async (t: TestContext) => {
      const models =
        order === 'first'
          ? { b: model('b', { exitOnLoads: [1] }), a: model('a') }
          : { a: model('a'), b: model('b', { exitOnLoads: [1] }) }
      const cwd = await writeConfigDir(t, { serve: { load: { lazy: false }, models } })
      const srv = await startCliServer(t, [], { cwd, readyTimeoutMs: 60_000 })
      const api = client(async (opts) => {
        const res = await fetch(`${srv.baseUrl}${opts.url}`, { method: opts.method })
        const payload = await res.text()
        return {
          statusCode: res.status,
          payload,
          headers: Object.fromEntries(res.headers),
          json: () => JSON.parse(payload) as unknown
        }
      })
      try {
        await waitFor(async () => {
          const states = await api.states()
          return states['a'] === 'ready' && states['b'] === 'ready'
        }, 'both models to be ready')
      } finally {
        // Release the server's cwd before the test runner removes it on Windows.
        await srv.stop()
      }
    })
  }
})
