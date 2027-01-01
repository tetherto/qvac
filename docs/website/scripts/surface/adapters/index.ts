/** The adapters, by the name that an entry of `surface` uses. */
import type { Adapter } from './adapter'
import { jsonSchema } from './json-schema'
import { typescript } from './typescript'

export const ADAPTERS: Readonly<Record<string, Adapter>> = {
  'json-schema': jsonSchema,
  typescript,
}
