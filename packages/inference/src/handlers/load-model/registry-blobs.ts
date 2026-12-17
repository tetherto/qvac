import type { QVACBlobBinding } from '@qvac/registry-client'
import { contentAddressOf } from '@/handlers/load-model/accept-rule'
import { findContentAddressRecord } from '@/handlers/load-model/registry-metadata'
import { getRegistryClient } from '@/runtime/registry-client'

export type RegistryBlobRange = Pick<QVACBlobBinding, 'coreKey' | 'blockOffset' | 'blockLength'> &
  Partial<Pick<QVACBlobBinding, 'sha256'>>

export type RegistryBlobRecord = { path: string; blobBinding: RegistryBlobRange }

/** Looks up the record that says where the registry keeps a model's corestore blocks. */
export async function findRegistryBlobRecord(
  registryPath: string,
  registrySource: string
): Promise<RegistryBlobRecord | undefined> {
  const client = await getRegistryClient()
  const address = contentAddressOf(registryPath)
  const model =
    address === undefined
      ? await client.getModel(registryPath, registrySource)
      : await findContentAddressRecord(client, address, registrySource)
  if (!model?.blobBinding) return undefined
  return { path: address === undefined ? registryPath : model.path, blobBinding: model.blobBinding }
}

/** Clears the corestore blocks a registry download kept for resume. */
export async function clearRegistryBlobs(bindings: readonly RegistryBlobRange[]): Promise<void> {
  if (bindings.length === 0) return
  const client = await getRegistryClient()
  for (const binding of bindings) await client.clearBlob(binding)
}
