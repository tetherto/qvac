import type { QVACModelEntry, QVACRegistryClient } from '@qvac/registry-client'
import type { RegistryItem } from '@/models/registry/index'
import { modelDescriptorSchema } from '@/schemas/index'

export type ExplicitRegistryMetadata = {
  expectedSize?: number
  sha256Checksum?: string
}

/**
 * The record of a source that holds the bytes a content address names. One that is
 * not deprecated is preferred over one that is.
 */
export async function findContentAddressRecord(
  client: Pick<QVACRegistryClient, 'findBy'>,
  address: string,
  registrySource: string
): Promise<QVACModelEntry | undefined> {
  const holds = (model: QVACModelEntry) =>
    model.source === registrySource && model.blobBinding?.sha256?.toLowerCase() === address
  return (
    (await client.findBy()).find(holds) ??
    (await client.findBy({ includeDeprecated: true })).find(holds)
  )
}

export function getExplicitRegistryMetadata(
  modelSrc: unknown
): ExplicitRegistryMetadata | undefined {
  const parsed = modelDescriptorSchema.safeParse(modelSrc)
  if (!parsed.success || !parsed.data.src.startsWith('registry://')) {
    return undefined
  }

  const metadata: ExplicitRegistryMetadata = {}
  if (typeof parsed.data.expectedSize === 'number') {
    metadata.expectedSize = parsed.data.expectedSize
  }
  if (typeof parsed.data.sha256Checksum === 'string') {
    metadata.sha256Checksum = parsed.data.sha256Checksum
  }

  return metadata.expectedSize !== undefined || metadata.sha256Checksum !== undefined
    ? metadata
    : undefined
}

export function resolveRegistryDownloadMetadata(
  modelMetadata: RegistryItem | undefined,
  explicitMetadata: ExplicitRegistryMetadata | undefined,
  expectedChecksum: string | undefined
) {
  return {
    expectedSize: modelMetadata?.expectedSize ?? explicitMetadata?.expectedSize ?? 0,
    checksum:
      modelMetadata?.sha256Checksum ?? expectedChecksum ?? explicitMetadata?.sha256Checksum ?? ''
  }
}
