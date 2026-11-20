import {
  qvacConfigSchema,
  renameLegacyConfigKeys,
  type CamelCaseQvacConfig
} from '@qvac/inference/surface'
import { ConfigValidationFailedError } from '@/utils/errors-client'
import { formatZodError } from '@/utils/zod-error'
import { warnLegacyKey } from '@/utils/legacy-keys'

export type { CamelCaseQvacConfig as QvacConfig }

export function validateConfig(config: unknown): CamelCaseQvacConfig {
  const result = qvacConfigSchema.safeParse(renameLegacyConfigKeys(config, warnLegacyKey))

  if (!result.success) {
    throw new ConfigValidationFailedError(formatZodError(result.error))
  }

  return result.data
}

export function parseJsonConfig(content: string, filePath: string): unknown {
  try {
    return JSON.parse(content)
  } catch {
    throw new ConfigValidationFailedError(`Invalid JSON in config file: ${filePath}`)
  }
}
