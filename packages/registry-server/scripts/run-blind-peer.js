'use strict'

const { command, flag } = require('paparam')
const path = require('path')
const IdEnc = require('hypercore-id-encoding')
const promClient = require('prom-client')
const TrustedBlindPeer = require('../lib/trusted-blind-peer')
const MetricsServer = require('../lib/metrics-server')
const logger = require('../lib/logger')

const DEFAULT_STORAGE = path.resolve(process.cwd(), './blind-peer-data')
const DEFAULT_MAX_STORAGE_MB = 500_000
const DEFAULT_METRICS_PORT = 9211
const DEFAULT_METRICS_HOST = '127.0.0.1'
const MAX_LOGGED_REJECTED_PEERS = 1000

// parseInt accepts '1.5' and '1e6' as 1, so the whole value must be digits.
function parseWholeNumber(value) {
  const text = String(value).trim()
  return /^\d+$/.test(text) ? Number(text) : NaN
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

const cli = command(
  'run-blind-peer',
  flag('--storage|-s [path]', `Storage path for blind peer (default: ${DEFAULT_STORAGE})`),
  flag(
    '--trusted|-t [key]',
    'Registry RPC public key allowed to add, announce and delete cores (required, repeatable)'
  ).multiple(),
  flag('--max-storage [mb]', `Max storage in MB (default: ${DEFAULT_MAX_STORAGE_MB})`),
  flag('--port [int]', 'Preferred DHT port to bind (optional)'),
  flag(
    '--metrics-port [port]',
    `Prometheus metrics HTTP port (default: ${DEFAULT_METRICS_PORT}, 0 to disable)`
  ),
  flag(
    '--metrics-host [host]',
    `Prometheus metrics HTTP bind address (default: ${DEFAULT_METRICS_HOST})`
  ),
  async ({ flags }) => {
    const storage = flags.storage || DEFAULT_STORAGE
    // A bare --trusted parses as null.
    const trusted = (flags.trusted || [])
      .map((key) => (typeof key === 'string' ? key.trim() : ''))
      .filter(Boolean)
      .map((key) => {
        try {
          return IdEnc.decode(key)
        } catch (err) {
          throw new Error(`Invalid trusted key ${key}: ${err.message}`)
        }
      })

    // Every other peer is refused, so a blind peer with no trusted key stores nothing.
    if (trusted.length === 0) {
      throw new Error('At least one --trusted key (the registry RPC public key) is required')
    }

    const maxStorageMb =
      flags.maxStorage !== undefined ? parseWholeNumber(flags.maxStorage) : DEFAULT_MAX_STORAGE_MB
    const maxBytes = maxStorageMb * 1_000_000
    // A NaN limit never triggers GC, so the cap would silently disappear.
    if (!(maxStorageMb > 0) || !Number.isSafeInteger(maxBytes)) {
      throw new Error('--max-storage must be a positive whole number of MB')
    }
    const port = flags.port !== undefined ? parseWholeNumber(flags.port) : undefined
    if (port !== undefined && !(port >= 0 && port <= 65535)) {
      throw new Error('--port must be an integer from 0 to 65535 (0 for any)')
    }

    const metricsPort =
      flags.metricsPort !== undefined ? parseWholeNumber(flags.metricsPort) : DEFAULT_METRICS_PORT
    if (!(metricsPort >= 0 && metricsPort <= 65535)) {
      throw new Error('--metrics-port must be an integer from 0 to 65535 (0 to disable)')
    }

    logger.info(
      `Starting blind peer - storage: ${storage}, trusted peers: ${trusted.length}, max bytes: ${maxBytes}, port: ${port || 'auto'}`
    )

    const blindPeer = new TrustedBlindPeer(storage, {
      maxBytes,
      trustedPubKeys: trusted,
      port
    })

    await blindPeer.ready()
    await blindPeer.listen()

    blindPeer.swarm.on('connection', (conn, peerInfo) => {
      logger.info(`Swarm connection opened - peer: ${IdEnc.normalize(peerInfo.publicKey)}`)

      conn.on('close', () => {
        logger.info(`Swarm connection closed - peer: ${IdEnc.normalize(peerInfo.publicKey)}`)
      })
    })

    blindPeer.on('add-core', (record, isNew, stream) => {
      const peer = stream.remotePublicKey ? IdEnc.normalize(stream.remotePublicKey) : 'unknown'
      logger.info('Core added', {
        key: IdEnc.normalize(record.key),
        announce: record.announce,
        peer,
        isNew
      })
    })

    blindPeer.on('announce-core', (core) => {
      logger.info(
        `Core announced to DHT - key: ${IdEnc.normalize(core.key)}, length: ${core.length}`
      )
    })

    blindPeer.on('core-downloaded', (core) => {
      logger.info('Core fully downloaded', {
        key: IdEnc.normalize(core.key),
        length: core.length,
        byteLength: formatBytes(core.byteLength)
      })
    })

    const gcRuns = new promClient.Counter({
      name: 'qvac_blind_peer_gc_runs_total',
      help: 'Garbage collections that evicted stored cores because storage reached --max-storage'
    })
    const addCoreRejected = new promClient.Counter({
      name: 'qvac_blind_peer_add_core_rejected_total',
      help: 'add-core requests refused because the peer is not trusted'
    })
    new promClient.Gauge({
      name: 'qvac_blind_peer_max_bytes',
      help: 'Storage limit (--max-storage) in bytes'
    }).set(maxBytes)

    // Logged once per peer key so a flood of requests cannot flood the log.
    const loggedRejectedPeers = new Set()
    blindPeer.on('add-core-rejected', ({ keys, remotePublicKey }) => {
      addCoreRejected.inc()
      const peer = remotePublicKey ? IdEnc.normalize(remotePublicKey) : 'unknown'
      if (loggedRejectedPeers.has(peer)) return
      if (loggedRejectedPeers.size >= MAX_LOGGED_REJECTED_PEERS) loggedRejectedPeers.clear()
      loggedRejectedPeers.add(peer)
      // A prefix is enough to match the registry's printed RPC key without logging keys.
      const peerPrefix = peer === 'unknown' ? peer : peer.slice(0, 8)
      logger.warn(
        `add-core rejected (untrusted peer) - peer: ${peerPrefix}..., cores: ${keys.length}. If this is a registry node, add it with --trusted`
      )
    })

    // Registry data is only evicted when storage is undersized.
    // gc-start also fires every flush while only announced cores, which are
    // never collected, fill the cap, so count runs that actually evicted data.
    blindPeer.on('gc-done', ({ bytesCleared }) => {
      if (bytesCleared === 0) return
      gcRuns.inc()
      logger.warn('GC evicted stored cores', { bytesCleared: formatBytes(bytesCleared) })
    })

    blindPeer.registerMetrics(promClient)

    let metricsServer = null
    if (metricsPort > 0) {
      metricsServer = new MetricsServer(promClient.register, {
        port: metricsPort,
        host: flags.metricsHost || DEFAULT_METRICS_HOST,
        logger
      })
      try {
        await metricsServer.ready()
      } catch (err) {
        // Close the blind peer so its storage is not left open by a failed bind.
        await blindPeer.close().catch(() => {})
        throw new Error(`Failed to start metrics server: ${err.message}`)
      }
    }

    logger.info('Blind peer ready', {
      publicKey: IdEnc.normalize(blindPeer.publicKey),
      encryptionKey: IdEnc.normalize(blindPeer.encryptionPublicKey),
      trustedPeers: trusted.length,
      maxBytes: formatBytes(maxBytes)
    })

    let shuttingDown = false
    const shutdown = async () => {
      if (shuttingDown) return
      shuttingDown = true
      logger.info('Shutting down blind peer')

      try {
        if (metricsServer) await metricsServer.close()
        await blindPeer.close()
        logger.info('Blind peer shut down')
      } catch (err) {
        logger.error('Failed to shut down blind peer cleanly:', err.message)
        process.exitCode = 1
      } finally {
        process.exit()
      }
    }

    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  }
)

cli.parse()
