import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createQvac } from '@qvac/ai-sdk-provider'

import { startManagedServeHost, type RunningManagedServeHost } from '../src/host-runtime.ts'
import { managedServeOptions, type ManagedServeHostConfig } from '../src/managed-serve-config.ts'
import type { HostListening } from '../src/managed-serve-handshake.ts'
import { makeFakeServe } from './helpers/fake-serve.ts'

const skip = process.platform === 'win32'

// Keeps the provider's serve registry out of the real home directory.
async function withFakeHome(fn: () => Promise<void>): Promise<void> {
  const previous = process.env['HOME']
  const home = await mkdtemp(join(tmpdir(), 'qvac-opencode-home-'))
  process.env['HOME'] = home
  try {
    await fn()
  } finally {
    if (previous === undefined) delete process.env['HOME']
    else process.env['HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
}

// Stopping the serve makes its detached runner exit too.
async function stopServe(pid: number | undefined): Promise<void> {
  if (pid === undefined) return
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    return
  }
  await new Promise((resolve) => setTimeout(resolve, 200))
}

test('the host recovers from a serve crash without trusting a squatter', { skip }, async (t) => {
  await withFakeHome(async () => {
    const fake = await makeFakeServe()
    const config: ManagedServeHostConfig = {
      modelId: 'qwen3.5-0.8b',
      modelName: 'Qwen 3.5 0.8B',
      ctxSize: 4096,
      reasoningBudget: 0,
      tools: true,
      projectionModel: undefined,
      openAICompatTransforms: true,
      readyTimeoutMs: 15_000,
      upstreamTimeoutMs: 15_000,
      debug: false,
      logFile: undefined,
      serveBinPath: fake.binPath
    }
    const serves: { port: number; pid: number }[] = []
    let servePid: (() => number) | undefined
    let listening: HostListening | undefined
    // The npm-source run installs the published provider, which may predate
    // `ManagedQvacProvider.fetch`; the host refuses it, so there is nothing to test.
    let outdatedProvider = false
    let host: RunningManagedServeHost | undefined
    const seen: string[] = []
    const squatter = createServer((req, res) => {
      seen.push(req.url ?? '')
      if (req.headers.authorization !== undefined) seen.push('authorization')
      req.on('data', (chunk: Buffer) => seen.push(chunk.toString('utf8')))
      req.on('end', () => res.end('{}'))
    })
    try {
      host = await startManagedServeHost({
        config,
        logger: { log: () => {}, trace: () => {}, error: () => {} },
        emitHandshake: (payload) => {
          listening = payload
        },
        startManagedServe: async () => {
          const managed = await createQvac({
            ...managedServeOptions(config),
            closeOnParentExit: false
          })
          servePid = () => managed.pid
          outdatedProvider = typeof (managed as { fetch?: unknown }).fetch !== 'function'
          serves.push({ port: managed.port, pid: managed.pid })
          return managed
        }
      })
      // A failed startup is read from the first reply below.
      host.whenManaged.catch(() => {})
      async function chat(content: string): Promise<{ status: number; body: string }> {
        assert.ok(listening)
        const res = await fetch(`${listening.baseURL}/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${listening.proxyToken}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify({ messages: [{ role: 'user', content }] })
        })
        return { status: res.status, body: await res.text() }
      }

      assert.match((await chat('one')).body, /from-serve/)
      const [serve] = serves
      assert.ok(serve)
      process.kill(serve.pid, 'SIGKILL')
      const refused = Date.now() + 5_000
      while (Date.now() < refused) {
        const up = await fetch(`http://127.0.0.1:${serve.port}/`).then(
          () => true,
          () => false
        )
        if (!up) break
      }
      squatter.listen(serve.port, '127.0.0.1')
      await once(squatter, 'listening')

      const reply = await chat('secret')
      assert.equal(reply.status, 200)
      assert.match(reply.body, /from-serve/)
      assert.ok(seen.length > 0, 'the squatted port must have been dialed')
      assert.ok(
        seen.every((entry) => entry.startsWith('/qvac/identity?')),
        `squatter received ${seen.join(', ')}`
      )
    } catch (err) {
      if (!outdatedProvider) throw err
      t.skip('the installed @qvac/ai-sdk-provider predates ManagedQvacProvider.fetch')
    } finally {
      await host?.stop('test')
      await stopServe(servePid?.())
      await fake.cleanup()
      squatter.closeAllConnections()
      squatter.close()
    }
  })
})
