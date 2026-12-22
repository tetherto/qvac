'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('#fs')
const os = require('#os')
const path = require('#path')
const RegistryConfig = require('../../lib/config')
const { getEnv } = require('../../utils/env')
const { ENV_KEYS } = require('@qvac/registry-schema')

function logger() {
  return {
    info() {},
    debug() {},
    warn() {},
    error() {}
  }
}

// Runs the real constructor and close(); only the swarm half of _open is
// skipped, so the Corestore still opens its storage on disk.
function makeClient(opts = {}) {
  const QVACRegistryClient = require('../../lib/client')
  class OfflineClient extends QVACRegistryClient {
    async _open() {
      await this.corestore.ready()
    }
  }
  return new OfflineClient({ logger: { enabled: false }, ...opts })
}

test('close removes temp storage the client created', async (t) => {
  if (getEnv(ENV_KEYS.REGISTRY_STORAGE)) {
    t.comment('REGISTRY_STORAGE is set; skipping the temp-storage case')
    return
  }

  const client = makeClient()
  await client.ready()
  t.ok(fs.existsSync(client.storage), 'temp storage opened')

  await client.close()

  t.absent(fs.existsSync(client.storage), 'temp storage removed')
})

test('close keeps storage the caller provided', async (t) => {
  const storage = path.join(await tmp(t), 'storage')

  const client = makeClient({ storage })
  await client.ready()
  await client.close()

  t.ok(fs.existsSync(storage), 'provided storage kept')
})

// lunte-disable-next-line require-await
test('config records a temp storage path only when it creates one', async (t) => {
  const provided = new RegistryConfig({ logger: logger() })
  provided.getRegistryStorage('/srv/registry')
  t.is(provided.tempStoragePath, undefined, 'no temp path for provided storage')

  if (getEnv(ENV_KEYS.REGISTRY_STORAGE)) {
    t.comment('REGISTRY_STORAGE is set; skipping the temp-path case')
    return
  }

  const created = new RegistryConfig({ logger: logger() })
  const storage = created.getRegistryStorage()
  t.is(created.tempStoragePath, storage, 'temp path recorded')
  t.is(path.dirname(storage), os.tmpdir(), 'temp path is under os.tmpdir()')
})

// Opens the real Corestore and an offline swarm, then fails like a bad registry key.
function makeFailingClient(opts = {}) {
  const QVACRegistryClient = require('../../lib/client')
  const { createSwarm } = require('../../lib/swarm')
  class FailingClient extends QVACRegistryClient {
    _createSwarm() {
      this.createdSwarm = createSwarm(this._swarmOpts, { bootstrap: [] })
      return this.createdSwarm
    }

    // lunte-disable-next-line require-await
    async _connectMetadataCore() {
      throw new Error('Invalid Hypercore key')
    }
  }
  return new FailingClient({ logger: { enabled: false }, ...opts })
}

test('a failed open releases the swarm, the corestore and temp storage', async (t) => {
  if (getEnv(ENV_KEYS.REGISTRY_STORAGE)) {
    t.comment('REGISTRY_STORAGE is set; skipping the temp-storage case')
    return
  }

  const client = makeFailingClient()
  await t.exception(client.ready(), /Invalid Hypercore key/)
  await client.close()

  t.is(client.hyperswarm, null, 'swarm released')
  t.ok(client.createdSwarm.destroyed, 'swarm destroyed')
  t.is(client.corestore, null, 'corestore closed')
  t.absent(fs.existsSync(client.storage), 'temp storage removed')
})

test('a failed open keeps provided storage and frees it for the next client', async (t) => {
  const storage = path.join(await tmp(t), 'storage')

  const failed = makeFailingClient({ storage })
  await t.exception(failed.ready(), /Invalid Hypercore key/)
  t.ok(fs.existsSync(storage), 'provided storage kept')

  const next = makeClient({ storage })
  await next.ready()
  t.pass('the next client opens the same storage')
  await next.close()
})

test('close still releases the corestore and temp storage when a step fails', async (t) => {
  if (getEnv(ENV_KEYS.REGISTRY_STORAGE)) {
    t.comment('REGISTRY_STORAGE is set; skipping the temp-storage case')
    return
  }

  const client = makeClient()
  await client.ready()
  client.hyperswarm = {
    off() {},
    // lunte-disable-next-line require-await
    async destroy() {
      throw new Error('destroy failed')
    }
  }

  const error = await client.close().then(
    () => null,
    (err) => err
  )
  const { ERR_CODES } = require('../../utils/error')
  t.is(error?.code, ERR_CODES.FAILED_TO_CLOSE, 'the failure is reported as FAILED_TO_CLOSE')
  t.is(error?.cause?.message, 'destroy failed', 'with the original error as its cause')
  t.ok(client.hyperswarm, 'the swarm that failed to close stays referenced')
  t.is(client.corestore, null, 'corestore closed')
  t.absent(fs.existsSync(client.storage), 'temp storage removed')
})

test('a failed open reports its own error to a later call', async (t) => {
  const client = makeFailingClient({ storage: path.join(await tmp(t), 'storage') })
  await t.exception(client.findModels(), /Invalid Hypercore key/, 'not a closed-client error')
})

test('a closed client rejects downloads with a registry error', async (t) => {
  const client = makeClient({ storage: path.join(await tmp(t), 'storage') })
  await client.ready()
  await client.close()
  const { ERR_CODES } = require('../../utils/error')
  const binding = { coreKey: Buffer.alloc(32), blockOffset: 0, blockLength: 1, byteLength: 1 }
  const error = await client.downloadBlob(binding).then(
    () => null,
    (err) => err
  )
  t.is(error?.code, ERR_CODES.FAILED_TO_CONNECT)
})

test('a signal that is not an AbortSignal is rejected', async (t) => {
  const client = makeClient({ storage: path.join(await tmp(t), 'storage') })
  t.teardown(() => client.close())
  const binding = { coreKey: Buffer.alloc(32), blockOffset: 0, blockLength: 1, byteLength: 1 }
  const signal = { aborted: false }
  await t.exception(client.downloadBlob(binding, { signal }), /Invalid signal/)
  await t.exception(client.downloadModel('models/a.gguf', 's3', { signal }), /Invalid signal/)
})
