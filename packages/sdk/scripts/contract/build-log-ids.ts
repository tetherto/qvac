import { ALL_LOG_ID, LOG_ID } from '@qvac/inference/surface'

/**
 * JSON export of the reserved logging stream ids, under the names the SDK exports them as:
 * `SDK_LOG_ID` for the worker's own logs and `SDK_ALL_LOG_ID` for the stream every log fans
 * into. `sdk-python/scripts/generate.py` and `sdk-kotlin/scripts/generate-contract.py` render
 * them as constants of the same names.
 */
export interface LogIds {
  SDK_LOG_ID: string
  SDK_ALL_LOG_ID: string
}

export function buildLogIds(): LogIds {
  return { SDK_LOG_ID: LOG_ID, SDK_ALL_LOG_ID: ALL_LOG_ID }
}
