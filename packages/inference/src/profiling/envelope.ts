/**
 * Helpers to inject/extract __profiling metadata in RPC payloads.
 */

import {
  PROFILING_KEY,
  type ProfilingRequestMeta,
  type ProfilingResponseMeta
} from '@/schemas/index'

export function createProfilingMeta(
  profileId: string,
  includeServerBreakdown: boolean,
  includeResourceGauges: boolean
): ProfilingRequestMeta {
  return {
    enabled: true,
    id: profileId,
    includeServer: includeServerBreakdown,
    includeResources: includeResourceGauges
  }
}

export function createProfilingDisabledMeta(): ProfilingRequestMeta {
  return { enabled: false }
}

export function injectProfilingMetaIntoObject(
  obj: Record<string, unknown>,
  meta: ProfilingRequestMeta
): Record<string, unknown> {
  return { ...obj, [PROFILING_KEY]: meta }
}

export function readRequestProfilingMeta(request: object): ProfilingRequestMeta | undefined {
  return (request as Record<string, unknown>)[PROFILING_KEY] as ProfilingRequestMeta | undefined
}

/**
 * Puts per-call profiling meta on a request as a non-enumerable field: no
 * request schema declares it, and a spread of the request does not copy it.
 * Code that builds a new request from this one attaches it again.
 */
export function attachRequestProfilingMeta<T extends object>(
  request: T,
  meta: ProfilingRequestMeta | undefined
): T {
  if (meta !== undefined) {
    Object.defineProperty(request, PROFILING_KEY, {
      value: meta,
      enumerable: false,
      configurable: true
    })
  }
  return request
}

export function extractProfilingMeta(payload: unknown): ProfilingResponseMeta | undefined {
  if (typeof payload === 'object' && payload !== null && PROFILING_KEY in payload) {
    const meta = (payload as Record<string, unknown>)[PROFILING_KEY]
    if (typeof meta === 'object' && meta !== null) {
      return meta as ProfilingResponseMeta
    }
  }
  return undefined
}

export function stripProfilingMeta<T extends object>(payload: T): T {
  if (PROFILING_KEY in payload) {
    const { [PROFILING_KEY]: _unused, ...rest } = payload as Record<string, unknown>
    void _unused
    return rest as T
  }
  return payload
}
