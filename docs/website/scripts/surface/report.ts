/** What a person needs to know about a surface: how big it is, and its gaps. */
import { CALLED, newGaps } from './gaps'
import { indexOf } from './ids'
import { typesOf, walk, type Note, type Source, type Surface, type SurfaceSymbol } from './ir'

export interface Gap {
  id: string
  message: string
  source?: Source
}

export interface Report {
  package: string
  /** The name of the collection, as in `--package`. */
  name: string
  entry: string
  symbols: number
  unresolved: Gap[]
  undescribed: string[]
  /** What is new or changed and has no description. Absent: there is nothing to compare with. */
  gaps?: Gap[]
  /** Functions of a client with no equal in the first entry. `null`: the entry is not linked. */
  unlinked: string[] | null
  notes: Note[]
}

/** Where the unresolved types are: the symbol, and the path of fields to the type. */
function unresolved(symbol: SurfaceSymbol): Gap[] {
  return typesOf(symbol).flatMap((root) => {
    const found: Gap[] = []
    walk(root, (type) => {
      if (type.kind !== 'opaque') return
      found.push({ id: symbol.id, message: `${type.text}: ${type.reason}`, ...(symbol.source && { source: symbol.source }) })
    })
    return found
  })
}

export function report(name: string, surface: Surface, linked: boolean, before?: Pick<Surface, 'symbols'>): Report {
  const index = indexOf(surface)
  const shown = surface.symbols.filter((symbol) => symbol.exported)
  return {
    package: surface.package,
    name,
    entry: surface.entry,
    symbols: shown.length,
    unresolved: [...index.values()].flatMap(unresolved),
    undescribed: shown.filter((symbol) => CALLED.has(symbol.kind) && !symbol.description).map(({ id }) => id),
    ...(before && { gaps: newGaps(before, surface) }),
    unlinked: linked
      ? shown.filter((symbol) => (symbol.kind === 'fn' || symbol.kind === 'method') && !symbol.same).map(({ id }) => id)
      : null,
    notes: surface.notes,
  }
}

const place = (source?: Source) => (source ? ` (${source.file}:${source.line})` : '')

/** Equal lines once, with their count. */
function grouped(lines: readonly string[]): string[] {
  const counts = new Map<string, number>()
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1)
  return [...counts].map(([line, count]) => (count > 1 ? `${line} ×${count}` : line))
}

function sections(item: Report): [string, string[]][] {
  return [
    ['New or changed here, with no description', (item.gaps ?? []).map(({ id, message, source }) => `${id}  ${message}${place(source)}`)],
    ['Not resolved', grouped(item.unresolved.map(({ id, message, source }) => `${id}  ${message}${place(source)}`))],
    ['Not linked', item.unlinked ?? []],
    ['Notes', item.notes.map(({ kind, message, id, source }) => `${kind}: ${id ? `${id} ` : ''}${message}${place(source)}`)],
    ['No description', item.undescribed],
  ]
}

/** How many lines of each list a person sees. The JSON has every one. */
const SHOWN = 25

export function toText(reports: readonly Report[]): string {
  return reports
    .map((item) => {
      const head = `${item.name}/${item.entry}: ${item.symbols} symbols, ${item.unresolved.length} unresolved, ${item.undescribed.length} without description${item.unlinked ? `, ${item.unlinked.length} not linked` : ''}`
      const lists = sections(item).flatMap(([title, lines]) =>
        lines.length === 0
          ? []
          : [`  ${title}:`, ...lines.slice(0, SHOWN).map((line) => `    ${line}`), ...(lines.length > SHOWN ? [`    and ${lines.length - SHOWN} more`] : [])],
      )
      return [head, ...lists].join('\n')
    })
    .join('\n\n')
}

/** The summary of a job of GitHub. */
export function toSummary(reports: readonly Report[]): string {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\r?\n/g, ' ')
  return [
    '## Public surface',
    '',
    '| Entry | Symbols | Unresolved | Without description | Not linked |',
    '| --- | --- | --- | --- | --- |',
    ...reports.map((item) => `| ${item.name}/${item.entry} | ${item.symbols} | ${item.unresolved.length} | ${item.undescribed.length} | ${item.unlinked?.length ?? '—'} |`),
    '',
    ...reports.flatMap((item) =>
      sections(item).flatMap(([title, lines]) =>
        lines.length === 0
          ? []
          : [`<details><summary>${item.name}/${item.entry}: ${title.toLowerCase()} (${lines.length})</summary>`, '', ...lines.map((line) => `- ${escape(line)}`), '', '</details>', ''],
      ),
    ),
  ].join('\n')
}
