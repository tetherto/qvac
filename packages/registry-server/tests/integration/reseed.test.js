'use strict'

const test = require('brittle')
const path = require('path')
const fs = require('fs').promises
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const Hyperblobs = require('hyperblobs')

const RegistryService = require('../../lib/registry-service')
const RegistryConfig = require('../../lib/config')
const { AUTOBASE_NAMESPACE, QVAC_MAIN_REGISTRY } = require('../../shared/constants')
const { createTempStorage, waitFor } = require('../helpers/test-utils')
const { createBlindPeerTestnet } = require('../helpers/blind-peer-testnet')

const DISPATCH_ADD_INDEXER = `@${QVAC_MAIN_REGISTRY}/add-indexer`

const noopLogger = {
  info() {},
  debug() {},
  error() {},
  warn() {}
}

test('blob cores are reseeded to blind peers and downloadable via swarm', async (t) => {
  const {
    bootstrap,
    blindPeerKeys,
    peers: blindPeers
  } = await createBlindPeerTestnet(t, { peers: 1 })
  const ctx = await createService(t, { swarmBootstrap: bootstrap, blindPeerKeys })

  const dhtKey = ctx.swarm.dht.defaultKeyPair.publicKey
  for (const instance of blindPeers) {
    instance.peer.addTrustedPubKey(dhtKey)
  }

  try {
    await ctx.service.ready()
    await ensureIndexer(ctx.service)

    const tempDir = await createTempStorage(t)
    const artifactPath = path.join(tempDir, 'model.bin')
    const modelPayload = Buffer.from('blind-peer-test-payload')
    await fs.writeFile(artifactPath, modelPayload)

    ctx.service._downloadArtifact = async (sourceInfo, localPath) => {
      await fs.copyFile(artifactPath, localPath)
      return localPath
    }

    const model = await ctx.service.addModel({
      source: 's3://test-bucket/model.bin',
      engine: '@test/blind-peer',
      licenseId: 'MIT'
    })

    const coreKey = Buffer.isBuffer(model.blobBinding.coreKey)
      ? model.blobBinding.coreKey
      : Buffer.from(model.blobBinding.coreKey, 'hex')

    // Connect via registry's base discovery key (which IS announced)
    // Blob cores replicate through the registry -> blind peer connection
    const baseDiscoveryKey = ctx.service.base.discoveryKey
    const remote = await createRemoteClient(t, bootstrap, coreKey, baseDiscoveryKey)

    const remoteBlobs = new Hyperblobs(remote.core)
    await remoteBlobs.ready()

    const replicated = await waitFor(
      async () => {
        try {
          const buf = await remoteBlobs.get({
            blockOffset: model.blobBinding.blockOffset,
            blockLength: model.blobBinding.blockLength,
            byteOffset: model.blobBinding.byteOffset,
            byteLength: model.blobBinding.byteLength
          })
          return buf.equals(modelPayload)
        } catch {
          return false
        }
      },
      20000,
      500
    )

    t.ok(replicated, 'blob data downloaded via registry connection to blind peer')

    await remote.cleanup()
  } finally {
    await cleanupService(ctx)
  }
})

test('a blind peer that evicted the blob core does not block ingest or restart', async (t) => {
  t.timeout(90000)

  const {
    bootstrap,
    blindPeerKeys,
    peers: [blindPeerInstance]
  } = await createBlindPeerTestnet(t, { peers: 1, maxBytes: 64 * 1024 })
  const blindPeer = blindPeerInstance.peer
  const storage = await createTempStorage(t)
  const messages = []
  const logger = createCapturingLogger(messages)

  const opts = {
    storage,
    swarmBootstrap: bootstrap,
    blindPeerKeys,
    logger,
    reseedProgressTimeout: 3000
  }
  let ctx = await createService(t, opts)
  blindPeer.addTrustedPubKey(ctx.swarm.dht.defaultKeyPair.publicKey)
  const evicted = new Promise((resolve) => blindPeer.once('gc-done', resolve))

  try {
    await ctx.service.ready()
    await ensureIndexer(ctx.service)

    stubDownload(ctx.service, Buffer.alloc(256 * 1024, 1))
    await ctx.service.addModel({
      source: 's3://test-bucket/large.bin',
      engine: '@test/blind-peer',
      licenseId: 'MIT'
    })
    await evicted

    stubDownload(ctx.service, Buffer.from('small'))
    const model = await ctx.service.addModel({
      source: 's3://test-bucket/small.bin',
      engine: '@test/blind-peer',
      licenseId: 'MIT'
    })
    t.ok(model, 'ingest after eviction succeeds')

    await cleanupService(ctx)

    ctx = await createService(t, opts)
    blindPeer.addTrustedPubKey(ctx.swarm.dht.defaultKeyPair.publicKey)
    await ctx.service.ready()

    t.ok(ctx.service.opened, 'registry restarts after eviction')
    t.ok(
      messages.includes(
        'RegistryService: blind peers did not finish initial sync, starting without it'
      ),
      'stalled initial sync is reported'
    )
  } finally {
    await cleanupService(ctx)
  }
})

test('clear-after-reseed keeps local blocks when blind peers do not confirm', async (t) => {
  const { bootstrap, blindPeerKeys } = await createBlindPeerTestnet(t, { peers: 1 })
  // The registry key is never trusted, so the blind peer refuses the blob core.
  const ctx = await createService(t, {
    swarmBootstrap: bootstrap,
    blindPeerKeys,
    reseedProgressTimeout: 2000,
    clearAfterReseed: true
  })

  try {
    await ctx.service.ready()
    await ensureIndexer(ctx.service)

    stubDownload(ctx.service, Buffer.from('unconfirmed-payload'))
    await ctx.service.addModel({
      source: 's3://test-bucket/unconfirmed.bin',
      engine: '@test/blind-peer',
      licenseId: 'MIT'
    })

    const { core } = await ctx.service._getOrCreateBlobsCore(ctx.service.activeBlobCoreLabel)
    t.ok(core.length > 0, 'blob core has blocks')
    t.is(core.contiguousLength, core.length, 'every block is still local')
  } finally {
    await cleanupService(ctx)
  }
})

test('clear-after-reseed clears only the confirmed length', async (t) => {
  const { bootstrap, blindPeerKeys, peers } = await createBlindPeerTestnet(t, { peers: 1 })
  const ctx = await createService(t, {
    swarmBootstrap: bootstrap,
    blindPeerKeys,
    reseedProgressTimeout: 10000,
    clearAfterReseed: true
  })
  peers[0].peer.addTrustedPubKey(ctx.swarm.dht.defaultKeyPair.publicKey)

  try {
    await ctx.service.ready()
    await ensureIndexer(ctx.service)

    // Another ingest appends while this one waits for confirmation.
    const tracker = ctx.service.reseedTracker
    const waitForCore = tracker.waitForCore.bind(tracker)
    let confirmedLength = null
    tracker.waitForCore = async (core, length, opts) => {
      await waitForCore(core, length, opts)
      confirmedLength = length
      await core.append(Buffer.from('concurrent-ingest'))
    }

    stubDownload(ctx.service, Buffer.from('confirmed-payload'))
    await ctx.service.addModel({
      source: 's3://test-bucket/confirmed.bin',
      engine: '@test/blind-peer',
      licenseId: 'MIT'
    })

    const { core } = await ctx.service._getOrCreateBlobsCore(ctx.service.activeBlobCoreLabel)
    t.ok(confirmedLength > 0, 'blind peer confirmed the blob core')
    t.is(core.length, confirmedLength + 1, 'concurrent block appended')
    let localConfirmed = 0
    for (let i = 0; i < confirmedLength; i++) if (await core.has(i)) localConfirmed++
    t.is(localConfirmed, 0, 'confirmed blocks are cleared')
    t.ok(await core.has(confirmedLength), 'block appended after confirmation is kept')
  } finally {
    await cleanupService(ctx)
  }
})

function stubDownload(service, payload) {
  service._downloadArtifact = async (sourceInfo, localPath) => {
    await fs.writeFile(localPath, payload)
    return localPath
  }
}

function createCapturingLogger(messages) {
  const capture = (...args) => {
    for (const arg of args) if (typeof arg === 'string') messages.push(arg)
  }
  return { info: capture, debug: capture, warn: capture, error: capture }
}

async function createService(
  t,
  {
    storage,
    bootstrap,
    swarmBootstrap,
    blindPeerKeys,
    logger = noopLogger,
    reseedProgressTimeout,
    clearAfterReseed = false
  } = {}
) {
  const basePath = storage || (await createTempStorage(t))
  const store = new Corestore(basePath)
  await store.ready()

  const swarm = new Hyperswarm({ bootstrap: swarmBootstrap || [] })
  const config = new RegistryConfig({ logger })

  const service = new RegistryService(store.namespace(AUTOBASE_NAMESPACE), swarm, config, {
    logger,
    ackInterval: 5,
    autobaseBootstrap: bootstrap || null,
    blindPeerKeys: blindPeerKeys || [],
    reseedProgressTimeout,
    clearAfterReseed,
    skipStorageCheck: true
  })

  return { service, store, swarm, storage: basePath }
}

async function cleanupService({ service, store, swarm }) {
  if (service && service.opened) {
    await service.close()
  }
  if (swarm) {
    await swarm.destroy().catch(() => {})
  }
  if (store) {
    await store.close().catch(() => {})
  }
}

async function ensureIndexer(service) {
  if (service.base.isIndexer) return
  await service._appendOperation(DISPATCH_ADD_INDEXER, { key: service.base.local.key })
  // lunte-disable-next-line require-await
  await waitFor(async () => service.base.isIndexer === true, 15000)
}

async function createRemoteClient(t, bootstrap, coreKey, baseDiscoveryKey) {
  const storage = await createTempStorage(t)
  const store = new Corestore(storage)
  await store.ready()
  const swarm = new Hyperswarm({ bootstrap })

  let connected = false
  swarm.on('connection', (conn) => {
    connected = true
    store.replicate(conn)
  })

  // Join on registry's base discovery key (not blob core key)
  // Blob cores replicate through the registry -> blind peer connection
  const topic = swarm.join(baseDiscoveryKey, { client: true, server: false })
  await topic.flushed()

  // Wait for connection to be established
  await waitFor(() => connected, 10000, 100)

  // Now get the blob core - it will replicate over the established connection
  const core = store.get({ key: coreKey })
  await core.ready()
  await core.update({ wait: true })

  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    await swarm.destroy().catch(() => {})
    await store.close().catch(() => {})
  }

  t.teardown(cleanup)

  return { core, cleanup }
}
