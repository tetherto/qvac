import { SeedOptionRemovedError } from '@/utils/errors-server'

/**
 * Refuse a call that still passes `seed`. Seeding persists, uses disk and
 * uploads from the device, so it is asked for with `seedModel()` only.
 */
export function assertNoSeedOption(options: unknown, operation: 'loadModel' | 'downloadAsset') {
  if (typeof options !== 'object' || options === null) return
  if ((options as Record<string, unknown>)['seed'] !== undefined) {
    throw new SeedOptionRemovedError(operation)
  }
}
