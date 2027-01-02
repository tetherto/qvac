import type { Expr, FieldDoc, SignatureDoc } from '../doc'
import { inCases, nullable, type Language } from '../language'

const NAMES: Readonly<Record<string, string>> = { string: 'String', number: 'Double', integer: 'Int', boolean: 'Bool', void: 'Void', null: 'nil', undefined: 'nil', unknown: 'Any', never: 'Never', object: 'Any' }

function bare(type: Expr): string {
  switch (type.kind) {
    case 'primitive':
      return type.written?.name ?? NAMES[type.name] ?? type.name
    case 'literal':
      return JSON.stringify(type.value)
    case 'named':
      return type.name
    case 'object':
      return 'Any'
    case 'map':
      return `[${expr(type.key)}: ${expr(type.value)}]`
    case 'array':
      return type.written?.name ? `${type.written.name}<${expr(type.items)}>` : `[${expr(type.items)}]`
    case 'tuple':
      return `(${type.items.map(expr).join(', ')})`
    case 'union':
      return type.of.map(expr).join(' | ')
    case 'all':
      return type.of.map(expr).join(' & ')
    case 'function':
      return type.signatures.map((signature) => `(${signature.params.map((item) => expr(item.type)).join(', ')})${signature.async ? ' async' : ''}${signature.throws ? ' throws' : ''} -> ${expr(signature.returns)}`).join(' | ')
    case 'external':
      return type.name === 'string (base64)' ? 'String' : `${type.name}${type.args?.length ? `<${type.args.map(expr).join(', ')}>` : ''}`
    case 'opaque':
      return type.text
  }
}

export function expr(type: Expr): string {
  const { type: own, nullable: none } = nullable(type)
  const cases = own.kind === 'literal' && own.written?.cases ? inCases(own.written.cases.slice(0, -1), own.written.cases.at(-1) as string) : inCases(own.written?.cases, bare(own))
  return none ? `${own.kind === 'union' || own.kind === 'function' ? `(${cases})` : cases}?` : cases
}

const param = (item: FieldDoc) => `${item.by === 'position' ? '_ ' : ''}${item.name}: ${expr(item.type)}${item.default !== undefined ? ` = ${item.default}` : item.optional && !nullable(item.type).nullable ? ' = ...' : item.optional ? ' = nil' : ''}`
const params = ({ params: own }: SignatureDoc) => own.map(param).join(', ')

export const swift: Language = {
  client: 'swift',
  slug: 'swift',
  label: 'Swift',
  fence: 'swift',
  comment: '//',
  inlineObjects: false,
  defaults: true,
  nominal: true,
  imports: (symbols) =>
    // A module is a folder of `Sources`, by the rule of the language.
    [...new Set(symbols.flatMap(({ source }) => /(?:^|\/)Sources\/([^/]+)\//.exec(source?.file ?? '')?.[1] ?? []))].sort().map((name) => `import ${name}`),
  signature: ({ call }, signature) => `${signature.throws ? 'try ' : ''}${signature.async ? 'await ' : ''}${call}(${params(signature)}) -> ${expr(signature.returns)}`,
  type: expr,
  declaration: (type, lines) => {
    const also = (type.also ?? []).map(expr).join(', ')
    if (type.fields) return [`struct ${type.name}${also ? `: ${also}` : ''} {`, ...lines(type.fields, (item) => `var ${param({ ...item, by: undefined })}`), '}']
    if (type.type?.kind === 'union') return [`enum ${type.name} = ${expr(type.type)}`]
    return [`typealias ${type.name} = ${type.type ? expr(type.type) : also || 'Any'}`]
  },
}
