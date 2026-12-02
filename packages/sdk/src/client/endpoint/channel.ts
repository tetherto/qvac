import type RPC from 'bare-rpc'

/** Aborts when the connection ends; `reason` is the error its calls fail with. */
export interface ChannelLostSignal {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

/**
 * A connection to a runtime that another process owns. Calls made through a
 * connected session handle are sent here and never to this process's own
 * worker.
 */
export interface SessionChannel {
  readonly rpc: RPC
  readonly lost: ChannelLostSignal
}

/**
 * The channel rides on the options object of each call under a symbol key, as
 * the session record does: a symbol-keyed own property survives the spreads
 * the API functions make of their options and never reaches JSON.
 */
const SESSION_CHANNEL: unique symbol = Symbol('qvac.sessionChannel')

interface BoundOptions {
  [SESSION_CHANNEL]?: SessionChannel
}

export function bindChannel(options: object, channel: SessionChannel): void {
  ;(options as BoundOptions)[SESSION_CHANNEL] = channel
}

/** The connection a call's options name, or undefined for a call to this process's own worker. */
export function channelOf(options: object | undefined): SessionChannel | undefined {
  return options === undefined ? undefined : (options as BoundOptions)[SESSION_CHANNEL]
}
