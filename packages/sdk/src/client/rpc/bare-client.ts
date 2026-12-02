// The `#rpc` client transport on Bare. A Bare process starts no worker through
// the SDK: it hosts @qvac/inference directly, or it connects to a runtime that
// another process owns with `connectSession`. The worker functions therefore
// throw, and only the session endpoint socket is real. bare-pack resolves
// `#rpc` under the `bare` condition to this file, which must stay free of
// `node:` builtins.

import Pipe from 'bare-pipe'

function notAvailable() {
  throw new Error(
    '@qvac/sdk starts no worker on Bare; use @qvac/inference directly, or connectSession() to reach a runtime another process owns.'
  )
}

export function getRPC() {
  return notAvailable()
}

export function createDuplexSession() {
  return notAvailable()
}

export function close() {
  return notAvailable()
}

/**
 * Opens the socket of a session endpoint: a Unix domain socket path, or a
 * named pipe name on Windows. `bare-pipe` takes both as a path.
 */
export function openEndpointSocket(address: string): Pipe {
  return Pipe.createConnection(address)
}

export function getWorkerLifeSignal() {
  return null
}

export function notifyChannelClosed() {}
