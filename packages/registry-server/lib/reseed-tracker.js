'use strict'

const IdEnc = require('hypercore-id-encoding')

class ReseedTracker {
  constructor(blindPeerKeys, logger = console) {
    if (!Array.isArray(blindPeerKeys) || blindPeerKeys.length === 0) {
      throw new Error('ReseedTracker requires at least one blind peer key')
    }

    this.logger = logger
    // Only the configured blind peers may confirm a core is replicated.
    // Any swarm peer can open a public blob core and announce a range it
    // does not hold, so counting every peer lets one trigger an early clear.
    this._blindPeerKeys = new Set(blindPeerKeys.map((key) => IdEnc.decode(key).toString('hex')))
    // Count distinct keys, so a repeated key in --blind-peers cannot make the
    // tracker wait for a peer that does not exist.
    this.expectedPeerCount = this._blindPeerKeys.size
    this._cores = []
    this._pollInterval = null
  }

  trackCore(core) {
    if (!core || !core.discoveryKey) {
      throw new TypeError('trackCore expects an opened Hypercore instance')
    }

    const id = core.discoveryKey.toString('hex')
    const exists = this._cores.some((c) => c.id === id)
    if (exists) return

    this._cores.push({
      id,
      core,
      lastRemoteContiguous: 0,
      lastProgressAt: Date.now()
    })
  }

  // lunte-disable-next-line require-await
  async waitForComplete({ progressTimeout = 30000, pollInterval = 2500 } = {}) {
    if (this._cores.length === 0) return

    let checkCount = 0

    return new Promise((resolve, reject) => {
      const check = () => {
        const now = Date.now()
        let allDone = true
        checkCount++

        for (const entry of this._cores) {
          const localLength = entry.core?.length || 0

          // Empty cores are done
          if (localLength === 0) continue

          const peers = entry.core?.replicator?.peers || []
          // Count distinct blind peer keys: one blind peer with two streams
          // open for the core must still count once.
          const completeKeys = new Set()
          let maxRemoteContiguous = 0

          for (const peer of peers) {
            if (!this._isBlindPeer(peer)) continue
            const remoteContig = peer.remoteContiguousLength || 0
            maxRemoteContiguous = Math.max(maxRemoteContiguous, remoteContig)
            if (remoteContig >= localLength) completeKeys.add(peer.remotePublicKey.toString('hex'))
          }
          const fullyDownloadedCount = completeKeys.size

          // Log progress periodically (every 4th check = ~10 seconds)
          if (checkCount % 4 === 1) {
            this.logger.info('ReseedTracker: waiting for replication', {
              core: entry.id.substring(0, 16) + '...',
              localLength,
              connectedPeers: peers.length,
              expectedPeers: this.expectedPeerCount,
              fullyDownloaded: fullyDownloadedCount,
              maxRemoteContiguous,
              progress:
                localLength > 0
                  ? Math.round((maxRemoteContiguous / localLength) * 100) + '%'
                  : 'N/A'
            })
          }

          // Check if done
          if (fullyDownloadedCount >= this.expectedPeerCount) {
            this.logger.info('ReseedTracker: core complete', {
              core: entry.id.substring(0, 16) + '...',
              localLength,
              peers: fullyDownloadedCount
            })
            continue
          }

          allDone = false

          // Track progress for timeout
          if (maxRemoteContiguous > entry.lastRemoteContiguous) {
            entry.lastRemoteContiguous = maxRemoteContiguous
            entry.lastProgressAt = now
          }

          // Check stall
          if (now - entry.lastProgressAt > progressTimeout) {
            clearInterval(this._pollInterval)
            this._pollInterval = null

            // Provide detailed error info
            const errorDetails = {
              core: entry.id.substring(0, 16) + '...',
              localLength,
              connectedPeers: peers.length,
              expectedPeers: this.expectedPeerCount,
              maxRemoteContiguous,
              lastProgress: entry.lastRemoteContiguous
            }
            this.logger.error('ReseedTracker: replication stalled', errorDetails)

            let hint = ''
            if (peers.length === 0) {
              hint = ' (no peers connected - is the blind peer running and reachable?)'
            } else if (maxRemoteContiguous === 0) {
              hint = ' (peers connected but no download progress - check blind peer logs)'
            }

            reject(
              new Error(
                `ReseedTracker: stalled for ${progressTimeout}ms on core ${entry.id.substring(0, 16)}...${hint}`
              )
            )
            return
          }
        }

        if (allDone) {
          clearInterval(this._pollInterval)
          this._pollInterval = null
          this.logger.info('ReseedTracker: all cores complete')
          resolve()
        }
      }

      check()
      if (this._pollInterval) return
      this._pollInterval = setInterval(check, pollInterval)
    })
  }

  _isBlindPeer(peer) {
    const key = peer?.remotePublicKey
    return !!key && this._blindPeerKeys.has(key.toString('hex'))
  }

  destroy() {
    if (this._pollInterval) {
      clearInterval(this._pollInterval)
      this._pollInterval = null
    }
    this._cores = []
  }
}

module.exports = ReseedTracker
