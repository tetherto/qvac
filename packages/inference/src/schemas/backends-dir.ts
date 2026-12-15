import { z } from 'zod'

/**
 * `backendsDir`, accepted on the ggml engines' model configs and ignored.
 * Every engine loads the backends `@qvac/fabric` locates.
 */
export const ignoredBackendsDirField = z
  .string()
  .optional()
  .describe('Not supported. The value is ignored.')
