import { QvacErrorRAG, ERR_CODES, toRagError } from '../errors.js'
import type { HyperDBInstance, HyperDBTransaction } from './db-types.js'

// Unflushed writes are dropped when the transaction closes.
export async function withTransaction<T>(
  db: HyperDBInstance,
  operation: (tx: HyperDBTransaction) => Promise<T>
): Promise<T> {
  return await exclusive(db, async () => {
    let tx: HyperDBTransaction
    try {
      tx = await openTransaction(db)
    } catch (error) {
      throw toRagError(error)
    }
    try {
      return await operation(tx)
    } catch (error) {
      throw toRagError(error)
    } finally {
      await tx.close()
    }
  })
}

// Blocks collected before they are cleared.
const CLEAR_BATCH = 4096

// Whether any block of a range is still stored. A run of blocks to clear can
// cross a range that holds none, such as one an earlier compaction cleared.
async function holdsAny(
  core: { has(index: number): Promise<boolean> },
  start: number,
  end: number
): Promise<boolean> {
  for (let block = start; block < end; block++) {
    if (await core.has(block)) return true
  }
  return false
}

// Clears every block the current tree no longer references. It holds the write
// queue, so no commit lands while the blocks are being told apart.
export async function clearUnlinked(db: HyperDBInstance): Promise<void> {
  await exclusive(db, async () => {
    const core = db.core
    if (!core || core.closing || core.closed) {
      throw new QvacErrorRAG({
        code: ERR_CODES.DB_OPERATION_FAILED,
        adds: 'the Corestore was closed before the RAG'
      })
    }
    const bee = db.db
    if (typeof bee?.clearUnlinked !== 'function') {
      throw new QvacErrorRAG({
        code: ERR_CODES.DB_OPERATION_FAILED,
        adds: 'the installed hyperbee cannot clear unlinked blocks'
      })
    }
    const beeCore = bee.core
    if (!beeCore) {
      throw new QvacErrorRAG({
        code: ERR_CODES.DB_OPERATION_FAILED,
        adds: 'the installed hyperbee does not expose its core'
      })
    }
    // Hyperbee clears one block per call, and each call is a storage write that
    // newer Hypercores turn into a range delete: enough of those slow every read
    // until the store is reopened. Its calls are collected and cleared as runs.
    const clear = beeCore.clear
    let pending: number[] = []
    const flush = async (): Promise<void> => {
      const blocks = pending.sort((a, b) => a - b)
      pending = []
      for (let at = 0; at < blocks.length;) {
        const start = blocks[at] as number
        let end = start + 1
        for (at++; at < blocks.length; at++) {
          const next = blocks[at] as number
          if (next > end && (await holdsAny(beeCore, end, next))) break
          end = Math.max(end, next + 1)
        }
        for (let from = start; from < end;) {
          let size = 1
          while (from % (size * 2) === 0 && from + size * 2 <= end) size *= 2
          await clear.call(beeCore, from, from + size)
          from += size
        }
      }
    }
    beeCore.clear = async (start, end = start + 1) => {
      for (let block = start; block < end; block++) pending.push(block)
      if (pending.length >= CLEAR_BATCH) await flush()
    }
    try {
      await bee.clearUnlinked()
      await flush()
    } catch (error) {
      throw toRagError(error)
    } finally {
      beeCore.clear = clear
    }
  })
}

// hyperdb's exclusiveTransaction() keeps its write lock when the transaction
// can't start, as on a core the host has closed, and every later write and
// close() waits on it forever. Writes queue here first, so the lock is free
// when one is taken, and a closed core fails before it is.
const queues = new WeakMap<HyperDBInstance, Promise<unknown>>()

function exclusive<T>(db: HyperDBInstance, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(db) ?? Promise.resolve()).then(run)
  const settled = next.catch(() => {})
  queues.set(db, settled)
  void settled.then(() => {
    if (queues.get(db) === settled) queues.delete(db)
  })
  return next
}

function openTransaction(db: HyperDBInstance): Promise<HyperDBTransaction> {
  const core = db.core
  if (!core || core.closing || core.closed) {
    throw new QvacErrorRAG({
      code: ERR_CODES.DB_OPERATION_FAILED,
      adds: 'the Corestore was closed before the RAG'
    })
  }
  return db.exclusiveTransaction()
}
