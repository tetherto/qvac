import type { Buffer } from 'bare-buffer'

type WriteCallback = (error?: Error | null) => void

/** The part of a swarm connection the limiter slows: its encrypted outgoing writes. */
export interface LimitedConnection {
  _write(data: Buffer, callback: WriteCallback): void
  readonly destroying?: boolean
  readonly destroyed?: boolean
}

export interface UploadLimiter {
  /** Slow this connection's outgoing bytes to the shared rate. */
  attach(connection: LimitedConnection): void
  /** Let every held write through and stop limiting. */
  destroy(): void
}

interface HeldWrite {
  size: number
  send: () => void
}

/**
 * One token bucket shared by every attached connection. A write that finds the
 * bucket empty is held, so the connection stops draining and Hypercore queues
 * the peer's block requests instead of answering them. Requests this side sends
 * pass through the same bucket, but they are a few bytes each.
 *
 * Hypercore answers a peer's queued requests in one write, which cannot be
 * split. It goes out whole and the bucket repays it before the next write, so
 * the rate holds over time with bursts of one such write.
 */
export function createUploadLimiter(bytesPerSecond: number): UploadLimiter {
  let tokens = bytesPerSecond
  let last = Date.now()
  let timer: ReturnType<typeof setTimeout> | null = null
  let destroyed = false
  // A write that completes at once hands the limiter the connection's next one
  // from inside the loop below, which picks it up itself.
  let pumping = false
  const held: HeldWrite[] = []

  function refill(): void {
    const now = Date.now()
    tokens = Math.min(bytesPerSecond, tokens + ((now - last) / 1000) * bytesPerSecond)
    last = now
  }

  function pump(): void {
    timer = null
    pumping = true
    try {
      refill()
      // A write larger than the bucket still goes out and leaves a debt.
      while (held.length > 0 && tokens > 0) {
        const next = held.shift()!
        tokens -= next.size
        next.send()
      }
    } finally {
      pumping = false
    }
    if (held.length === 0 || destroyed) return
    const waitMs = Math.max(5, Math.ceil(((1 - tokens) / bytesPerSecond) * 1000))
    timer = setTimeout(pump, waitMs)
  }

  function attach(connection: LimitedConnection): void {
    const write = connection._write
    connection._write = function limitedWrite(data: Buffer, callback: WriteCallback): void {
      if (destroyed) {
        write.call(connection, data, callback)
        return
      }
      held.push({
        size: data.byteLength,
        send: () => {
          // Closed while the write was held: there is nothing left to write to.
          if (connection.destroying === true || connection.destroyed === true) callback(null)
          else write.call(connection, data, callback)
        }
      })
      if (timer === null && !pumping) pump()
    }
  }

  function destroy(): void {
    destroyed = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    for (const next of held.splice(0)) next.send()
  }

  return { attach, destroy }
}
