import test from 'brittle'
import env from 'bare-env'
import os from 'bare-os'
import path from 'bare-path'
import { z } from 'zod'
import { send, close } from '@/dispatch'
import { openSession } from '@/api/session'
import { cancel } from '@/api/cancel'
import { registerPlugin, clearPlugins } from '@/plugins'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { clearSessions } from '@/runtime/session-registry'
import type { Request } from '@/schemas'
import type { PluginHandlerContext, QvacPlugin } from '@/schemas/plugin'
import {
  DeadlineExceededError,
  InferenceCancelledError,
  OwnerOnlyError,
  SessionNotOpenError
} from '@/errors'

env['HOME'] = path.join(os.tmpdir(), `qvac-inference-test-${os.pid()}`)

const PLUGIN_TYPE = 'in-process-session-test'
const MODEL_ID = 'in-process-session-model'

function setup() {
  const seen = { started: 0 }
  const plugin = {
    modelType: PLUGIN_TYPE,
    displayName: 'In-process session',
    addonPackage: '@qvac/in-process-session-test',
    loadConfigSchema: z.looseObject({}),
    skipPrimaryModelPathValidation: true,
    createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
    handlers: {
      wait: {
        requestSchema: z.object({}),
        responseSchema: z.object({}),
        streaming: false,
        handler: async (_request: unknown, _input: unknown, context?: PluginHandlerContext) => {
          seen.started++
          const signal = context!.signal!
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve()
            else signal.addEventListener('abort', () => resolve(), { once: true })
          })
          return {}
        }
      }
    }
  } as unknown as QvacPlugin
  clearPlugins()
  clearSessions()
  registerPlugin(plugin)
  registerModel(MODEL_ID, {
    model: { load: async () => {}, unload: async () => {} } as unknown as AnyModel,
    path: '/tmp/model.bin',
    config: {},
    modelType: PLUGIN_TYPE as never
  })
  return seen
}

async function teardown() {
  unregisterModel(MODEL_ID)
  clearSessions()
  await close()
  clearPlugins()
}

function waitInvoke(requestId: string): Request {
  return {
    type: 'pluginInvoke',
    modelId: MODEL_ID,
    handler: 'wait',
    params: {},
    requestId
  } as unknown as Request
}

async function untilStarted(seen: { started: number }, count: number) {
  while (seen.started < count) await new Promise<void>((resolve) => setTimeout(resolve, 5))
}

test('rpcOptions.sessionId runs an in-process call as that session', async (t) => {
  setup()
  try {
    const session = await openSession({ name: 'run' })
    await t.exception(
      send({ type: 'suspend' } as Request, { sessionId: session.sessionId }),
      OwnerOnlyError as unknown as new () => Error,
      'an owner-only operation is refused from the session'
    )
    await t.exception(
      send({ type: 'heartbeat' } as Request, { sessionId: 'never-opened' }),
      SessionNotOpenError as unknown as new () => Error,
      'a session that is not open is refused'
    )
    await session.close()
  } finally {
    await teardown()
  }
})

test('rpcOptions.deadline bounds an in-process call', async (t) => {
  setup()
  try {
    await t.exception(
      send(waitInvoke('bounded'), { deadline: { runMs: 50 } }),
      DeadlineExceededError as unknown as new () => Error
    )
  } finally {
    await teardown()
  }
})

test("cancel with rpcOptions.sessionId reaches only that session's requests", async (t) => {
  const seen = setup()
  try {
    const a = await openSession({ name: 'a' })
    const b = await openSession({ name: 'b' })
    const running = send(waitInvoke('shared-id'), { sessionId: a.sessionId })
    let settled = false
    running.then(
      () => (settled = true),
      () => (settled = true)
    )
    await untilStarted(seen, 1)

    await cancel({ requestId: 'shared-id' }, { sessionId: b.sessionId })
    await cancel({ requestId: 'shared-id' })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    t.is(settled, false, "neither another session's nor the owner's cancel reached it")

    const report = await a.close()
    await t.exception(running, InferenceCancelledError as unknown as new () => Error)
    t.is(report.cancelled, 1, 'closing the session cancelled its running request')
    await b.close()
  } finally {
    await teardown()
  }
})
