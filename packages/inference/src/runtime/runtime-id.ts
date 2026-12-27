import { randomUUID } from 'bare-crypto'

let runtimeId: string | null = null

/**
 * Identifies one start of the runtime. Readiness, session tokens and the
 * session endpoint all report this id, so a caller that holds state from an
 * earlier start compares ids to see that the runtime was replaced.
 */
export function getRuntimeId(): string {
  runtimeId ??= randomUUID()
  return runtimeId
}

/** Engine start: this start gets its own id. */
export function startRuntimeId(): void {
  runtimeId = randomUUID()
}

/** Engine close: the next start gets a new id. */
export function resetRuntimeId(): void {
  runtimeId = null
}
