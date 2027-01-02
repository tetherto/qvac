import type { Expr, FieldDoc, SignatureDoc } from '../doc'
import { nullable, type Language } from '../language'

const NAMES: Readonly<Record<string, string>> = { string: 'str', number: 'float', integer: 'int', boolean: 'bool', null: 'None', undefined: 'None', void: 'None', unknown: 'Any', object: 'object', never: 'Never' }
const literal = (value: unknown) => (value === true ? 'True' : value === false ? 'False' : value === null ? 'None' : JSON.stringify(value))

export function expr(type: Expr): string {
  switch (type.kind) {
    case 'primitive':
      return type.written?.name ?? NAMES[type.name] ?? type.name
    case 'literal':
      return type.value === null ? 'None' : `Literal[${literal(type.value)}]`
    case 'named':
      return type.name
    case 'object':
      return 'dict[str, Any]'
    case 'map':
      return `dict[${expr(type.key)}, ${expr(type.value)}]`
    case 'array':
      return `${type.written?.name ?? 'list'}[${expr(type.items)}]`
    case 'tuple':
      return `tuple[${type.items.map(expr).join(', ')}]`
    case 'union': {
      const values = type.of.filter((part) => part.kind === 'literal' && part.value !== null)
      const others = type.of.filter((part) => !values.includes(part)).map(expr)
      return [...(values.length > 0 ? [`Literal[${values.map((part) => literal(part.kind === 'literal' && part.value)).join(', ')}]`] : []), ...new Set(others)].join(' | ')
    }
    case 'all':
      return type.of.map(expr).join(' & ')
    case 'function':
      return type.signatures.map(({ params, returns }) => `Callable[[${params.map((item) => expr(item.type)).join(', ')}], ${expr(returns)}]`).join(' | ')
    case 'external':
      return type.name === 'string (base64)' ? 'str  # base64' : `${type.name}${type.args?.length ? `[${type.args.map(expr).join(', ')}]` : ''}`
    case 'opaque':
      return type.text
  }
}

// What a comment says cannot be inside a type.
const clean = (type: Expr) => expr(type).replace(/ {2}# base64/g, '')
const param = (item: FieldDoc) => `${item.name}: ${clean(item.type)}${item.default !== undefined ? ` = ${item.default}` : item.optional ? ' = ...' : ''}`

/** The mark of the language for the parameters that go only by name, or only without it. */
function params({ params: own }: SignatureDoc): string {
  const written: string[] = []
  own.forEach((item, at) => {
    if (item.by === 'name' && own[at - 1]?.by !== 'name') written.push('*')
    written.push(param(item))
    if (item.by === 'position' && own[at + 1]?.by !== 'position') written.push('/')
  })
  return written.join(', ')
}

const field = (item: FieldDoc) => {
  const { type, nullable: none } = nullable(item.type)
  return `${item.name}: ${clean(none ? { kind: 'union', of: [type, { kind: 'literal', value: null }] } : type)}${item.default !== undefined ? ` = ${item.default}` : item.optional ? ' = ...' : ''}`
}

export const python: Language = {
  client: 'python',
  slug: 'python',
  label: 'Python',
  fence: 'python',
  comment: '#',
  inlineObjects: false,
  defaults: true,
  nominal: false,
  imports: (symbols, { entry }) => {
    // The path of a module, from the folder of the sources.
    const module = entry.replace(/^.*\/src\//, '').replace(/(\/__init__)?\.py$/, '').split('/').join('.')
    const names = symbols.map(({ call, name, kind }) => (kind === 'method' ? undefined : (call ?? name))).filter((name) => name !== undefined)
    return names.length > 0 ? [`from ${module} import ${[...new Set(names)].join(', ')}`] : []
  },
  signature: ({ call }, signature) => `${signature.async ? 'await ' : ''}${call}(${params(signature)}) -> ${clean(signature.returns)}`,
  type: clean,
  declaration: (type, lines) => {
    const also = (type.also ?? []).filter((item) => item.kind !== 'map').map(expr)
    if (type.fields) return [`class ${type.name}${also.length > 0 ? `(${also.join(', ')})` : ''}:`, ...(type.fields.length > 0 ? lines(type.fields, field) : ['    ...'])]
    return [`${type.name} = ${type.type ? clean(type.type) : also.join(' & ') || 'object'}`]
  },
}
