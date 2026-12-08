import type { QVACBlobBinding } from '@qvac/registry-client'
import { getRegistryClient } from '@/runtime/registry-client'

export type RegistryBlobRange = Pick<QVACBlobBinding, 'coreKey' | 'blockOffset' | 'blockLength'>

/** Looks up where the registry keeps a model's corestore blocks. */
export async function findRegistryBlobBinding(
  registryPath: string,
  registrySource: string
): Promise<RegistryBlobRange | undefined> {
  const client = await getRegistryClient()
  const model = await client.getModel(registryPath, registrySource)
  return model?.blobBinding
}

/** Clears the corestore blocks a registry download kept for resume. */
export async function clearRegistryBlobs(bindings: readonly RegistryBlobRange[]): Promise<void> {
  if (bindings.length === 0) return
  const client = await getRegistryClient()
  for (const binding of bindings) await client.clearBlob(binding)
}
