import type { QVACModelEntry } from '@qvac/registry-client'

import { getAddonFromEngine, resolveRegistryEngine } from './schemas.ts'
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

/**
 * A registry row whose engine this generator cannot resolve. `schemas.ts`
 * mirrors every engine `@qvac/inference` knows, so this means the mirror is
 * behind; skipping the row would silently drop a model from the catalog.
 */
export class UnknownRegistryEngineError extends Error {
  readonly engine: string
  readonly registryPath: string
  readonly tags: readonly string[]

  constructor(engine: string, registryPath: string, tags: readonly string[]) {
    const tagList = tags.length > 0 ? tags.join(', ') : 'none'
    super(`unknown engine "${engine}" for ${registryPath} (tags: ${tagList})`)
    this.name = 'UnknownRegistryEngineError'
    this.engine = engine
    this.registryPath = registryPath
    this.tags = tags
  }
}

function isDeprecated(model: QVACModelEntry): boolean {
  return (model as QVACModelEntry & RegistryDeprecationFields).deprecated === true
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

/**
 * Turns one registry row into a catalog candidate. Returns null for rows that
 * are not standalone models (Core ML bundle components, and deprecated rows
 * whose engine no longer resolves) and throws `UnknownRegistryEngineError` for an engine `schemas.ts` cannot
 * resolve. Engines that resolve but have no AI SDK endpoint pass through here
 * and leave the catalog at the endpoint filter.
 */
export function processRegistryModel(model: QVACModelEntry): ProcessedModel | null {
  // Core ML bundle and source-package components are not standalone models.
  if (isCoremlBundleComponent(model.path)) return null

  const engine = resolveRegistryEngine(model.engine, model.tags)
  if (!engine) {
    if (isDeprecated(model)) return null
    throw new UnknownRegistryEngineError(model.engine, model.path, model.tags ?? [])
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
