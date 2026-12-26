'use strict'

const BlindPeer = require('blind-peer')
const { version } = require('blind-peer/package.json')

// The gate below covers only the 2.x add-core RPC. A new major can add another
// path that stores cores, so it must be reviewed before it is allowed through.
if (Number.parseInt(version, 10) !== 2 || typeof BlindPeer.prototype._onaddcore !== 'function') {
  throw new Error(
    `blind-peer ${version} is not supported; the add-core trust gate only covers blind-peer 2.x`
  )
}

// blind-peer checks trust only for announce and delete, so any swarm peer can
// make it store a core. A registry mirror must only hold cores the registry adds.
class TrustedBlindPeer extends BlindPeer {
  async _onaddcore(stream, record) {
    const remotePublicKey = stream.remotePublicKey
    if (!remotePublicKey || !this._isTrustedPeer(remotePublicKey)) {
      this.emit('add-core-rejected', { keys: [record.key], remotePublicKey })
      throw new Error('Only trusted peers can add cores')
    }
    return await super._onaddcore(stream, record)
  }
}

module.exports = TrustedBlindPeer
