/** A list of the package as a table: a row for each item, and a column for each field. */
import { wordsOf } from '../reference/names'
import { textOf } from '../reference/text'
import type { Surface } from '../surface/ir'
import { cell, escaped, table, valueOf } from './text'

/** A name of the code as a title: `addonPackage`, "Addon package". */
const titleOf = (name: string): string => wordsOf(name).join(' ').replace(/^./, (first) => first.toUpperCase())

export function listPart(surface: Surface): string {
  const items = surface.symbols.map(({ type }) => (type?.kind === 'object' ? type.fields : []))
  const columns = [...new Map(items.flat().map((field) => [field.name, field])).values()]
  const described = columns.flatMap(({ name, description }) => (description ? [`- **${titleOf(name)}:** ${escaped(textOf(description)?.replace(/\s*\n\s*/g, ' ') ?? '')}`] : []))
  const rows = items.map((fields) => columns.map(({ name }) => cell(escaped(fields.flatMap((field) => (field.name === name ? [valueOf(field.type)] : []))[0] ?? '—'))))
  return [...(described.length > 0 ? [described.join('\n')] : []), table(columns.map(({ name }) => titleOf(name)), rows)].join('\n\n')
}
