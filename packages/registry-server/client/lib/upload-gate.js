'use strict'

// Stops every upload of a corestore while closed. Replication runs both ways on
// each connection, so choosing which peers stay connected cannot stop uploads.
// Hypercore has no switch for this, hence the wrapped replicator methods.
class UploadGate {
  constructor(corestore) {
    this.closed = false
    this._corestore = corestore
    corestore.watch((core) => this._watchPeers(core.replicator))
  }

  close() {
    this._switch(true)
  }

  open() {
    this._switch(false)
  }

  _switch(closed) {
    if (this.closed === closed) return
    this.closed = closed
    for (const core of this._corestore.cores) {
      for (const peer of core.replicator.peers) syncNow(peer)
    }
  }

  _watchPeers(replicator) {
    const addPeer = replicator._addPeer
    replicator._addPeer = (peer) => {
      this._gatePeer(peer)
      addPeer.call(replicator, peer)
      // The first sync went out before the peer was added.
      if (this.closed) syncNow(peer)
    }
  }

  _gatePeer(peer) {
    // A peer told that this side is not uploading sends no requests until told
    // otherwise. It would still wait for an upgrade it was offered, without a deadline.
    const { wireSync } = peer
    const sendSync = wireSync.send
    wireSync.send = (sync) =>
      sendSync.call(wireSync, {
        ...sync,
        uploading: sync.uploading && !this.closed,
        canUpgrade: sync.canUpgrade && !this.closed
      })

    // Requests already on their way, and peers that ignore the sync.
    const fulfillRequest = peer._fulfillRequest
    peer._fulfillRequest = async (req, pushing) => {
      // Hypercore sends nothing while it repairs a core, and reading a block can then throw.
      if (req.msg.block && !peer.core._repairMode) {
        // Reading the block takes a moment, in which the gate can close.
        const proof = await req.fulfill()
        if (this.closed) return refuse(peer, req.msg, pushing)
        req.fulfill = () => Promise.resolve(proof)
      }
      return fulfillRequest.call(peer, req, pushing)
    }
  }
}

// Hypercore puts a sync off while it handles one from the peer, and can then
// drop it, which would leave the peer with the wrong state of the gate.
function syncNow(peer) {
  const { syncsProcessing, needsSync } = peer
  peer.syncsProcessing = 0
  peer.sendSync()
  peer.syncsProcessing = syncsProcessing
  peer.needsSync = needsSync
}

function refuse(peer, msg, pushing) {
  if (pushing || peer.remoteRequests.get(msg.id) !== msg) return
  peer.remoteRequests.delete(msg.id)
  // No reason given: "not available" counts as a strike, and enough of them
  // make the peer ignore this side for good.
  peer.wireNoData.send({ request: msg.id, reason: 0 })
}

module.exports = { UploadGate }
