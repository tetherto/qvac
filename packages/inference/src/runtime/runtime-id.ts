import crypto from 'bare-crypto'

let runtimeId: string | null = null

/**
 * Identifies one start of the runtime. A caller that holds state from an
 * earlier start compares ids to see that the runtime was replaced.
 */
export function getRuntimeId(): string {
  runtimeId ??= crypto.randomBytes(8).toString('hex')
  return runtimeId
}

/** Engine shutdown: the next start gets a new id. */
export function resetRuntimeId(): void {
  runtimeId = null
}
