import { promises as fsPromises } from 'bare-fs'
import { getEngineLogger } from '@/logging/index'

const logger = getEngineLogger()

/**
 * Open the on-disk store in `dir`, once more after deleting it when its device
 * file is not valid. A process killed while it creates a store leaves an empty
 * device file, and every later open of that folder fails. The stores opened
 * this way hold downloaded data only, so a new one replaces it.
 *
 * `open` must release what it opened when it fails.
 */
export async function openRepairingStore<T>(dir: string, open: () => Promise<T>): Promise<T> {
  try {
    return await open()
  } catch (error) {
    if (!isInvalidDeviceFile(error)) throw error
    logger.warn(`The store in ${dir} cannot be opened; creating it again`, { error })
    await fsPromises.rm(dir, { recursive: true, force: true })
    return open()
  }
}

function isInvalidDeviceFile(error: unknown): boolean {
  const { code, fatal } = (error ?? {}) as { code?: unknown; fatal?: unknown }
  return code === 'DEVICE_FILE' && fatal === true
}
