/** The adapters, by the name that an entry of `surface` uses. */
import type { Adapter } from './adapter'
import { commander } from './commander'
import { jsonSchema } from './json-schema'
import { kotlin } from './kotlin'
import { openapi } from './openapi'
import { python } from './python'
import { records } from './records'
import { swift } from './swift'
import { typescript } from './typescript'

export const ADAPTERS: Readonly<Record<string, Adapter>> = {
  commander,
  'json-schema': jsonSchema,
  kotlin,
  openapi,
  python,
  records,
  swift,
  typescript,
}
