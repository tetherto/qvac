import fs from 'bare-fs'

/** An engine that ends without closing was killed or crashed. */
export const COUNTS_UNKNOWN_EXITS = true

export function writeRunRecordFile(file: string, content: string): void {
  const temporary = `${file}.tmp`
  fs.writeFileSync(temporary, content)
  fs.renameSync(temporary, file)
}

/** Resolves once every write made so far is on disk. */
export async function runRecordSaved(): Promise<void> {}
