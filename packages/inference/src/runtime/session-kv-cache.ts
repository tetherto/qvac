import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { randomUUID } from 'bare-crypto'
import { SessionNotOpenError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { getRunPath } from '@/runtime/app-storage'
import { getClosingSession, getSession, isOwnerSession } from '@/runtime/session-registry'
import { getKVCacheDir } from '@/utils/cache/paths'

const logger = getEngineLogger()

// Keyed by session id. Each folder has a random name instead of one made from
// the id, so an id with path separators cannot leave the parent folder and a
// reused id never finds files an earlier session left.
const privateRoots = new Map<string, string>()

/**
 * The folder the KV caches of a session's requests live under. A session with
 * a grant gets its own, in the run folder of this process, for as long as it is
 * open. The owner and sessions without a grant share the app's folder, which
 * survives restarts.
 *
 * A closing session keeps its own folder: a request still unwinding must not
 * reach the app's.
 *
 * @throws {SessionNotOpenError} When the session is neither open nor closing.
 */
export function kvCacheRootFor(sessionId: string): string {
  if (isOwnerSession(sessionId)) return getKVCacheDir()
  const session = getSession(sessionId) ?? getClosingSession(sessionId)
  if (!session) throw new SessionNotOpenError(sessionId)
  if (!session.grant) return getKVCacheDir()

  let root = privateRoots.get(sessionId)
  if (root === undefined) {
    root = path.join(getRunPath('session-kv-cache'), randomUUID())
    privateRoots.set(sessionId, root)
  }
  return root
}

/** The app's KV cache folder and those of the sessions that have their own. */
export function allKvCacheRoots(): string[] {
  return [getKVCacheDir(), ...privateRoots.values()]
}

/**
 * Deletes the KV caches of a session that has its own folder and returns that
 * folder, or `undefined` when it has none. A failed delete is logged: no later
 * session can reach the folder, and the next process to take the run folder
 * removes it.
 */
export async function removeSessionKvCache(sessionId: string): Promise<string | undefined> {
  const root = privateRoots.get(sessionId)
  if (root === undefined) return undefined
  privateRoots.delete(sessionId)
  try {
    await fsPromises.rm(root, { recursive: true, force: true })
  } catch (error) {
    logger.warn(`Could not delete the KV caches of session ${sessionId}:`, error)
  }
  return root
}

/** Engine shutdown: deletes the KV caches of every session that has its own folder. */
export async function removeAllSessionKvCaches(): Promise<void> {
  await Promise.all(Array.from(privateRoots.keys(), removeSessionKvCache))
}
