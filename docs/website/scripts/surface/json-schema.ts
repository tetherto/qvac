/** JSON Schema, as the types of the surface. Used by every adapter that reads one. */
import { opaque, primitive, union, within, type Choice, type Field, type Literal, type TypeNode, type Written } from './ir'

export type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The values of a literal, or of a union of literals. */
function literals(type: TypeNode): Literal[] {
  if (type.kind === 'literal') return [type.value]
  if (type.kind !== 'union') return []
  const values = type.of.map(literals)
  return values.every((list) => list.length > 0) ? values.flat() : []
}

/** The field whose value tells the parts of a union apart, when there is one. */
export function choiceOf(parts: readonly TypeNode[], resolve: (type: TypeNode) => TypeNode = (type) => type): Choice | undefined {
  const objects = parts.map(resolve)
  if (objects.length < 2 || !objects.every((part) => part.kind === 'object')) return undefined
  for (const { name } of objects[0].fields) {
    const values = objects.map(({ fields }) => {
      const own = fields.find((field) => field.name === name)
      return own ? literals(resolve(own.type)) : []
    })
    const all = values.flat()
    // One part can be for any other value, as the plugins that a reader writes.
    const others = objects.filter(({ fields }, at) => values[at].length === 0 && !fields.some((field) => field.name === name && resolve(field.type).kind === 'primitive'))
    const open = values.filter((list) => list.length === 0).length
    if (others.length === 0 && open <= 1 && all.length > 0 && new Set(all).size === all.length) return { by: name, values }
  }
  return undefined
}

/** The type that a generator writes for a schema, read from what it wrote. */
export interface Generated {
  written?: Written
  field: (name: string) => Generated | undefined
  items: () => Generated | undefined
  values: () => Generated | undefined
  /** One for each part of a union, in order. `undefined`: it is not written as one. */
  parts: (count: number) => { case: string; of?: Generated }[] | undefined
  /** Whether it has a field. `undefined`: it has no list of them. */
  has: (name: string) => boolean | undefined
  /** The two do not say the same. */
  differs: (message: string) => void
}

export interface Options {
  /** The type behind a `$ref`. */
  ref: (pointer: string) => TypeNode
  /** Whether a union can be a choice of the reader. Not in an answer. */
  choices: boolean
}

/** The text that a description does not say: how the value is written. */
function format(schema: Json): TypeNode {
  if (schema.contentEncoding) return { kind: 'external', name: `string (${String(schema.contentEncoding)})` }
  return primitive('string')
}

/** A schema as a type. With `own`, each part has the name that a reader writes. */
export function typeOf(schema: unknown, options: Options, own?: Generated): TypeNode {
  const type = shapeOf(schema, options, own)
  const name = own?.written?.name
  // `null` is a value, the name of a symbol is already in its id, and an optional type has the name of its part.
  if (!name || (type.kind === 'literal' && type.value === null) || (type.kind === 'ref' && type.id.endsWith(`:${name}`))) return type
  if (type.kind === 'union' && type.of.some((part) => part.written?.name === name || (part.kind === 'ref' && part.id.endsWith(`:${name}`)))) return type
  return { ...type, written: { ...type.written, name } }
}

const isNull = (schema: unknown) => isObject(schema) && schema.type === 'null'

/** What is generated for each part of a list. `null` has no case: the type is an optional one. */
function partsOf(list: readonly unknown[], own: Generated | undefined): { case?: string; of?: Generated }[] {
  if (!own) return list.map(() => ({}))
  const full = list.filter((item) => !isNull(item))
  if (full.length === 1 && list.length > 1) return list.map((item) => (isNull(item) ? {} : { of: own }))
  const parts = own.parts(full.length)
  return list.map((item) => (parts && !isNull(item) ? parts[full.indexOf(item)] : {}))
}

function shapeOf(schema: unknown, options: Options, own?: Generated): TypeNode {
  if (schema === true || (isObject(schema) && Object.keys(schema).every((key) => key === 'description' || key === 'title'))) return primitive('unknown')
  if (schema === false) return primitive('never')
  if (!isObject(schema)) return opaque(JSON.stringify(schema) ?? 'undefined', 'not a schema')
  if (isObject(schema.not) && Object.keys(schema.not).length === 0) return primitive('never')
  if (typeof schema.$ref === 'string') return options.ref(schema.$ref)
  if ('const' in schema) return { kind: 'literal', value: schema.const as Literal }
  if (Array.isArray(schema.enum)) {
    const values = schema.enum as Literal[]
    const cases = own?.parts(values.length)
    return union(values.map((value, at) => within({ kind: 'literal', value }, cases && [cases[at].case])))
  }

  const list = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined
  if (list) {
    const common = (of?: Generated) => (isObject(schema.properties) ? typeOf({ ...schema, anyOf: undefined, oneOf: undefined }, options, of) : undefined)
    const forms = partsOf(list, own)
    const shared = common(forms.some((form) => form.case) ? undefined : own)
    const parts = list.map((item, at) => {
      const { case: name, of } = forms[at]
      const part = typeOf(item, options, of)
      const whole = shared?.kind === 'object' && part.kind === 'object' ? { ...merge([(name && common(of)) || shared, part]), ...(part.written && { written: part.written }) } : part
      return within(whole, name ? [name] : undefined)
    })
    // Parts that only say which fields go together add no type.
    if (shared && parts.every((part) => part.kind === 'primitive')) return shared
    return choose(union(parts), options)
  }
  if (Array.isArray(schema.allOf)) {
    const parts = [...(schema.allOf as unknown[]), ...(isObject(schema.properties) ? [{ ...schema, allOf: undefined }] : [])].map((item) => typeOf(item, options, own))
    const objects = parts.filter((part) => part.kind === 'object')
    return objects.length === parts.length ? merge(objects) : parts.length === 1 ? parts[0] : (objects[0] ?? parts[0])
  }

  if (Array.isArray(schema.type)) return union((schema.type as string[]).map((type) => typeOf({ ...schema, type }, options, type === 'null' ? undefined : own)))
  switch (schema.type) {
    case 'string':
      return format(schema)
    case 'integer':
    case 'number':
    case 'boolean':
      return primitive(schema.type)
    case 'null':
      return { kind: 'literal', value: null }
    case 'array':
      if (Array.isArray(schema.prefixItems)) return { kind: 'tuple', items: (schema.prefixItems as unknown[]).map((item) => typeOf(item, options)) }
      return { kind: 'array', items: typeOf(schema.items ?? true, options, own?.items()) }
    case 'object':
    case undefined:
      if (schema.type || schema.properties || schema.additionalProperties !== undefined) return object(schema, options, own)
  }
  return opaque(JSON.stringify(schema).slice(0, 80), 'a schema that says no type')
}

function choose(type: TypeNode, options: Options): TypeNode {
  if (type.kind !== 'union' || type.choice || !options.choices) return type
  const choice = choiceOf(type.of)
  return choice ? { ...type, choice } : type
}

export function field(name: string, schema: unknown, optional: boolean, options: Options, generated?: Generated): Field {
  const own = isObject(schema) ? schema : {}
  const description = typeof own.description === 'string' ? own.description.trim() : ''
  return {
    name,
    type: typeOf(schema, options, generated),
    optional,
    ...('default' in own && { default: JSON.stringify(own.default) }),
    ...(description && { description }),
    ...(own.deprecated === true && { deprecated: { message: description || 'Deprecated.' } }),
  }
}

function object(schema: Json, options: Options, generated?: Generated): TypeNode {
  const required = new Set((schema.required ?? []) as string[])
  const fields = Object.entries((schema.properties ?? {}) as Json).flatMap(([name, own]) => {
    const found = field(name, own, !required.has(name), options, generated?.field(name))
    if (generated?.has(name) !== false) return [found]
    // A field that no value can have is not written in the code of a client.
    if (found.type.kind === 'primitive' && found.type.name === 'never') return []
    generated.differs(`has \`${name}\` in the contract, and \`${generated.written?.name}\` does not`)
    return [found]
  })
  const rest = schema.additionalProperties
  // Without fields, an object that says nothing else accepts any.
  const index = isObject(rest) || rest === true || (rest === undefined && fields.length === 0) ? typeOf(rest ?? true, options, generated?.values()) : undefined
  return { kind: 'object', fields, ...(index && !(fields.length > 0 && isEmpty(rest)) && { index: { key: primitive('string'), value: index } }) }
}

/** `additionalProperties: {}` beside fields only says that others are not an error. */
const isEmpty = (rest: unknown) => rest === true || (isObject(rest) && Object.keys(rest).length === 0)

function merge(parts: readonly TypeNode[]): TypeNode {
  const fields = new Map<string, Field>()
  for (const part of parts) if (part.kind === 'object') for (const own of part.fields) fields.set(own.name, own)
  return { kind: 'object', fields: [...fields.values()] }
}
