// Bare-safe stub for the `#rpc` client transport. The SDK's RPC client is a
// Node/Electron/Expo concern; on Bare you use @qvac/inference directly, so the Bare
// worker bundle never invokes it. This exists only so bare-pack can resolve
// `#rpc` under the `bare` condition to a target free of `node:` builtins.
// TODO: revisit for a cleaner way to keep the client transport out of the worker bundle.
import { SessionConnectUnavailableError } from '@/utils/errors-client'

import type { BrowserFiles } from '@/client/rpc/browser-files'

function notAvailable() {
  throw new Error('@qvac/sdk RPC client is not available on Bare; use @qvac/inference directly.')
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

export function getWorkerLifeSignal() {
  return null
}

export function notifyChannelClosed() {}

export function mountBrowserFile(_file: File) {
  return notAvailable()
}

export function mountBrowserFiles(_files: BrowserFiles) {
  return notAvailable()
}

/** Browser only: forget mounted files when close() finds no worker running. */
export function releaseBrowserMounts(): void {}

/** Bare runs the engine in process: no connection is ever retired. */
export function isConnectionRetired(_rpc: unknown): boolean {
  return false
}

function connectUnavailable(): never {
  throw new SessionConnectUnavailableError('Bare')
}

export const endpointCrypto = {
  hmac: connectUnavailable,
  randomBytes: connectUnavailable
}

export function openEndpointSocket(): Promise<never> {
  return Promise.reject(new SessionConnectUnavailableError('Bare'))
}
