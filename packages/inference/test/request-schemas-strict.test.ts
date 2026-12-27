import test from 'brittle'
import type { z } from 'zod'
import { requestSchema } from '@/schemas/common'
import { modelDescriptorSchema } from '@/schemas/model-src-utils'
import * as registryModels from '@/models/registry/models'

// Every object a request is parsed with rejects unknown keys, or is declared
// open with an explicit catchall, as JSON Schema tool parameters are. An object
// left at zod's default strips unknown keys, so a misspelled or removed key
// would vanish from the request instead of failing validation.

type AnySchema = z.ZodType & {
  def: {
    type: string
    shape?: Record<string, AnySchema>
    catchall?: AnySchema
    options?: AnySchema[]
    element?: AnySchema
    valueType?: AnySchema
    innerType?: AnySchema
    in?: AnySchema
    out?: AnySchema
    left?: AnySchema
    right?: AnySchema
    getter?: () => AnySchema
  }
}

function strippingObjects(root: AnySchema): string[] {
  const seen = new Set<AnySchema>()
  const found: string[] = []

  function walk(schema: AnySchema | undefined, path: string): void {
    if (!schema || seen.has(schema)) return
    seen.add(schema)
    const { def } = schema
    switch (def.type) {
      case 'object':
        if (!def.catchall) found.push(`${path} {${Object.keys(def.shape ?? {}).join(', ')}}`)
        for (const [key, value] of Object.entries(def.shape ?? {})) walk(value, `${path}.${key}`)
        walk(def.catchall, `${path}.*`)
        return
      case 'union':
        def.options?.forEach((option, i) => walk(option, `${path}|${i}`))
        return
      case 'intersection':
        walk(def.left, path)
        walk(def.right, path)
        return
      case 'array':
        walk(def.element, `${path}[]`)
        return
      case 'record':
        walk(def.valueType, `${path}{}`)
        return
      case 'pipe':
        walk(def.in, path)
        walk(def.out, path)
        return
      case 'lazy':
        walk(def.getter?.(), path)
        return
      default:
        walk(def.innerType, path)
    }
  }

  walk(root, 'request')
  return found
}

test('no request object strips unknown keys', (t) => {
  const stripping = strippingObjects(requestSchema as unknown as AnySchema)
  t.alike(stripping, [], stripping.join('\n'))
})

// Callers pass a model constant wherever a model source goes, so the strict
// descriptor declares every field a constant carries.
test('every model constant is a valid model source', (t) => {
  const exported: [string, unknown][] = Object.entries(registryModels)
  const constants = exported.filter(
    ([, value]) =>
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      typeof (value as { src?: unknown }).src === 'string'
  )
  t.ok(constants.length > 0, 'the registry exports model constants')
  const rejected = constants
    .filter(([, constant]) => !modelDescriptorSchema.safeParse(constant).success)
    .map(([name]) => name)
  t.alike(rejected, [], rejected.join(', '))
})
