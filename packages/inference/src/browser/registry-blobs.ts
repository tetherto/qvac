import type { RegistryBlobRange, RegistryBlobRecord } from '@/handlers/load-model/registry-blobs'

/** Browser registry downloads use HTTPS and keep no corestore blocks. */
export async function findRegistryBlobRecord(
  _registryPath: string,
  _registrySource: string
): Promise<RegistryBlobRecord | undefined> {
  return undefined
}

/** Browser registry downloads use HTTPS and keep no corestore blocks to clear. */
export async function clearRegistryBlobs(_bindings: readonly RegistryBlobRange[]): Promise<void> {}
