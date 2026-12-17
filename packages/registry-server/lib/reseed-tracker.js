'use strict'

const IdEnc = require('hypercore-id-encoding')

class ReseedTracker {
  constructor(
    blindPeerKeys,
    logger = console,
    { progressTimeout = 30000, pollInterval = 2500 } = {}
  ) {
    if (!Array.isArray(blindPeerKeys) || blindPeerKeys.length === 0) {
      throw new Error('ReseedTracker requires at least one blind peer key')
    }

    this.logger = logger
    this.progressTimeout = progressTimeout
    this.pollInterval = pollInterval
    // Only the configured blind peers may confirm a core is replicated.
    // Any swarm peer can open a public blob core and announce a range it
    // does not hold, so counting every peer lets one trigger an early clear.
    this._blindPeerKeys = new Set(blindPeerKeys.map((key) => IdEnc.decode(key).toString('hex')))
    // Count distinct keys, so a repeated key in --blind-peers cannot make the
    // tracker wait for a peer that does not exist.
    this.expectedPeerCount = this._blindPeerKeys.size
    this._cores = []
    this._waits = new Set()
  }

  trackCore(core) {
    if (!core || !core.discoveryKey) {
      throw new TypeError('trackCore expects an opened Hypercore instance')
    }

    const id = core.discoveryKey.toString('hex')
    const exists = this._cores.some((c) => c.id === id)
    if (exists) return

    this._cores.push({ id, core })
  }

  // Waits until every configured blind peer holds every tracked core in full.
  waitForComplete(opts) {
    if (this._cores.length === 0) return Promise.resolve()
    return this._wait(
      this._cores.map(({ id, core }) => ({ id, core, length: null })),
      opts
    )
  }

  // Waits for the first `length` blocks of one core, so a stalled peer on
  // another tracked core does not hold it up.
  waitForCore(core, length, opts) {
    const id = core.discoveryKey.toString('hex')
    return this._wait([{ id, core, length }], opts)
  }

  // Only contiguous lengths are visible: a peer does not announce sparse
  // blocks that this side already holds.
  _countHolding(core, length) {
    const peers = core?.replicator?.peers || []
    // Count distinct blind peer keys: one blind peer with two streams
    // open for the core must still count once.
    const holdingKeys = new Set()
    let maxHeld = 0

    for (const peer of peers) {
      if (!this._isBlindPeer(peer)) continue
      const held = Math.min(peer.remoteContiguousLength || 0, length)
      maxHeld = Math.max(maxHeld, held)
      if (held >= length) holdingKeys.add(peer.remotePublicKey.toString('hex'))
    }

    return { holding: holdingKeys.size, maxHeld, connectedPeers: peers.length }
  }

  _wait(
    targets,
    { progressTimeout = this.progressTimeout, pollInterval = this.pollInterval } = {}
  ) {
    const startedAt = Date.now()
    const entries = targets.map((target) => ({
      ...target,
      lastHeld: 0,
      lastProgressAt: startedAt,
      loggedComplete: false
    }))
    let checkCount = 0

    return new Promise((resolve, reject) => {
      const wait = { interval: null, finish: null }

      const finish = (err) => {
        clearInterval(wait.interval)
        this._waits.delete(wait)
        if (err) reject(err)
        else resolve()
      }
      wait.finish = finish
      this._waits.add(wait)

      const check = () => {
        const now = Date.now()
        let allDone = true
        checkCount++

        for (const entry of entries) {
          const length = entry.length === null ? entry.core?.length || 0 : entry.length
          if (length === 0) continue

          const { holding, maxHeld, connectedPeers } = this._countHolding(entry.core, length)

          // Log progress periodically (every 4th check = ~10 seconds)
          if (checkCount % 4 === 1) {
            this.logger.info('ReseedTracker: waiting for replication', {
              core: entry.id.substring(0, 16) + '...',
              localLength: length,
              connectedPeers,
              expectedPeers: this.expectedPeerCount,
              fullyDownloaded: holding,
              maxRemoteContiguous: maxHeld,
              progress: Math.round((maxHeld / length) * 100) + '%'
            })
          }

          if (holding >= this.expectedPeerCount) {
            if (!entry.loggedComplete) {
              entry.loggedComplete = true
              this.logger.info('ReseedTracker: core complete', {
                core: entry.id.substring(0, 16) + '...',
                localLength: length,
                peers: holding
              })
            }
            continue
          }

          allDone = false

          if (maxHeld > entry.lastHeld) {
            entry.lastHeld = maxHeld
            entry.lastProgressAt = now
          }

          if (now - entry.lastProgressAt > progressTimeout) {
            this.logger.error('ReseedTracker: replication stalled', {
              core: entry.id.substring(0, 16) + '...',
              localLength: length,
              connectedPeers,
              expectedPeers: this.expectedPeerCount,
              maxRemoteContiguous: maxHeld,
              lastProgress: entry.lastHeld
            })

            let hint = ''
            if (connectedPeers === 0) {
              hint = ' (no peers connected - is the blind peer running and reachable?)'
            } else if (maxHeld === 0) {
              hint = ' (peers connected but no download progress - check blind peer logs)'
            }

            finish(
              new Error(
                `ReseedTracker: stalled for ${progressTimeout}ms on core ${entry.id.substring(0, 16)}...${hint}`
              )
            )
            return
          }
        }

        if (allDone) {
          this.logger.info('ReseedTracker: all cores complete')
          finish(null)
        }
      }

      wait.interval = setInterval(check, pollInterval)
      check()
    })
  }

  _isBlindPeer(peer) {
    const key = peer?.remotePublicKey
    return !!key && this._blindPeerKeys.has(key.toString('hex'))
  }

  destroy() {
    for (const wait of [...this._waits]) {
      wait.finish(new Error('ReseedTracker destroyed'))
    }
    this._cores = []
  }
}

module.exports = ReseedTracker
