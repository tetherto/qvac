/** The adapters, by the name that an entry of `surface` uses. */
import type { Adapter } from './adapter'
import { commander } from './commander'
import { jsonSchema } from './json-schema'
import { openapi } from './openapi'
import { typescript } from './typescript'

export const ADAPTERS: Readonly<Record<string, Adapter>> = {
  commander,
  'json-schema': jsonSchema,
  openapi,
  typescript,
}
