/**
 * The options of a type as Markdown: a table of them, and then a section for
 * each one. The types are written as in TypeScript, and an object is described
 * after the first option that has it.
 */
import type { Expr } from '../reference/doc'
import { expr as write } from '../reference/languages/typescript'
import { shown } from '../reference/names'
import { conflictOf, deprecationOf, firstSentence, textOf } from '../reference/text'
import { indexOf } from '../surface/ids'
import type { Field, Surface, SurfaceSymbol, TypeNode } from '../surface/ir'
import { cell, code, escaped, separated, table } from './text'

/** The pages that describe the values of a choice, by each value. */
export type ChoicePages = ReadonlyMap<string, { title: string; href: string }>

export interface Anchor {
  id: string
  /** Whether the heading has to say it, because its text gives another one. */
  written: boolean
}

export interface Context {
  /** The level of the first headings. */
  depth: number
  /** The anchor of a heading, in the order in which they are written. */
  anchor: (heading: string) => Anchor
  /** For each choice with pages of its own. */
  choices: readonly ChoicePages[]
}

export interface Part {
  text: string
  /** What the code does not describe. */
  undescribed: string[]
  /** What the description says and the type does not accept. */
  conflicts: string[]
}

type ObjectType = Extract<TypeNode, { kind: 'object' }>

const MARKS = 6

export function optionsPart(surface: Surface, root: SurfaceSymbol, { depth, anchor, choices }: Context): Part {
  const index = indexOf(surface)
  const undescribed: string[] = []
  const conflicts: string[] = []
  const heading = (name: string, level: number, { id, written }: Anchor) => `${'#'.repeat(Math.min(level, MARKS))} ${code(name)}${written ? ` [#${id}]` : ''}`

  const objectOf = (symbol: SurfaceSymbol | undefined): ObjectType | undefined => (symbol?.type?.kind === 'object' ? symbol.type : undefined)
  /** Whether a section describes the type of a name. Any other is written in its place. */
  const hasSection = (id: string, seen = new Set<string>()): boolean => {
    const type = index.get(id)?.type
    if (!type || seen.has(id)) return true
    return objectOf(index.get(id)) !== undefined || named(type, new Set([...seen, id])).includes(id)
  }

  function exprOf(type: TypeNode): Expr {
    switch (type.kind) {
      case 'primitive':
        return { kind: 'primitive', name: type.name }
      case 'literal':
        return { kind: 'literal', value: type.value }
      case 'array':
        return { kind: 'array', items: exprOf(type.items) }
      case 'tuple':
        return { kind: 'tuple', items: type.items.map(exprOf) }
      case 'union':
        return { kind: 'union', of: type.of.map(exprOf) }
      case 'external':
        return { kind: 'external', name: type.name, ...(type.args && { args: type.args.map(exprOf) }) }
      case 'opaque':
        return { kind: 'opaque', text: type.text }
      case 'function':
        return { kind: 'external', name: 'Function' }
      case 'ref': {
        const symbol = index.get(type.id)
        return symbol?.type && !hasSection(type.id) ? exprOf(symbol.type) : { kind: 'named', name: shown(symbol?.name ?? type.id.replace(/^.*:/, '')) }
      }
      case 'object': {
        const map: Expr[] = type.index ? [{ kind: 'map', key: exprOf(type.index.key), value: exprOf(type.index.value) }] : []
        const own: Expr[] = type.fields.length > 0 ? [{ kind: 'external', name: 'object' }] : []
        const all = [...(type.also ?? []).map(exprOf), ...own, ...map]
        return all.length === 1 ? all[0] : all.length === 0 ? { kind: 'external', name: 'object' } : { kind: 'all', of: all }
      }
    }
  }

  /** The names inside a type that have a section, in order. */
  function named(type: TypeNode, seen = new Set<string>()): string[] {
    if (type.kind === 'ref') {
      if (seen.has(type.id)) return [type.id]
      const target = index.get(type.id)?.type
      if (!target) return []
      return target.kind === 'object' ? [type.id] : named(target, new Set([...seen, type.id]))
    }
    if (type.kind === 'array') return named(type.items, seen)
    if (type.kind === 'tuple') return type.items.flatMap((item) => named(item, seen))
    if (type.kind === 'union') return type.of.flatMap((item) => named(item, seen))
    if (type.kind === 'external') return (type.args ?? []).flatMap((item) => named(item, seen))
    if (type.kind === 'object') return [...(type.also ?? []), ...(type.index ? [type.index.value] : [])].flatMap((item) => named(item, seen))
    return []
  }

  /** The fields written inside a type with no name, each one with its path. */
  function inside(type: TypeNode, at: string): { path: string; field: Field }[] {
    if (type.kind === 'object') {
      return [
        ...type.fields.flatMap((field) => [{ path: `${at}${field.name}`, field }, ...inside(field.type, `${at}${field.name}.`)]),
        ...(type.also ?? []).flatMap((item) => inside(item, at)),
        ...(type.index ? inside(type.index.value, `${at}*.`) : []),
      ]
    }
    if (type.kind === 'array') return inside(type.items, `${at.replace(/\.$/, '')}[].`)
    if (type.kind === 'union' || type.kind === 'tuple') return (type.kind === 'union' ? type.of : type.items).flatMap((item) => inside(item, at))
    if (type.kind === 'ref' && !hasSection(type.id)) return inside(index.get(type.id)?.type as TypeNode, at)
    return []
  }

  // The sections are known before any text, because a table links to them.

  /** The pages of a choice, when the fields of an object are its values. */
  const pagesOf = (type: ObjectType): ChoicePages | undefined => (type.fields.length > 1 ? choices.find((pages) => type.fields.every(({ name }) => pages.has(name))) : undefined)

  const fields = objectOf(root)?.fields
  if (!fields) throw new Error(`${root.name} is not a type with fields`)
  const anchors = new Map<string, Anchor>()
  const plan = fields.map((field) => {
    const own = anchor(field.name)
    const types: string[] = []
    const visit = (type: TypeNode): void => {
      const found = [...named(type), ...inside(type, '').flatMap(({ field: item }) => named(item.type))]
      for (const id of found) {
        const target = objectOf(index.get(id))
        if (anchors.has(id) || !target) continue
        anchors.set(id, anchor(shown(index.get(id)?.name ?? '')))
        types.push(id)
        if (!pagesOf(target)) target.fields.forEach((item) => visit(item.type))
      }
    }
    visit(field.type)
    return { field, own, types }
  })

  // Texts

  const typeCell = (type: TypeNode): string => {
    const text = code(write(exprOf(type)))
    const links = [...new Set(named(type))].filter((id) => anchors.has(id))
    if (links.length === 1) return `[${text}](#${anchors.get(links[0])?.id})`
    return `${text}${links.length > 0 ? ` (${links.map((id) => `[${code(shown(index.get(id)?.name ?? ''))}](#${anchors.get(id)?.id})`).join(', ')})` : ''}`
  }

  const describe = (field: Field, path: string): string => {
    const text = textOf(field.description)
    const deprecated = field.deprecated && `**Deprecated.** ${escaped(deprecationOf(field.deprecated).message)}`.trim()
    const conflict = conflictOf(field)
    if (!text && !deprecated) undescribed.push(path)
    if (conflict) conflicts.push(`${path}: ${conflict}`)
    return [deprecated, text && separated(escaped(text))].filter(Boolean).join('\n\n')
  }

  const fieldTable = (list: readonly { path: string; field: Field }[], owner: string): string => {
    const defaults = list.some(({ field }) => field.default !== undefined)
    const rows = new Map<string, string[]>()
    for (const { path, field } of list) {
      const row = [code(path), typeCell(field.type), field.optional ? 'No' : 'Yes', ...(defaults ? [field.default === undefined ? '—' : code(field.default)] : []), describe(field, `${owner}${path.startsWith('[') ? '' : '.'}${path}`)].map(cell)
      // A union can have the same field in several of its parts.
      rows.set(row.join('|'), row)
    }
    return table(['Field', 'Type', 'Required', ...(defaults ? ['Default'] : []), 'Description'], [...rows.values()])
  }

  const typeSection = (id: string): string[] => {
    const symbol = index.get(id) as SurfaceSymbol
    const type = objectOf(symbol) as ObjectType
    const name = shown(symbol.name)
    const text = textOf(symbol.description)
    const pages = pagesOf(type)
    const head = [heading(name, depth + 1, anchors.get(id) as Anchor), ...(text ? [separated(escaped(text))] : [])]
    if (pages) {
      const byPage = new Map<string, { title: string; names: string[] }>()
      for (const field of type.fields) {
        const { href, title } = pages.get(field.name) as { title: string; href: string }
        byPage.set(href, { title, names: [...(byPage.get(href)?.names ?? []), field.name] })
      }
      return [...head, table(['Field', 'Options'], [...byPage].map(([href, { title, names }]) => [names.map(code).join(', '), `[${escaped(title)}](${href})`].map(cell)))]
    }
    const own = inside(type, '')
    const any = exprOf({ ...type, fields: [] })
    return [...head, ...(own.length > 0 ? [fieldTable(own, name)] : []), ...(type.index ? [`Any other field: ${code(write(any))}.`] : [])]
  }

  const sections = plan.flatMap(({ field, own, types }) => {
    const nested = inside(field.type, '')
    return [
      heading(field.name, depth, own),
      `Type: ${typeCell(field.type)}. ${field.optional ? 'Optional' : 'Required'}.${field.default === undefined ? '' : ` Default: ${code(field.default)}.`}`,
      describe(field, field.name),
      ...(nested.length > 0 ? [fieldTable(nested, field.name)] : []),
      ...types.flatMap(typeSection),
    ].filter(Boolean)
  })
  const summary = table(
    ['Option', 'Type', 'Description'],
    plan.map(({ field, own }) => [`[${code(field.name)}](#${own.id})`, typeCell(field.type), escaped(firstSentence(textOf(field.description)?.split(/\n\s*(?:[-*]|\d+\.)\s/)[0]) ?? (field.deprecated ? 'Deprecated.' : ''))].map(cell)),
  )
  return { text: [summary, ...sections].join('\n\n'), undescribed, conflicts }
}
