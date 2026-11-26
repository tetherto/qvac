import type { RegistryBlobRange } from '@/handlers/load-model/registry-blobs'

/** Browser registry downloads use HTTPS and keep no corestore blocks to clear. */
export async function clearRegistryBlobs(_bindings: readonly RegistryBlobRange[]): Promise<void> {}
