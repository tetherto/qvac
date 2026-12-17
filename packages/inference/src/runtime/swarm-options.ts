import { Buffer } from 'bare-buffer'
import type { SwarmOptions } from 'hyperswarm'
import { getConfig } from '@/runtime/state'

let bootstrap: { host: string; port: number }[] | undefined

/** The options every swarm the engine opens for Hyperdrives shares. */
export function getSwarmOptions(): SwarmOptions {
  return {
    relayThrough: getRelays,
    ...(bootstrap !== undefined && { bootstrap })
  }
}

function getRelays(): Buffer[] | null {
  const relayPublicKeys = getConfig().swarmRelays
  if (!relayPublicKeys || relayPublicKeys.length === 0) return null
  return relayPublicKeys.map((key: string) => Buffer.from(key, 'hex'))
}

/** Point the engine's swarms at a local DHT. For tests. */
export function setSwarmBootstrapForTest(nodes: { host: string; port: number }[] | undefined) {
  bootstrap = nodes
}
