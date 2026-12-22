'use strict'

const test = require('brittle')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const BlindPeering = require('blind-peering')
const crypto = require('hypercore-crypto')
const { createTempStorage } = require('../helpers/test-utils')
const { createBlindPeerTestnet } = require('../helpers/blind-peer-testnet')

async function createClient(t, bootstrap, blindPeerKeys) {
  const store = new Corestore(await createTempStorage(t))
  await store.ready()
  const swarm = new Hyperswarm({ bootstrap })
  swarm.on('connection', (conn) => store.replicate(conn))
  const blindPeering = new BlindPeering(swarm, store, { mirrors: blindPeerKeys })

  const core = store.get({ name: 'data' })
  await core.ready()
  await core.append(Buffer.from('payload'))

  t.teardown(async () => {
    await blindPeering.close().catch(() => {})
    await swarm.destroy().catch(() => {})
    await store.close().catch(() => {})
  })

  return { swarm, core, blindPeering }
}

test('blind peer stores a core added by a trusted peer', async (t) => {
  const { bootstrap, peers, blindPeerKeys } = await createBlindPeerTestnet(t)
  const blindPeer = peers[0].peer
  const client = await createClient(t, bootstrap, blindPeerKeys)
  blindPeer.addTrustedPubKey(client.swarm.dht.defaultKeyPair.publicKey)

  let rejected = false
  blindPeer.on('add-core-rejected', () => {
    rejected = true
  })

  await client.blindPeering.addCore(client.core, client.core.key, { announce: false })

  t.absent(rejected, 'request not rejected')
  t.ok(await blindPeer.db.getCoreRecord(client.core.key), 'core record stored')
})

test('blind peer refuses add-core from an untrusted peer', async (t) => {
  const { bootstrap, peers, blindPeerKeys } = await createBlindPeerTestnet(t)
  const blindPeer = peers[0].peer
  blindPeer.addTrustedPubKey(crypto.keyPair().publicKey)
  const client = await createClient(t, bootstrap, blindPeerKeys)

  const rejected = new Promise((resolve) => blindPeer.once('add-core-rejected', resolve))
  await client.blindPeering.addCore(client.core, client.core.key, { announce: false })
  const event = await rejected

  t.alike(
    event.remotePublicKey,
    client.swarm.dht.defaultKeyPair.publicKey,
    'rejection names the peer'
  )
  t.alike(event.keys, [client.core.key], 'rejection names the core')
  t.is(await blindPeer.db.getCoreRecord(client.core.key), null, 'no core record stored')
  t.is(blindPeer.stats.coresAdded, 0, 'no core added')
})
