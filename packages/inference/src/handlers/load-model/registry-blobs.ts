import type { QVACBlobBinding } from '@qvac/registry-client'
import { acquireRegistryClient } from '@/runtime/registry-client'

export type RegistryBlobRange = Pick<QVACBlobBinding, 'coreKey' | 'blockOffset' | 'blockLength'>

/** Clears the corestore blocks a registry download kept for resume. */
export async function clearRegistryBlobs(bindings: readonly RegistryBlobRange[]): Promise<void> {
  if (bindings.length === 0) return
  await using lease = await acquireRegistryClient({ wait: 'query' })
  for (const binding of bindings) await lease.client.clearBlob(binding)
}
