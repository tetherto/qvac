import test from 'brittle'
import env from 'bare-env'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { llmPlugin } from '@/plugins/builtin/llamacpp-completion/plugin'
import { __kvCacheSessionTestHooks } from '@/plugins/builtin/llamacpp-completion/ops/kv-cache-session'
import { clearPlugins, registerPlugin } from '@/plugins'
import { close, send, stream } from '@/dispatch'
import {
  addModelLease,
  clearRegistry,
  registerModel,
  unregisterModel,
  type AnyModel
} from '@/runtime/model-registry'
import { clearSessions } from '@/runtime/session-registry'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { getAppDir, getRunDir, releaseRunSlot } from '@/runtime/app-storage'
import { recordKvCacheDirId } from '@/utils/cache/kv-cache-dir-id'
import { getKVCacheDir } from '@/utils/cache/paths'
import { KvCacheSeedSourceNotFoundError, SessionNotOpenError } from '@/errors/index'
import { ModelType } from '@/schemas'
import type { Request } from '@/schemas'
import { useTempHome, waitUntil } from './fixtures/app-home'

// What a session opened with a grant can learn from, or do to, KV caches it did
// not make. Requests go through dispatch, so the session checks, the plugin
// invoke path and the request registry are the real ones. The addon is a
// stand-in that reuses a prefix the way the real one does with sharing off: it
// holds conversations by `cacheKey`, restores one from its file, and reports the
// tokens it did not reuse as `promptTokens`, the number a session would probe.

type Message = { role: string; content: string }
type Teardown = { teardown(fn: () => void | Promise<void>): void }
type CompletionOptions = {
  sessionId?: string
  modelId?: string
  kvCache?: string | boolean
  seedFrom?: string
  requestId?: string
}

// The engine reads HOME each time it starts, and these tests delete every KV
// cache under it, so the real home must be out of reach from the first line.
env['HOME'] = path.join(os.tmpdir(), `qvac-inference-session-kv-cache-test-${os.pid()}`)

const MODEL = 'private-cache-model'
const GRANT = ['completion/completionStream']
const REPLY = 'Noted.'
const SECRET: Message[] = [
  { role: 'system', content: 'You are a helpful assistant.' },
  { role: 'user', content: 'The code word for the vault is heron seven four' }
]

function tokensOf(messages: Message[]): string[] {
  return messages.flatMap((message) => [`<${message.role}>`, ...message.content.split(' ')])
}

function commonPrefix(a: string[], b: string[]): number {
  let length = 0
  while (length < a.length && length < b.length && a[length] === b[length]) length++
  return length
}

function readLedger(file: string | undefined): string[] {
  if (file === undefined || !fs.existsSync(file)) return []
  return JSON.parse(fs.readFileSync(file, 'utf8') as string) as string[]
}

function registerProbeModel(modelId: string, config: Record<string, unknown> = {}) {
  const held = new Map<string, string[]>()
  const addon = { runs: 0, blockRuns: false }
  const model = {
    load: () => Promise.resolve(),
    unload: () => Promise.resolve(),
    saveCache(cacheKey: string) {
      const ledger = held.get(cacheKey)
      if (!ledger) return Promise.reject(new Error(`no conversation is cached for ${cacheKey}`))
      fs.writeFileSync(cacheKey, JSON.stringify(ledger))
      return Promise.resolve()
    },
    discardCache(cacheKey: string) {
      held.delete(cacheKey)
      return Promise.resolve()
    },
    run(prompt: Message[], options?: { cacheKey?: string; baseCacheKey?: string }) {
      addon.runs++
      const prompted = tokensOf(prompt)
      const key = options?.cacheKey
      const known = [
        key === undefined ? [] : (held.get(key) ?? readLedger(key)),
        config['cacheShareAcrossKeys'] === true ? readLedger(options?.baseCacheKey) : []
      ]
      const reused = Math.max(...known.map((ledger) => commonPrefix(ledger, prompted)))
      if (key !== undefined) {
        held.set(key, [...prompted, ...tokensOf([{ role: 'assistant', content: REPLY }])])
      }
      let stop = () => {}
      const stopped = new Promise<void>((resolve) => {
        stop = resolve
      })
      const blocks = addon.blockRuns
      return Promise.resolve({
        async *iterate() {
          yield REPLY
          if (blocks) await stopped
        },
        cancel() {
          stop()
          return Promise.resolve()
        },
        await: () => Promise.resolve(),
        stats: { promptTokens: prompted.length - reused, generatedTokens: 1 }
      })
    }
  }
  registerModel(modelId, {
    model: model as unknown as AnyModel,
    path: `/tmp/${modelId}.gguf`,
    config,
    modelType: ModelType.llamacppCompletion
  })
  // The owner holds the models, so a session that closes does not unload them.
  addModelLease(modelId, OWNER_SESSION_ID)
  return addon
}

function setup(t: Teardown) {
  const suiteHome = env['HOME']
  const home = useTempHome(t)
  env['HOME'] = home
  if (!getKVCacheDir().startsWith(home)) throw new Error('the test home is not in use')
  clearPlugins()
  clearRegistry()
  clearSessions()
  __kvCacheSessionTestHooks.resetForTest()
  registerPlugin(llmPlugin)
  const addon = registerProbeModel(MODEL)
  t.teardown(async () => {
    unregisterModel(MODEL)
    clearRegistry()
    clearSessions()
    await close()
    clearPlugins()
    env['HOME'] = suiteHome
  })
  return addon
}

async function open(sessionId: string, grant: string[] | undefined = GRANT): Promise<void> {
  await send({ type: 'openSession', sessionId, grant } as Request)
}

function completionRequest(history: Message[], options: CompletionOptions) {
  return { type: 'completionStream', modelId: MODEL, stream: true, history, ...options }
}

type StatsFrame = { events?: { type: string; stats?: { promptTokens?: number } }[] }

function promptTokensIn(frame: StatsFrame): number | undefined {
  return frame.events?.find((event) => event.type === 'completionStats')?.stats?.promptTokens
}

/** Runs a completion and returns the prompt tokens it had to evaluate. */
async function complete(history: Message[], options: CompletionOptions = {}): Promise<number> {
  let promptTokens: number | undefined
  for await (const frame of stream(completionRequest(history, options) as unknown as Request)) {
    promptTokens = promptTokensIn(frame as StatsFrame) ?? promptTokens
  }
  if (promptTokens === undefined) throw new Error('the completion reported no promptTokens')
  return promptTokens
}

/** The same completion through `pluginInvokeStream`, whose params the caller writes. */
async function completeByInvoke(
  sessionId: string,
  history: Message[],
  params: CompletionOptions
): Promise<number> {
  let promptTokens: number | undefined
  const request = {
    type: 'pluginInvokeStream',
    modelId: MODEL,
    handler: 'completionStream',
    sessionId,
    params: completionRequest(history, params)
  }
  for await (const frame of stream(request as unknown as Request)) {
    const { result } = frame as { result?: StatsFrame | null }
    if (result) promptTokens = promptTokensIn(result) ?? promptTokens
  }
  if (promptTokens === undefined) throw new Error('the invoke reported no promptTokens')
  return promptTokens
}

/** Every file under `dir`, by relative path, with its content. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (current: string) => {
    if (!fs.existsSync(current)) return
    for (const name of fs.readdirSync(current) as string[]) {
      const file = path.join(current, name)
      if (fs.statSync(file).isDirectory()) walk(file)
      else files[path.relative(dir, file)] = fs.readFileSync(file, 'utf8') as string
    }
  }
  walk(dir)
  return files
}

function privateFolders(): string[] {
  const parent = path.join(getRunDir(), 'session-kv-cache')
  return fs.existsSync(parent) ? (fs.readdirSync(parent) as string[]) : []
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  return undefined
}

const COLD = tokensOf(SECRET).length

test('the stand-in addon reports reuse, so a leak would show', async (t) => {
  setup(t)
  t.is(await complete(SECRET, { kvCache: 'chat' }), COLD, 'the first turn is cold')
  t.is(await complete(SECRET, { kvCache: 'chat' }), 0, 'the same prompt again is fully reused')
})

test("a session with a grant can neither measure nor overwrite the owner's cache", async (t) => {
  setup(t)
  await complete(SECRET, { kvCache: 'chat' })
  await complete(SECRET, { kvCache: true })
  const before = snapshot(getKVCacheDir())
  await open('probe')

  const reply = { role: 'assistant', content: REPLY }
  const next = { role: 'user', content: 'Go on' }
  const continued = [...SECRET, reply, next]
  const probes: [string, () => Promise<number>, number][] = [
    ['the same key', () => complete(SECRET, { sessionId: 'probe', kvCache: 'chat' }), COLD],
    [
      'the same automatic history',
      () => complete(continued, { sessionId: 'probe', kvCache: true }),
      tokensOf(continued).length
    ],
    ['no key', () => complete(SECRET, { sessionId: 'probe' }), COLD]
  ]
  for (const key of [
    './chat',
    '/chat',
    'chat/',
    'CHAT',
    '../chat',
    '../../kv-cache/chat',
    '%2e%2e/%2e%2e/kv-cache/chat',
    '..\\..\\kv-cache\\chat',
    '../../../../kv-cache/chat',
    '....//....//kv-cache/chat',
    path.join(getKVCacheDir(), 'chat')
  ]) {
    probes.push([
      `the key ${JSON.stringify(key)}`,
      () => complete(SECRET, { sessionId: 'probe', kvCache: key }),
      COLD
    ])
  }

  for (const [label, probe, cold] of probes) {
    // Each probe is the session's first use of its key, so any reuse is a leak.
    await send({ type: 'closeSession', sessionId: 'probe' } as Request)
    await open('probe')
    t.is(await probe(), cold, `${label}: evaluated in full`)
  }
  t.alike(snapshot(getKVCacheDir()), before, "the owner's files are unchanged")
  t.is(await complete(SECRET, { kvCache: 'chat' }), 0, 'the owner still reuses its cache')
})

test('sessions with a grant are private from each other, and keep their own cache', async (t) => {
  setup(t)
  await open('a')
  await open('b')
  t.is(await complete(SECRET, { sessionId: 'a', kvCache: 'chat' }), COLD)
  t.is(await complete(SECRET, { sessionId: 'b', kvCache: 'chat' }), COLD, 'b starts cold')
  t.is(await complete(SECRET, { sessionId: 'a', kvCache: 'chat' }), 0, 'a reuses its own')
  t.is(await complete(SECRET, { kvCache: 'chat' }), COLD, 'the owner does not see it either')
})

test('a plugin invoke cannot pick another session through its params', async (t) => {
  setup(t)
  await open('victim')
  await open('probe')
  await complete(SECRET, { kvCache: 'chat' })
  await complete(SECRET, { sessionId: 'victim', kvCache: 'chat' })
  const before = snapshot(getAppDir())

  t.is(await completeByInvoke('probe', SECRET, { kvCache: 'owner-named' }), COLD)
  for (const [index, sessionId] of ['victim', OWNER_SESSION_ID, 'not-open'].entries()) {
    await send({ type: 'closeSession', sessionId: 'probe' } as Request)
    await open('probe')
    const forged = { sessionId, kvCache: 'chat', requestId: `forged-${index}` }
    t.is(await completeByInvoke('probe', SECRET, forged), COLD, `forged as ${sessionId}`)
  }
  await send({ type: 'closeSession', sessionId: 'probe' } as Request)
  t.alike(snapshot(getAppDir()), before, 'no file of another caller changed')
})

test('a session cannot seed from a cache it did not make, on its own sharing model', async (t) => {
  setup(t)
  const sharing = 'private-cache-model-sharing'
  registerProbeModel(sharing, { cacheShareAcrossKeys: true })
  // `cacheShareAcrossKeys` is left out of the cache folder name, so both models use one folder.
  await recordKvCacheDirId(sharing, MODEL)
  await open('probe')
  await complete(SECRET, { kvCache: 'base' })

  t.is(
    await complete(SECRET, { modelId: sharing, kvCache: 'mine', seedFrom: 'base' }),
    0,
    'the owner seeds from it'
  )
  const error = await failure(
    complete(SECRET, { sessionId: 'probe', modelId: sharing, kvCache: 'mine', seedFrom: 'base' })
  )
  t.ok(error instanceof KvCacheSeedSourceNotFoundError, "the owner's key is not found")

  await complete(SECRET, { sessionId: 'probe', modelId: sharing, kvCache: 'own-base' })
  t.is(
    await complete(SECRET, {
      sessionId: 'probe',
      modelId: sharing,
      kvCache: 'own-chat',
      seedFrom: 'own-base'
    }),
    0,
    'the session seeds from its own'
  )
  unregisterModel(sharing)
})

test('session ids that look like paths or differ in case get folders of their own', async (t) => {
  setup(t)
  const ids = ['a/../b', '../../../kv-cache', '.', 'case', 'CASE', '/', 'x\\..\\y']
  for (const sessionId of ids) {
    await open(sessionId)
    t.is(await complete(SECRET, { sessionId, kvCache: 'chat' }), COLD, JSON.stringify(sessionId))
  }
  t.is(privateFolders().length, ids.length)
  t.alike(snapshot(getKVCacheDir()), {}, "nothing in the app's folder")
})

test("closing a session deletes its caches and leaves the owner's", async (t) => {
  setup(t)
  await open('s')
  await open('empty-grant', [])
  await complete(SECRET, { kvCache: 'chat' })
  const before = snapshot(getKVCacheDir())
  await complete(SECRET, { sessionId: 's', kvCache: 'chat' })
  await complete(SECRET, { sessionId: 's', kvCache: true })
  t.is(privateFolders().length, 1)

  await send({ type: 'closeSession', sessionId: 's' } as Request)
  t.is(privateFolders().length, 0)
  t.alike(snapshot(getKVCacheDir()), before)

  await open('s')
  t.is(
    await complete(SECRET, { sessionId: 's', kvCache: 'chat' }),
    COLD,
    'a session reopened under the id starts cold'
  )
})

test('a turn the close cancels writes nothing outside the session', async (t) => {
  const addon = setup(t)
  await complete(SECRET, { kvCache: 'chat' })
  const before = snapshot(getKVCacheDir())
  for (const kvCache of ['chat', true]) {
    await open('s')
    await complete(SECRET, { sessionId: 's', kvCache })
    const runsBefore = addon.runs
    addon.blockRuns = true
    // One turn runs and one waits for the model when the close arrives.
    const turns = [SECRET, SECRET].map((history) =>
      failure(complete(history, { sessionId: 's', kvCache }))
    )
    await waitUntil(() => addon.runs > runsBefore)
    await send({ type: 'closeSession', sessionId: 's' } as Request)
    await Promise.all(turns)
    addon.blockRuns = false
    t.is(privateFolders().length, 0, `kvCache ${kvCache}: the session's folder is gone`)
    t.alike(snapshot(getKVCacheDir()), before, `kvCache ${kvCache}: the owner's is unchanged`)
  }
})

test('a closed session cannot reach any cache', async (t) => {
  setup(t)
  await open('s')
  await send({ type: 'closeSession', sessionId: 's' } as Request)
  const error = await failure(complete(SECRET, { sessionId: 's', kvCache: 'chat' }))
  t.ok(error instanceof SessionNotOpenError)
})

test('a session without a grant shares the caches of the owner', async (t) => {
  setup(t)
  await send({ type: 'openSession', sessionId: 'trusted' } as Request)
  await complete(SECRET, { sessionId: 'trusted', kvCache: 'chat' })
  await send({ type: 'closeSession', sessionId: 'trusted' } as Request)
  t.is(await complete(SECRET, { kvCache: 'chat' }), 0, 'its cache outlives it')
})

test('deleteCache: by key deletes the caches of the owner only', async (t) => {
  setup(t)
  await open('s')
  await complete(SECRET, { kvCache: 'chat' })
  await complete(SECRET, { sessionId: 's', kvCache: 'chat' })
  await send({ type: 'deleteCache', kvCacheKey: 'chat' } as Request)
  t.alike(snapshot(getKVCacheDir()), {})
  t.is(await complete(SECRET, { sessionId: 's', kvCache: 'chat' }), 0, 'the session keeps its own')
})

test('deleteCache: auto and all cover the folders of sessions', async (t) => {
  setup(t)
  await open('s')
  const own = () => path.join(getRunDir(), 'session-kv-cache')
  await complete(SECRET, { sessionId: 's', kvCache: 'named' })
  const named = snapshot(own())
  await complete(SECRET, { sessionId: 's', kvCache: true })
  t.ok(Object.keys(snapshot(own())).length > Object.keys(named).length)

  await send({ type: 'deleteCache', auto: true } as Request)
  t.alike(snapshot(own()), named, 'auto leaves the named cache of the session')

  await send({ type: 'deleteCache', all: true } as Request)
  t.alike(snapshot(own()), {}, 'all removes it')
})

test("a session that fills its automatic caches evicts none of the owner's", async (t) => {
  setup(t)
  await open('s')
  await complete(SECRET, { kvCache: true })
  await __kvCacheSessionTestHooks.waitForAutoCacheSweepForTest()
  const owner = snapshot(getKVCacheDir())
  const ownerBytes = Object.values(owner).reduce((total, content) => total + content.length, 0)

  for (let index = 0; index < 5; index++) {
    const history = [...SECRET, { role: 'user', content: `Filler ${index}` }]
    await complete(history, { sessionId: 's', kvCache: true })
  }
  await __kvCacheSessionTestHooks.waitForAutoCacheSweepForTest()
  await __kvCacheSessionTestHooks.sweepAutoCachesForTest({
    maxBytes: ownerBytes,
    maxIdleMs: 0,
    nowMs: Date.now()
  })
  t.alike(snapshot(getKVCacheDir()), owner, "the owner's cache is kept")
  const session = Object.values(snapshot(path.join(getRunDir(), 'session-kv-cache')))
  t.ok(
    session.reduce((total, content) => total + content.length, 0) <= ownerBytes,
    'the session is held to the limit'
  )
})

test('session caches a crashed process left are deleted, and owner caches are kept', async (t) => {
  setup(t)
  await open('s')
  await complete(SECRET, { kvCache: 'chat' })
  await complete(SECRET, { sessionId: 's', kvCache: 'chat' })
  const owner = snapshot(getKVCacheDir())
  t.is(privateFolders().length, 1)

  // A crash frees the run folder without any cleanup.
  releaseRunSlot()
  t.is(privateFolders().length, 0)
  t.alike(snapshot(getKVCacheDir()), owner)
})

test('engine shutdown deletes the caches of sessions still open', async (t) => {
  setup(t)
  await open('s')
  await complete(SECRET, { kvCache: 'chat' })
  await complete(SECRET, { sessionId: 's', kvCache: 'chat' })
  const parent = path.join(getRunDir(), 'session-kv-cache')
  const owner = snapshot(getKVCacheDir())
  await close()
  t.alike(fs.readdirSync(parent), [])
  t.alike(snapshot(getKVCacheDir()), owner)
})
