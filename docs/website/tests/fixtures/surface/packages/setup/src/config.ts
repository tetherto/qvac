import type { z } from 'zod'
import type { configSchema, moreSchema } from './schemas'

/** The options of the file `setup.config.json`. */
export type SetupConfig = z.input<typeof configSchema>
export type MoreConfig = z.input<typeof moreSchema>
