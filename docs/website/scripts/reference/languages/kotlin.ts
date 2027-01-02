import type { Expr, FieldDoc, SignatureDoc } from '../doc'
import { inCases, nullable, type Language } from '../language'

const NAMES: Readonly<Record<string, string>> = { string: 'String', number: 'Double', integer: 'Long', boolean: 'Boolean', void: 'Unit', null: 'null', undefined: 'null', unknown: 'Any?', never: 'Nothing', object: 'Any' }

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
      return `Map<${expr(type.key)}, ${expr(type.value)}>`
    case 'array':
      return `${type.written?.name ?? 'List'}<${expr(type.items)}>`
    case 'tuple':
      return `List<${[...new Set(type.items.map(expr))].join(' | ')}>`
    case 'union':
      return type.of.map(expr).join(' | ')
    case 'all':
      return type.of.map(expr).join(' & ')
    case 'function':
      return type.signatures.map((signature) => `${signature.async ? 'suspend ' : ''}(${signature.params.map((item) => expr(item.type)).join(', ')}) -> ${expr(signature.returns)}`).join(' | ')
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

const param = (item: FieldDoc) => `${item.name}: ${expr(item.type)}${item.default !== undefined ? ` = ${item.default}` : item.optional && !nullable(item.type).nullable ? ' = ...' : item.optional ? ' = null' : ''}`
const params = ({ params: own }: SignatureDoc) => own.map(param).join(', ')

export const kotlin: Language = {
  client: 'kotlin',
  slug: 'kotlin',
  label: 'Kotlin',
  fence: 'kotlin',
  comment: '//',
  inlineObjects: false,
  defaults: true,
  nominal: true,
  imports: (symbols) =>
    // The folders of the sources are the ones of the package, by the rule of the language.
    [...new Set(symbols.flatMap(({ source }) => /\/kotlin\/(.+)\/[^/]+\.kt$/.exec(source?.file ?? '')?.[1].split('/').join('.') ?? []))].sort().map((name) => `import ${name}.*`),
  signature: ({ call }, signature) => {
    // The source can leave the type to the compiler: then there is the body, as `fun close() = rpc.close()`.
    const body = signature.returns.kind === 'opaque' ? /\bfun\b.*?( = .+)$/s.exec(signature.returns.text)?.[1] : undefined
    return `${signature.async ? 'suspend ' : ''}${call}(${params(signature)})${body ?? `: ${expr(signature.returns)}`}`
  },
  type: expr,
  declaration: (type, lines) => {
    const also = (type.also ?? []).map(expr).join(', ')
    if (type.fields) return type.fields.length > 0 ? [`class ${type.name}(`, ...lines(type.fields, (item) => `val ${param(item)},`), `)${also ? ` : ${also}` : ''}`] : [`class ${type.name}${also ? ` : ${also}` : ''}`]
    if (type.type?.kind === 'union') return [`sealed ${type.name} = ${expr(type.type)}`]
    return [`typealias ${type.name} = ${type.type ? expr(type.type) : also || 'Any'}`]
  },
}
