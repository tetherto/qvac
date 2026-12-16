import { z } from 'zod'
import { sessionScopedRequestSchema, trackedRequestSchema } from '@/schemas/request-base'

const topicSchema = z.string().trim().min(1).max(256)
export const startRpcServerOptionsSchema = z.strictObject({
  host: z.string().min(1).optional().describe('IPv4 bind address. Defaults to 127.0.0.1.'),
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .optional()
    .describe('TCP port. Omit to let the native server bind a free port.'),
  device: z
    .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
    .optional()
    .describe('Native server devices, in caller order.'),
  cache: z.boolean().optional().describe('Enable the native RPC tensor cache.'),
  threads: z.number().int().positive().optional().describe('Native server thread count.'),
  expectRdma: z
    .boolean()
    .optional()
    .describe(
      'Require runtime RDMA availability. On Linux, this needs a capable native backend, libibverbs, an RDMA device, and GGML_RPC_NO_RDMA unset. Reject before startup if unavailable.'
    ),
  allowNonLoopbackHost: z
    .boolean()
    .optional()
    .describe(
      'Explicitly allow a non-loopback bind on a trusted private network. This does not authenticate clients.'
    ),
  discoveryTopic: topicSchema
    .optional()
    .describe(
      'Opt in to advertising a ready private IPv4 endpoint under this shared topic. The topic does not authenticate peers.'
    )
})
export const rpcServerInfoSchema = z.object({
  serverId: z.string().min(1),
  url: z.string().min(1),
  rdmaCapable: z
    .boolean()
    .describe(
      'Whether the server will try RDMA. On Linux, this requires a capable native backend, libibverbs, an RDMA device, and GGML_RPC_NO_RDMA unset. Each connection can still fall back to TCP.'
    )
})
export const startRpcServerRequestSchema = startRpcServerOptionsSchema
  .extend({
    type: z.literal('startRpcServer')
  })
  .extend(trackedRequestSchema.shape)
export const startRpcServerResponseSchema = rpcServerInfoSchema.extend({
  type: z.literal('startRpcServer')
})
export const stopRpcServerOptionsSchema = z.strictObject({ serverId: z.string().min(1) })
export const stopRpcServerRequestSchema = stopRpcServerOptionsSchema
  .extend({
    type: z.literal('stopRpcServer')
  })
  .extend(sessionScopedRequestSchema.shape)
export const stopRpcServerResponseSchema = z.object({ type: z.literal('stopRpcServer') })
export const discoverRpcServersOptionsSchema = z.strictObject({
  topic: topicSchema.describe(
    'Shared discovery topic. Only use with trusted private-network participants.'
  ),
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(30000)
    .optional()
    .describe(
      'Search budget in milliseconds, including TCP probes. Defaults to 5000, at most 30000.'
    )
})
export const rpcDeviceSchema = z.object({
  index: z.number().int().nonnegative().describe('Zero-based device index within this endpoint.'),
  freeMemory: z
    .number()
    .int()
    .nonnegative()
    .describe('Available device memory in bytes at discovery time.'),
  totalMemory: z.number().int().nonnegative().describe('Total device memory in bytes.')
})
export const rpcServerCandidateSchema = z.object({
  url: z.string().min(1),
  rdmaAvailable: z
    .boolean()
    .describe(
      'Server advertised RDMA availability for this endpoint at discovery time. Actual transport depends on client support and negotiation.'
    ),
  devices: z.array(rpcDeviceSchema).describe('Native served devices in endpoint enumeration order.')
})
export type RpcDevice = z.infer<typeof rpcDeviceSchema>
export const discoverRpcServersRequestSchema = discoverRpcServersOptionsSchema
  .extend({
    type: z.literal('discoverRpcServers')
  })
  .extend(trackedRequestSchema.shape)
export const discoverRpcServersResponseSchema = z.object({
  type: z.literal('discoverRpcServers'),
  servers: z.array(rpcServerCandidateSchema)
})
export type StartRpcServerOptions = z.infer<typeof startRpcServerOptionsSchema>
export type RpcServerInfo = z.infer<typeof rpcServerInfoSchema>
export type StopRpcServerOptions = z.infer<typeof stopRpcServerOptionsSchema>
export type DiscoverRpcServersOptions = z.infer<typeof discoverRpcServersOptionsSchema>
export type RpcServerCandidate = z.infer<typeof rpcServerCandidateSchema>
export type StartRpcServerRequest = z.infer<typeof startRpcServerRequestSchema>
export type StopRpcServerRequest = z.infer<typeof stopRpcServerRequestSchema>
export type DiscoverRpcServersRequest = z.infer<typeof discoverRpcServersRequestSchema>

/** Native handles remain private to the engine; callers receive an owned server ID. */
export interface RpcServerHandle {
  host: string
  port: number
  url: string
  rdmaCapable: boolean
  stop(): Promise<void>
}

/** A model-independent serving capability registered in the Bare engine. */
export interface RpcServerProvider {
  start(options: Omit<StartRpcServerOptions, 'discoveryTopic'>): Promise<RpcServerHandle>
}
