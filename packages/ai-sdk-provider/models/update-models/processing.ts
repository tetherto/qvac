import type { QVACModelEntry } from '@qvac/registry-client'

import { getAddonFromEngine, resolveCanonicalEngine } from './schemas.ts'
import { detectShardedModel } from './shards.ts'
import { isCoremlBundleComponent } from './companions.ts'
import type { ProcessedModel } from './types.ts'

export function toHexString(value: Buffer | string | { data: number[] } | undefined): string {
  if (!value) return ''
  if (Buffer.isBuffer(value)) return value.toString('hex')
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'data' in value) {
    return Buffer.from(value.data).toString('hex')
  }
  return ''
}

export function extractModelName(registryPath: string): string {
  const parts = registryPath.split('/')
  if (parts.length >= 2) {
    return parts[1] || parts[0] || ''
  }
  return (
    registryPath
      .split('/')
      .pop()
      ?.replace(/\.\w+$/, '') || ''
  )
}

interface RegistryDeprecationFields {
  deprecated?: boolean
  deprecatedAt?: string
  replacedBy?: string
  deprecationReason?: string
}

function deprecationFields(model: QVACModelEntry): Partial<ProcessedModel> {
  const entry = model as QVACModelEntry & RegistryDeprecationFields
  if (!entry.deprecated) return {}
  return {
    deprecated: true,
    deprecatedAt: entry.deprecatedAt || '',
    replacedBy: entry.replacedBy || '',
    deprecationReason: entry.deprecationReason || ''
  }
}

export function processRegistryModel(model: QVACModelEntry): ProcessedModel | null {
  // Retired models must not re-enter the catalog under a live engine (the
  // registry client only filters them server-side from 0.6.x on, and the
  // QVACModelEntry type does not declare the field).
  if ((model as QVACModelEntry & { deprecated?: boolean }).deprecated) {
    console.warn(`⚠️  Skipping deprecated model: ${model.path}`)
    return null
  }

  // Core ML bundle and source-package components are not standalone models.
  if (isCoremlBundleComponent(model.path)) return null

  const engine = resolveCanonicalEngine(model.engine)
  if (!engine) {
    console.warn(`⚠️  Skipping model with unknown engine "${model.engine}": ${model.path}`)
    return null
  }

  const filename = model.path.split('/').pop() || model.path
  const blobBinding = model.blobBinding

  const blobCoreKey = toHexString(blobBinding?.coreKey)
  const blobBlockOffset = blobBinding?.blockOffset ?? 0
  const blobBlockLength = blobBinding?.blockLength ?? 0
  const blobByteOffset = blobBinding?.byteOffset ?? 0
  const expectedSize = blobBinding?.byteLength ?? 0
  // The sha256 lives on blobBinding at runtime (per the hyperschema),
  // even though the TS types define it on QVACModelEntry. Try blobBinding first.
  const sha256Checksum =
    (blobBinding as unknown as Record<string, string>)?.['sha256'] || model.sha256 || ''

  const addon = getAddonFromEngine(engine)

  const result: ProcessedModel = {
    registryPath: model.path,
    registrySource: model.source,
    blobCoreKey,
    blobBlockOffset,
    blobBlockLength,
    blobByteOffset,
    modelId: filename,
    addon,
    expectedSize,
    sha256Checksum,
    engine,
    modelName: extractModelName(model.path),
    quantization: model.quantization || '',
    params: model.params || '',
    tags: model.tags || [],
    ...deprecationFields(model)
  }

  const shardDetection = detectShardedModel(filename)
  if (shardDetection.isSharded) {
    result.isShardPart = true
    result.shardInfo = shardDetection
  }

  return result
}
