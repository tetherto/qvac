import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { hfTokenBeforeLoad, resolveServeHfToken } from '@/serve/core/hf-token'
import { ServeOptionsError } from '@/serve/core/startup'
import {
  createLoadManager,
  ModelLoadTimeoutError,
  type LoadModelFn
} from '@/serve/core/load-manager'
import { createModelRegistry } from '@/serve/core/model-registry'
import { createLogger } from '@/logger'

function tokenFile(contents: string, mode: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'qvac-serve-hf-'))
  const path = join(dir, 'hf-token')
  writeFileSync(path, contents, { mode })
  return path
}

describe('resolveServeHfToken', () => {
  it('reads the token from the file, ahead of HF_TOKEN', () => {
    const path = tokenFile('  hf_from_file\n', 0o600)
    assert.deepEqual(resolveServeHfToken({ hfTokenFile: path }, { HF_TOKEN: 'hf_from_env' }), {
      token: 'hf_from_file',
      warning: undefined
    })
  })

  it('falls back to HF_TOKEN, and to no token when it is unset or blank', () => {
    assert.equal(resolveServeHfToken({}, { HF_TOKEN: ' hf_from_env ' }).token, 'hf_from_env')
    assert.equal(resolveServeHfToken({}, { HF_TOKEN: '  ' }).token, undefined)
    assert.equal(resolveServeHfToken({}, {}).token, undefined)
  })

  it('refuses a missing or empty token file, naming its option', () => {
    assert.throws(
      () => resolveServeHfToken({ hfTokenFile: join(tmpdir(), 'qvac-absent-hf-token') }, {}),
      (error: unknown) => {
        assert.ok(error instanceof ServeOptionsError)
        assert.match(error.message, /cannot read the Hugging Face token file/)
        return true
      }
    )
    assert.throws(
      () => resolveServeHfToken({ hfTokenFile: tokenFile(' \n', 0o600) }, {}),
      /is empty/
    )
  })

  it('warns when the token file is readable beyond its owner', function (t) {
    if (process.platform === 'win32') {
      t.skip('POSIX mode bits')
      return
    }
    const resolved = resolveServeHfToken({ hfTokenFile: tokenFile('hf_loose', 0o644) }, {})
    assert.equal(resolved.token, 'hf_loose')
    assert.match(resolved.warning ?? '', /Hugging Face token file .* readable beyond its owner/)
    assert.ok(!resolved.warning?.includes('hf_loose'), 'the warning does not hold the token')
  })
})

describe('hfTokenBeforeLoad', () => {
  const logger = createLogger('silent')

  function registry() {
    const reg = createModelRegistry()
    reg.register('m', {
      modelSrc: 'https://huggingface.co/o/r/resolve/main/m.gguf',
      sdkType: 'llamacpp',
      endpointCategory: 'chat',
      config: {}
    })
    return reg
  }

  it('sets the token before every load, so a restarted worker has it again', async () => {
    const events: string[] = []
    const load: LoadModelFn = () => {
      events.push('load')
      return Promise.resolve('model-id')
    }
    const beforeLoad = hfTokenBeforeLoad('hf_x', (token) => {
      events.push(`token:${token}`)
      return Promise.resolve()
    })
    const reg = registry()
    const mgr = createLoadManager(
      reg,
      logger,
      { concurrency: 1, timeoutMs: null, ...(beforeLoad && { beforeLoad }) },
      () => load
    )

    await mgr.load('m')
    reg.markUnloaded('m')
    await mgr.load('m')
    assert.deepEqual(events, ['token:hf_x', 'load', 'token:hf_x', 'load'])
  })

  it('starts no load when the only client disconnects while the token is being set', async () => {
    let loads = 0
    const load: LoadModelFn = () => {
      loads++
      return Promise.resolve('model-id')
    }
    const client = new AbortController()
    const beforeLoad = hfTokenBeforeLoad('hf_x', () => {
      client.abort()
      return Promise.resolve()
    })
    const mgr = createLoadManager(
      registry(),
      logger,
      { concurrency: 1, timeoutMs: null, ...(beforeLoad && { beforeLoad }) },
      () => load
    )

    await assert.rejects(() => mgr.load('m', client.signal), /cancelled before start/)
    assert.equal(loads, 0)
  })

  it('keeps the load cancellable: a timeout cancels the SDK load by its requestId', async () => {
    const load: LoadModelFn = () => {
      const pending = new Promise<string>(() => {}) as Promise<string> & { requestId?: string }
      pending.requestId = 'req-token'
      return pending
    }
    const beforeLoad = hfTokenBeforeLoad('hf_x', () => Promise.resolve())
    let cancelledWith: string | null = null
    const mgr = createLoadManager(
      registry(),
      logger,
      { concurrency: 1, timeoutMs: 20, ...(beforeLoad && { beforeLoad }) },
      () => load,
      {
        cancel: (requestId) => {
          cancelledWith = requestId
          return Promise.resolve()
        }
      }
    )

    await assert.rejects(() => mgr.load('m'))
    assert.equal(cancelledWith, 'req-token')
  })

  it('times out a token request that never answers, starts no load and frees the slot', async () => {
    let loads = 0
    const load: LoadModelFn = () => {
      loads++
      return Promise.resolve('model-id')
    }
    let calls = 0
    const beforeLoad = hfTokenBeforeLoad('hf_x', () => {
      calls++
      return calls === 1 ? new Promise<void>(() => {}) : Promise.resolve()
    })
    const reg = registry()
    const mgr = createLoadManager(
      reg,
      logger,
      { concurrency: 1, timeoutMs: 20, ...(beforeLoad && { beforeLoad }) },
      () => load
    )

    await assert.rejects(
      () => mgr.load('m'),
      (error: unknown) => error instanceof ModelLoadTimeoutError
    )
    assert.equal(loads, 0)
    await mgr.load('m')
    assert.equal(loads, 1, 'the next load gets the slot')
  })

  it('sends no token request when none is configured', () => {
    assert.equal(
      hfTokenBeforeLoad(undefined, () => Promise.resolve()),
      undefined
    )
  })

  it('fails the load when the runtime refuses the token request', async () => {
    let loads = 0
    const load: LoadModelFn = () => {
      loads++
      return Promise.resolve('model-id')
    }
    const refusal = new Error('refused')
    const beforeLoad = hfTokenBeforeLoad('hf_x', () => Promise.reject(refusal))
    const mgr = createLoadManager(
      registry(),
      logger,
      { concurrency: 1, timeoutMs: null, ...(beforeLoad && { beforeLoad }) },
      () => load
    )
    await assert.rejects(() => mgr.load('m'), /refused/)
    assert.equal(loads, 0)
  })
})
