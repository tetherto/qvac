import { z } from 'zod'
import type { AbortController } from 'bare-abort-controller'
import type { ModelProgressUpdate } from '@/schemas/load-model'
import {
  modelSrcInputSchema,
  modelInputToSrcSchema,
  modelInputChecksum,
  MODEL_SOURCE_URI_HINT
} from '@/schemas/model-src-utils'
import { trackedRequestSchema } from '@/schemas/request-base'

const ASSET_SRC_DESCRIPTION = `The asset to download and cache: ${MODEL_SOURCE_URI_HINT}.`

const downloadAssetOptionsBaseSchema = z.object({
  assetSrc: modelSrcInputSchema.describe(ASSET_SRC_DESCRIPTION),
  seed: z.boolean().optional(),
  requireHttpChecksum: z.boolean().optional(),
  requireSecureTransport: z.boolean().optional()
})

export const downloadAssetOptionsSchema = downloadAssetOptionsBaseSchema.transform((data) => ({
  ...data,
  seed: data.seed ?? false
}))

export const downloadAssetOptionsToRequestSchema = downloadAssetOptionsBaseSchema
  .extend({
    onProgress: z.unknown().optional(),
    withProgress: z.boolean().optional(),
    requestId: z.string().min(1).optional()
  })
  .transform((data) => {
    const out: {
      type: 'downloadAsset'
      assetSrc: string
      withProgress: boolean
      seed: boolean
      sha256Checksum?: string
      requestId?: string
      requireHttpChecksum?: boolean
      requireSecureTransport?: boolean
    } = {
      type: 'downloadAsset' as const,
      assetSrc: modelInputToSrcSchema.parse(data.assetSrc),
      withProgress: data.withProgress ?? !!data.onProgress,
      seed: data.seed ?? false
    }
    const sha256Checksum = modelInputChecksum(data.assetSrc)
    if (sha256Checksum !== undefined) out.sha256Checksum = sha256Checksum
    if (data.requestId !== undefined) out.requestId = data.requestId
    if (data.requireHttpChecksum !== undefined) out.requireHttpChecksum = data.requireHttpChecksum
    if (data.requireSecureTransport !== undefined) {
      out.requireSecureTransport = data.requireSecureTransport
    }
    return out
  })

export const downloadAssetRequestSchema = z
  .strictObject({
    type: z.literal('downloadAsset'),
    assetSrc: z.string().describe(ASSET_SRC_DESCRIPTION),
    withProgress: z.boolean().optional(),
    seed: z.boolean().optional(),
    sha256Checksum: z
      .string()
      .optional()
      .describe("The asset descriptor's sha256Checksum, checked against the resolved file."),
    requireHttpChecksum: z
      .boolean()
      .optional()
      .describe(
        'Reject a Hugging Face HTTP download that exposes no usable SHA-256 and has no sha256Checksum instead of downloading it unverified. Overrides the engine config for this call; defaults to the config value (false).'
      ),
    requireSecureTransport: z
      .boolean()
      .optional()
      .describe(
        'Reject plaintext http:// and HTTPS→HTTP downgrades for every HTTP source on this call (loopback exempt); when unset, only Hugging Face transport is hardened. Overrides the engine config for this call; defaults to the config value (false).'
      )
  })
  .extend(trackedRequestSchema.shape)
  .transform((data) => ({
    ...data,
    seed: data.seed ?? false
  }))

export const downloadAssetResponseSchema = z.object({
  type: z.literal('downloadAsset'),
  success: z.boolean(),
  assetId: z.string().optional(),
  error: z.string().optional()
})

const downloadTypes = ['hyperdrive', 'http', 'registry'] as const
export const downloadTypeSchema = z.enum(downloadTypes)
export const sourceTypeSchema = z.enum([...downloadTypes, 'filesystem'])

export const downloadMetadataSchema = z.object({
  key: z.string(),
  startTime: z.number(),
  type: downloadTypeSchema
})

export const hyperdriveDownloadMetadataSchema = downloadMetadataSchema.extend({
  type: z.literal('hyperdrive'),
  hyperdriveKey: z.string(),
  modelFileName: z.string()
})

export const httpDownloadMetadataSchema = downloadMetadataSchema.extend({
  type: z.literal('http'),
  url: z.url(),
  modelPath: z.string()
})

export const registryDownloadMetadataSchema = downloadMetadataSchema.extend({
  type: z.literal('registry'),
  registryPath: z.string()
})

export type DownloadAssetOptions = z.input<typeof downloadAssetOptionsSchema> & {
  onProgress?: (progress: ModelProgressUpdate) => void
}
export type DownloadAssetRequest = z.infer<typeof downloadAssetRequestSchema>
export type DownloadAssetResponse = z.infer<typeof downloadAssetResponseSchema>
export type DownloadType = z.infer<typeof downloadTypeSchema>
export type SourceType = z.infer<typeof sourceTypeSchema>
export type BaseDownloadEntry = z.infer<typeof downloadMetadataSchema> & {
  promise: Promise<string>
  abortController: AbortController
  onProgress?: (progress: ModelProgressUpdate) => void
}
export type HyperdriveDownloadEntry = BaseDownloadEntry &
  z.infer<typeof hyperdriveDownloadMetadataSchema>
export type HttpDownloadEntry = BaseDownloadEntry & z.infer<typeof httpDownloadMetadataSchema>
export type RegistryDownloadEntry = BaseDownloadEntry &
  z.infer<typeof registryDownloadMetadataSchema>
export type DownloadEntry = HyperdriveDownloadEntry | HttpDownloadEntry | RegistryDownloadEntry
