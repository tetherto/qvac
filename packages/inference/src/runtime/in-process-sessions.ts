import { endSessionHandle, type SessionHandleRecord } from '@/utils/session-handle'

/** Handles from `openSession` in this process whose session has not ended. */
const openHandles = new Set<SessionHandleRecord>()

export function trackInProcessSession(record: SessionHandleRecord): void {
  openHandles.add(record)
}

/** An open that failed: the runtime has no session for the record. */
export function untrackInProcessSession(record: SessionHandleRecord): void {
  openHandles.delete(record)
}

export function endInProcessSession(record: SessionHandleRecord, reason: 'closed'): void {
  openHandles.delete(record)
  endSessionHandle(record, reason)
}

/** Runtime shutdown ends every in-process session with it. */
export function endAllInProcessSessions(): void {
  for (const record of openHandles) endSessionHandle(record, 'shutdown')
  openHandles.clear()
}
