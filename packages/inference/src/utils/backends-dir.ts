import { getEngineLogger } from '@/logging/index'

/**
 * The model config without `backendsDir`, which is not supported. Logs a
 * warning when the config sets it.
 */
export function withoutBackendsDir(modelConfig: Record<string, unknown>): Record<string, unknown> {
  if (!('backendsDir' in modelConfig)) return modelConfig
  const { backendsDir: _backendsDir, ...rest } = modelConfig
  getEngineLogger().warn('"modelConfig.backendsDir" is not supported and was ignored.')
  return rest
}
