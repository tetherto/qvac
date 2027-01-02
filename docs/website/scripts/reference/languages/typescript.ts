import type { Expr, FieldDoc, SignatureDoc } from '../doc'
import type { Language } from '../language'

const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name))
const field = ({ name, optional, type }: FieldDoc) => (name.startsWith('...') ? `${name}: ${expr(type)}` : `${key(name)}${optional ? '?' : ''}: ${expr(type)}`)

const params = ({ params: own }: SignatureDoc) => own.map(field).join(', ')
const group = (type: Expr): string => (['union', 'all', 'function'].includes(type.kind) ? `(${expr(type)})` : expr(type))

export function expr(type: Expr): string {
  switch (type.kind) {
    case 'primitive':
      return type.name === 'integer' ? 'number' : type.name
    case 'literal':
      return JSON.stringify(type.value)
    case 'named':
      return type.name
    case 'object':
      return type.fields.length === 0 ? '{}' : `{ ${type.fields.map(field).join('; ')} }`
    case 'map':
      return `Record<${expr(type.key)}, ${expr(type.value)}>`
    case 'array':
      return `${group(type.items)}[]`
    case 'tuple':
      return `[${type.items.map(expr).join(', ')}]`
    case 'union':
      return type.of.map((part) => (part.kind === 'function' ? group(part) : expr(part))).join(' | ')
    case 'all':
      return type.of.map((part) => (part.kind === 'union' || part.kind === 'function' ? group(part) : expr(part))).join(' & ')
    case 'function':
      return type.signatures.map((signature) => `(${params(signature)}) => ${expr(signature.returns)}`).map((text, _, all) => (all.length > 1 ? `(${text})` : text)).join(' & ')
    case 'external':
      return `${type.name}${type.args?.length ? `<${type.args.map(expr).join(', ')}>` : ''}`
    case 'opaque':
      return type.text
  }
}

export const typescript: Language = {
  client: 'js-ts',
  slug: 'typescript',
  label: 'TypeScript',
  fence: 'ts',
  comment: '//',
  inlineObjects: true,
  defaults: false,
  nominal: false,
  imports: (symbols, of) => {
    // A method is called on an object that the reader has already.
    const names = symbols.filter(({ kind }) => kind !== 'method').map(({ name }) => name.replace(/@.*$/, ''))
    return names.length > 0 ? [`import { ${[...new Set(names)].join(', ')} } from ${JSON.stringify(of.package)};`] : []
  },
  signature: ({ call }, signature) => `${call}(${params(signature)}): ${expr(signature.returns)}`,
  type: expr,
  declaration: (type, lines) => {
    const also = (type.also ?? []).map(expr).join(' & ')
    if (type.fields && type.fields.length > 0) return [`type ${type.name} = ${also ? `${also} & ` : ''}{`, ...lines(type.fields, (item) => `${field(item)};`), '};']
    return [`type ${type.name} = ${type.type ? expr(type.type) : also || '{}'};`]
  },
}
