/**
 * The shape of the files of the docs contract, under `docs/website/contract/`.
 *
 * The contract is data: these schemas say how a field, a rule and a page type
 * are written, and never which ones exist.
 */
import { z } from 'zod'

const text = z.string().trim().min(1)

/**
 * Compares one field: `{ inference: true }` equal to a value,
 * `{ interfaces: api }` a list that has it, `{ package: present }` declared,
 * `{ clients: several }` a list with two or more.
 */
export const conditionSchema = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .refine((condition) => Object.keys(condition).length === 1, 'a condition compares exactly one field')

export type Condition = z.infer<typeof conditionSchema>

export const PRESENT = 'present'
export const SEVERAL = 'several'

export type Values = Readonly<Record<string, unknown>>

/** Whether a condition holds for the declared values. */
export function holds(condition: Condition, values: Values): boolean {
  const [[field, expected]] = Object.entries(condition)
  const actual = values[field]
  if (actual === undefined || actual === null) return false
  if (expected === PRESENT) return true
  if (expected === SEVERAL) return Array.isArray(actual) && actual.length > 1
  return Array.isArray(actual) ? actual.includes(expected) : actual === expected
}

export interface Field {
  description: string
  /** `objects` is a list of objects, described in `fields`. `map` is names with a text. */
  type: 'text' | 'number' | 'boolean' | 'list' | 'one-of' | 'condition' | 'objects' | 'map'
  /** The accepted values, each one with its description. */
  values?: Record<string, string>
  /** Where the accepted values are, when they are not written here. */
  'values-from'?: string
  required: boolean
  default?: string | number | boolean
  when?: Condition
  /** The fields of each object of the list. */
  fields?: Record<string, Field>
}

const fieldSchema: z.ZodType<Field> = z
  .object({
    description: text,
    type: z.enum(['text', 'number', 'boolean', 'list', 'one-of', 'condition', 'objects', 'map']),
    values: z.record(z.string(), text).optional(),
    'values-from': text.optional(),
    required: z.boolean(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    when: conditionSchema.optional(),
    fields: z.lazy(() => z.record(z.string(), fieldSchema)).optional(),
  })
  .strict()
  .refine((field) => (field.type === 'objects') === Boolean(field.fields), 'only a field of type objects has `fields`, and it needs them')
  .refine(
    (field) => field.type !== 'one-of' || Boolean(field.values) !== Boolean(field['values-from']),
    'a field of type one-of has either `values` or `values-from`',
  )

const ruleSchema = z
  .object({
    description: text,
    value: z.union([z.number(), z.array(text).min(1)]).optional(),
    level: z.enum(['warning', 'error']),
  })
  .strict()

export type Rule = z.infer<typeof ruleSchema>

export const entitySchema = z
  .object({
    description: text,
    /** Where the values of the fields are. */
    'values-in': text,
    fields: z.record(z.string(), fieldSchema),
    rules: z.record(z.string(), ruleSchema).default({}),
  })
  .strict()

export type Entity = z.infer<typeof entitySchema>

export const sectionSchema = z
  .object({
    heading: text,
    accepts: z.array(text).min(1).optional(),
    required: z.boolean(),
    when: conditionSchema.optional(),
    unless: conditionSchema.optional(),
  })
  .strict()

export const pageTypeSchema = z
  .object({
    description: text,
    /** Whether a collection needs the page, where `when` holds and `unless` does not. */
    required: z.boolean(),
    when: conditionSchema.optional(),
    unless: conditionSchema.optional(),
    /** One page for each value that the collection declares in this field. */
    'one-per': text.optional(),
    /** The page is the entry of a folder that has other pages. */
    'folder-entry': z.boolean().optional(),
    /** The sections repeat inside each entry of the page. */
    'per-entry': z.boolean().optional(),
    /** The page is built from the surface of the package, so no file has it. */
    generated: z.boolean().optional(),
    /** The numbers that the generator of the page follows. */
    limits: z.record(z.string(), z.object({ description: text, value: z.number().int().positive() }).strict()).optional(),
    sections: z.array(sectionSchema).default([]),
    /** Whether the page can have sections that are not listed. */
    'other-sections': z.boolean().default(true),
  })
  .strict()
  .superRefine((pageType, ctx) => {
    if (pageType.limits && !pageType.generated) {
      ctx.addIssue({ code: 'custom', path: ['limits'], message: 'only a page that is `generated` has limits' })
    }
    if (pageType.generated && (pageType.sections.length > 0 || pageType['one-per'])) {
      ctx.addIssue({ code: 'custom', path: ['generated'], message: 'a page that is generated has no `sections` and no `one-per`' })
    }
    const seen = new Set<string>()
    pageType.sections.forEach((section, index) => {
      for (const heading of [section.heading, ...(section.accepts ?? [])]) {
        const key = heading.toLowerCase()
        if (seen.has(key)) {
          ctx.addIssue({ code: 'custom', path: ['sections', index], message: `"${heading}" is listed twice` })
        }
        seen.add(key)
      }
    })
  })

export type PageType = z.infer<typeof pageTypeSchema>
