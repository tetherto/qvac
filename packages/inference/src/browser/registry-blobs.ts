import type { RegistryBlobRange } from '@/handlers/load-model/registry-blobs'

/** Browser registry downloads use HTTPS and keep no corestore blocks. */
export async function findRegistryBlobBinding(
  _registryPath: string,
  _registrySource: string
): Promise<RegistryBlobRange | undefined> {
  return undefined
}

/** Browser registry downloads use HTTPS and keep no corestore blocks to clear. */
export async function clearRegistryBlobs(_bindings: readonly RegistryBlobRange[]): Promise<void> {}
