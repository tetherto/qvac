/** The choices that a reader makes in a parameter, in the form that they can be split by. */
import { canonical } from '../surface/hash'
import type { Choice, Field, Literal, TypeNode } from '../surface/ir'
import { plain } from './names'

/**
 * A choice that the surface does not say, because one of the forms has nothing
 * that selects it: every other one has the same field with a value of its own.
 */
function derived(type: TypeNode): TypeNode {
  if (type.kind !== 'union' || type.choice || type.written) return type
  const of = type.of.flatMap((part) => (part.kind === 'union' && !part.written ? part.of : [part]))
  const objects = of.flatMap((part) => (part.kind === 'object' && !part.also && (!part.index || part.fields.length === 0) ? [part] : []))
  if (objects.length !== of.length || of.length < 3) return type
  const valuesOf = (part: (typeof objects)[number], name: string): Literal[] => {
    const own = part.fields.find((field) => field.name === name)?.type
    return (own?.kind === 'union' ? own.of : own ? [own] : []).flatMap((item) => (item.kind === 'literal' && item.value !== null ? [item.value] : []))
  }
  for (const { name } of objects.flatMap(({ fields }) => fields)) {
    const values = objects.map((part) => valuesOf(part, name))
    const all = values.flat()
    if (values.filter((own) => own.length === 0).length <= 1 && new Set(all).size === all.length && all.length >= 2) return { kind: 'union', of, choice: { by: name, values } }
  }
  return type
}

type Chosen = Extract<TypeNode, { kind: 'union' }> & { choice: Choice }

export const isChoice = (type: TypeNode): type is Chosen => type.kind === 'union' && type.choice !== undefined

/** One choice, equal in every language: the name of the value, and of what selects it. */
export const choiceKey = (name: string, by: string): string => `${plain(name)} by ${plain(by)}`

/**
 * A choice between objects that differ in one field, and in what selects them,
 * is a choice of that field: nineteen objects with one `config` each are one
 * object, with nineteen forms of `config`.
 */
export function lifted(given: TypeNode): TypeNode {
  const type = derived(given)
  if (!isChoice(type)) return type
  const { by, values } = type.choice
  const objects = type.of.flatMap((part) => (part.kind === 'object' && !part.also && !part.index ? [part] : []))
  if (objects.length !== type.of.length) return type
  const named = (fields: readonly Field[], name: string) => fields.find((field) => field.name === name)
  const first = objects[0].fields
  if (!named(first, by) || objects.some(({ fields }) => fields.length !== first.length || first.some(({ name }) => !named(fields, name)))) return type
  // A field that one form requires and another does not is still the same field.
  const varying = first.filter(({ name }) => name !== by && new Set(objects.map(({ fields }) => canonical(named(fields, name)?.type))).size > 1)
  if (varying.length !== 1) return type
  const [{ name: own }] = varying
  const forms = objects.map(({ fields }) => named(fields, own) as Field)
  const literals = [...new Set(values.flat())].map((value): TypeNode => ({ kind: 'literal', value }))
  return {
    kind: 'object',
    ...(type.written && { written: type.written }),
    fields: first.map((field) => {
      if (field.name === by) return { ...field, type: literals.length === 1 ? literals[0] : { kind: 'union', of: literals }, optional: objects.every(({ fields }) => named(fields, by)?.optional) }
      if (field.name !== own) return { ...field, optional: objects.some(({ fields }) => named(fields, field.name)?.optional) }
      const { description, default: value, ...rest } = field
      const same = <T>(items: readonly T[]) => items.every((item) => item === items[0])
      return {
        ...rest,
        optional: forms.some(({ optional }) => optional),
        ...(description && same(forms.map((form) => form.description)) && { description }),
        ...(value && same(forms.map((form) => form.default)) && { default: value }),
        type: { kind: 'union', of: forms.map((form) => form.type), choice: { by, values } },
      }
    }),
  }
}

/** The part of a value, in a list of parts: a language can have other names for it. */
export const partWith = (parts: readonly { values: readonly Literal[] }[], values: readonly Literal[]): number =>
  parts.findIndex((part) => part.values.some((value) => values.includes(value)))
