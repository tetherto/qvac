import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { tryLockFile, unlockAndClose } from '@/runtime/app-storage'
import { getEngineLogger } from '@/logging/index'

const logger = getEngineLogger()

const OWNER_LOCK_FILE = 'owner.lock'
// Beside the lock: Windows refuses to read a file another process has locked.
const OWNER_PID_FILE = 'owner.pid'

export interface SeedOwnership {
  release(): void
}

export type SeedOwnershipAttempt =
  { owned: true; ownership: SeedOwnership } | { owned: false; ownerPid: number | undefined }

/**
 * Try to become the one process of the app that opens its seed stores. The OS
 * frees the lock when the owner exits, however it exits, so another process
 * of the app can take over.
 */
export function tryTakeSeedOwnership(seedDir: string): SeedOwnershipAttempt {
  fs.mkdirSync(seedDir, { recursive: true })
  const lock = tryLockFile(path.join(seedDir, OWNER_LOCK_FILE), false)
  if (lock === 'held') return { owned: false, ownerPid: readOwnerPid(seedDir) }
  if (lock === 'unsupported') {
    logger.warn(`Cannot lock ${seedDir}; a second process of this app would share its seed stores`)
  }
  const pidFile = path.join(seedDir, OWNER_PID_FILE)
  try {
    fs.writeFileSync(pidFile, String(os.pid()))
  } catch (error) {
    logger.debug(`Could not record the seeding owner in ${pidFile}`, { error })
  }
  let released = false
  return {
    owned: true,
    ownership: {
      release() {
        if (released) return
        released = true
        if (typeof lock === 'number') unlockAndClose(lock)
      }
    }
  }
}

function readOwnerPid(seedDir: string): number | undefined {
  try {
    const pid = Number(
      (fs.readFileSync(path.join(seedDir, OWNER_PID_FILE), 'utf-8') as string).trim()
    )
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}
