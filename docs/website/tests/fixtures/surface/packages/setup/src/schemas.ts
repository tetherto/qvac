import { z } from 'zod'

const deviceSchema = z.enum(['cpu', 'gpu']).default('gpu').describe('Where it runs.')

const limitsShape = {
  /** The most items. */
  items: z.number().optional(),
  /** Seconds to wait. */
  wait: z.number().optional(),
}

const onSchema = z.object({
  /** The system to match. */
  system: deviceSchema,
})

export const configSchema = z
  .object({
    /**
     * Where the files are.
     * - a folder
     * - a disk
     *
     * @example
     * { "folder": "/tmp" }
     */
    folder: z.string().optional(),
    /** The comment of the level. */
    level: z.number().default(1).describe('The level of the schema.'),
    // For who reads the code.
    hidden: z.string().optional(),
    limits: z.object(limitsShape).optional(),
    /** What to change, in order. */
    rules: z.array(
      z.object({
        on: onSchema,
        /** What it sets. */
        set: z.record(
          z.string(),
          z.object({
            /** The size. */
            size: z.number(),
          }),
        ),
      }),
    ).optional(),
    /** @deprecated Use `folder`. */
    dir: z.string().optional(),
  })
  .strict()

export const moreSchema = configSchema.extend({
  level: z.number().optional(),
  limits: z.object(limitsShape).extend({ wait: z.string().optional() }).optional(),
})
