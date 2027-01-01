// Browser replacement for runtime/run-record-file.ts. A synchronous write
// changes memory and reaches the origin private file system afterwards.
import fs from 'bare-fs'
import { settlePersistence } from './fs-state'

/** Closing a tab ends the engine without closing it, so such an end says nothing about a crash. */
export const COUNTS_UNKNOWN_EXITS = false

export function writeRunRecordFile(file: string, content: string): void {
  fs.writeFileSync(file, content)
}

export function runRecordSaved(): Promise<void> {
  return settlePersistence()
}
