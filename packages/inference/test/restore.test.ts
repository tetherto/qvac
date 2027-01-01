import test from 'brittle'
import env from 'bare-env'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { z } from 'zod'
import { close, send, stream } from '@/dispatch'
import { clearPlugins, registerPlugin } from '@/plugins'
import { getAllModelIds, getModelIdsLeasedBy } from '@/runtime/model-registry'
import { getRequestRegistry } from '@/runtime/request-context'
import { recordRunCrashed } from '@/runtime/run-record'
import type { Request, RestoreRequest, RestoreResponse } from '@/schemas'
import { definePlugin } from '@/schemas/plugin'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-restore-'))
env['HOME'] = home
if (env['SNAP_USER_COMMON'] !== undefined) env['SNAP_USER_COMMON'] = home

type Test = { teardown(fn: () => Promise<void>): void }
type RestoredModel = RestoreRequest['models'][number]

async function startEngine(t?: Test): Promise<void> {
  await close()
  clearPlugins()
  registerPlugin(
    definePlugin({
      modelType: 'restorable',
      displayName: 'Restorable',
      addonPackage: '@qvac/fake',
      loadConfigSchema: z.object({}),
      createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
      handlers: {}
    })
  )
  t?.teardown(async () => {
    await close()
    clearPlugins()
  })
}

async function load(name: string, sessionId?: string): Promise<RestoredModel> {
  const modelSrc = path.join(home, name)
  fs.writeFileSync(modelSrc, name)
  const request = {
    type: 'loadModel',
    modelSrc,
    modelType: 'restorable',
    modelConfig: {},
    ...(sessionId !== undefined && { sessionId })
  }
  const response = await send(request as unknown as Request)
  if (response.type !== 'loadModel' || !response.modelId) throw new Error(JSON.stringify(response))
  return { modelId: response.modelId, loads: [request] }
}

/** Ends the engine as an uncaught exception does while requests run on `models`. */
async function crash(...models: RestoredModel[]): Promise<void> {
  const requests = await Promise.all(
    models.map(({ modelId }) =>
      getRequestRegistry().begin({ requestId: modelId, kind: 'completion', modelId })
    )
  )
  recordRunCrashed()
  // A real crash takes the requests with it; here they must not reach the next engine.
  for (const request of requests) await request[Symbol.asyncDispose]()
  await startEngine()
}

function restore(request: Partial<RestoreRequest>): AsyncGenerator<RestoreResponse> {
  return stream({
    type: 'restore',
    servers: [],
    sessions: [],
    models: [],
    suspended: false,
    ...request
  }) as AsyncGenerator<RestoreResponse>
}

async function results(source: AsyncGenerator<RestoreResponse>): Promise<RestoreResponse[]> {
  const responses: RestoreResponse[] = []
  for await (const response of source) responses.push(response)
  return responses
}

test('restore: sessions open first, and a model in use at the crash loads last', async (t) => {
  await startEngine(t)
  const session = { type: 'openSession', sessionId: 'kept' }
  await send(session as Request)
  const suspect = await load('suspect')
  const shared = await load('shared')
  const held = await load('shared', 'kept')
  await crash(suspect)

  const responses = restore({
    sessions: [session],
    models: [suspect, { modelId: shared.modelId, loads: [...shared.loads, ...held.loads] }]
  })
  t.alike((await responses.next()).value, { type: 'restore' })
  t.alike(getAllModelIds(), [], 'no model has loaded yet')
  t.alike(await results(responses), [
    { type: 'restore', modelId: shared.modelId },
    { type: 'restore', modelId: suspect.modelId }
  ])
  t.alike(getModelIdsLeasedBy('kept'), [shared.modelId], 'the session holds its model again')
})

test('restore: a model in use at two crashes in a row is set aside', async (t) => {
  await startEngine(t)
  const bad = await load('bad')
  const good = await load('good')
  await crash(bad)
  await results(restore({ models: [bad, good] }))
  await crash(bad)

  const responses = await results(restore({ models: [bad, good] }))
  t.absent(responses.find(({ modelId }) => modelId === good.modelId)?.error)
  t.ok(responses.find(({ modelId }) => modelId === bad.modelId)?.error)
  t.alike(getAllModelIds(), [good.modelId])

  const unload = await send({ type: 'unloadModel', modelId: bad.modelId, clearStorage: false })
  t.is(unload.type === 'unloadModel' && unload.success, true, 'the app can still unload it')
})

test('restore: a request that completes ends the row of crashes', async (t) => {
  await startEngine(t)
  const model = await load('recovers')
  await crash(model)
  await results(restore({ models: [model] }))
  {
    await using _request = await getRequestRegistry().begin({
      requestId: 'completes',
      kind: 'completion',
      modelId: model.modelId
    })
  }
  await crash(model)
  t.alike(await results(restore({ models: [model] })), [
    { type: 'restore' },
    { type: 'restore', modelId: model.modelId }
  ])
})

test('restore: a model unloaded while it waits is not loaded', async (t) => {
  await startEngine(t)
  const kept = await load('stays')
  const dropped = await load('dropped')
  await crash()

  const responses = restore({ models: [kept, dropped] })
  await responses.next()
  const unload = await send({ type: 'unloadModel', modelId: dropped.modelId, clearStorage: false })
  t.alike(unload, {
    type: 'unloadModel',
    success: true,
    released: true,
    unloaded: true,
    hasActiveModels: true,
    hasOpenSessions: false
  })
  t.alike(await results(responses), [{ type: 'restore', modelId: kept.modelId }])
  t.alike(getAllModelIds(), [kept.modelId])
})

test('restore: closing the engine ends it', async (t) => {
  await startEngine(t)
  const model = await load('closed')
  await crash()
  const responses = restore({ models: [model], suspended: true })
  await responses.next()
  await close()
  t.alike(await results(responses), [])
  t.alike(getAllModelIds(), [])
})
