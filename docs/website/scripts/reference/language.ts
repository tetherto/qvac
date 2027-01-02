/**
 * What the reference needs to know about a language. To add one: an adapter of
 * the surface that reads it, and one of these.
 */
import type { SurfaceSymbol } from '../surface/ir'
import type { CallableDoc, Expr, FieldDoc, SignatureDoc, TypeDoc } from './doc'

export interface Language {
  /** Its name in the field `clients` of a collection. */
  client: string
  /** Its name in an address: `typescript`. */
  slug: string
  label: string
  /** The name of the language in a block of code. */
  fence: string
  comment: string
  /** Whether a small object is written in its place, with no name. */
  inlineObjects: boolean
  /** The syntax says the default of a value. When it does not, a comment does. */
  defaults: boolean
  /** Two types with the same fields and other names are not the same type. */
  nominal: boolean
  /** The lines that bring some symbols to the code of the reader. */
  imports(symbols: readonly SurfaceSymbol[], of: { package: string; entry: string }): string[]
  signature(callable: Pick<CallableDoc, 'call'>, signature: SignatureDoc): string
  type(type: Expr): string
  /** The declaration of a type. `field` writes its lines, with the comment of each one. */
  declaration(type: TypeDoc, lines: (fields: readonly FieldDoc[], write: (field: FieldDoc, last: boolean) => string) => string[]): string[]
}

/** The last name of a call: `load`. */
export const lastName = (call: string): string => call.split('.').pop() as string

/** A value inside the cases that hold it, the outer one first. */
export const inCases = (cases: readonly string[] | undefined, value: string): string => (cases ?? []).reduceRight((inner, name) => `${name}(${inner})`, value)

export const isNull = (type: Expr): boolean => (type.kind === 'literal' && type.value === null) || (type.kind === 'primitive' && type.name === 'null')

/** A type without its `null`, and whether it had one. */
export function nullable(type: Expr): { type: Expr; nullable: boolean } {
  if (type.kind !== 'union') return { type, nullable: false }
  const of = type.of.filter((part) => !isNull(part) && !(part.kind === 'primitive' && part.name === 'undefined'))
  if (of.length === type.of.length || of.length === 0) return { type, nullable: false }
  return { type: of.length === 1 ? of[0] : { ...type, of }, nullable: true }
}
