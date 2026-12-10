import type { QvacManagedOptions } from '@qvac/ai-sdk-provider'
import { findCatalogEntry } from '@qvac/ai-sdk-provider/models'

import { mergeOptions, optionsFromEnv } from './options.js'
import { findProjectionModel } from './projection-model.js'

export interface ManagedServeHostConfig {
  readonly modelId: string
  readonly modelName: string
  readonly ctxSize: number
  readonly reasoningBudget: number
  readonly tools: boolean
  // Constant name of the projection model to load with the chat model, if any.
  readonly projectionModel: string | undefined
  readonly openAICompatTransforms: boolean
  readonly readyTimeoutMs: number
  readonly upstreamTimeoutMs: number
  readonly debug: boolean
  readonly logFile: string | undefined
  readonly serveBinPath: string | undefined
}

function numberFromEnv(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function resolveManagedServeHostConfig(env: NodeJS.ProcessEnv): ManagedServeHostConfig {
  const options = mergeOptions(optionsFromEnv(env))
  const catalogEntry = findCatalogEntry(options.model)
  return {
    modelId: catalogEntry?.id ?? options.model,
    modelName: catalogEntry?.name ?? options.model,
    ctxSize: options.ctxSize,
    reasoningBudget: options.reasoningBudget,
    tools: options.tools,
    // The shim is what keeps an image the serve cannot read out of the request.
    projectionModel:
      options.images && options.shim
        ? findProjectionModel(catalogEntry?.constant ?? options.model)
        : undefined,
    openAICompatTransforms: options.shim,
    readyTimeoutMs: options.readyTimeoutMs,
    upstreamTimeoutMs: numberFromEnv(env['QVAC_UPSTREAM_TIMEOUT_MS'], 300_000),
    debug: options.debug,
    logFile: env['QVAC_HOST_LOG'],
    serveBinPath: options.serveBinPath
  }
}

export function managedServeOptions(config: ManagedServeHostConfig): QvacManagedOptions {
  return {
    mode: 'managed',
    reuse: true,
    closeOnParentExit: true,
    models: [
      {
        name: config.modelId,
        config: {
          ctx_size: config.ctxSize,
          reasoning_budget: config.reasoningBudget,
          tools: config.tools,
          ...(config.projectionModel !== undefined
            ? { projectionModelSrc: config.projectionModel }
            : {})
        },
        default: true
      }
    ],
    serveStartTimeout: config.readyTimeoutMs,
    ...(config.serveBinPath !== undefined ? { serveBinPath: config.serveBinPath } : {})
  }
}
