/**
 * Links each function of a client to the one of the main entry that does the
 * same: first by the method of the contract that both call, then by the name.
 * When they disagree, nothing is linked, and a person declares the link.
 */
import { SurfaceError } from './adapters/adapter'
import type { Note, SurfaceSymbol } from './ir'

/** The words of a name, in any order: `models.load` and `loadModel` are equal. */
function words(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => (word.length > 3 ? word.replace(/([^s])s$/, '$1') : word))
    .sort()
    .join(' ')
}

const called = (symbol: SurfaceSymbol) => symbol.exported && (symbol.kind === 'fn' || symbol.kind === 'method')

function group(symbols: readonly SurfaceSymbol[], keys: (symbol: SurfaceSymbol) => readonly string[]): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const symbol of symbols) for (const key of new Set(keys(symbol))) found.set(key, [...(found.get(key) ?? []), symbol.id])
  return found
}

/** Writes `same` in the functions of a client. Returns what a person has to decide. */
export function link(client: readonly SurfaceSymbol[], main: readonly SurfaceSymbol[], declared: Readonly<Record<string, string>> = {}): Note[] {
  const notes: Note[] = []
  const functions = main.filter(called)
  // A request can be built where the code does not show its method. Its function has the name of the method.
  const byMethod = group(functions, ({ calls, name }) => calls ?? [name])
  const reach = new Map(functions.map(({ id, calls }) => [id, calls?.length ?? 1]))
  const byName = group(functions, ({ name, call, kind }) => [words(kind === 'method' ? (call ?? name) : name)])
  const ids = new Set(functions.map(({ id }) => id))
  const own = new Map(client.map((symbol) => [symbol.id, symbol]))
  for (const [id, equal] of Object.entries(declared)) {
    if (!own.has(id)) throw new SurfaceError(`\`links\` declares "${id}", which the entry does not have`)
    if (!ids.has(equal)) throw new SurfaceError(`\`links\` says that "${id}" is the same as "${equal}", which the first entry does not have`)
  }

  for (const symbol of client.filter(called)) {
    if (declared[symbol.id]) {
      symbol.same = declared[symbol.id]
      continue
    }
    const sending = [...new Set((symbol.calls ?? []).flatMap((method) => byMethod.get(method) ?? []))]
    // A function that gives access to all the others sends every method, and is equal to none.
    const least = Math.min(...sending.map((id) => reach.get(id) as number))
    const methods = sending.filter((id) => reach.get(id) === least)
    // The object that holds a function can complete its name: `client.models.load`.
    const path = (symbol.call ?? symbol.name).split('.').slice(1).join('.')
    const names = byName.get(words(path)) ?? byName.get(words(symbol.name)) ?? []
    const both = names.filter((id) => methods.includes(id))
    const agreed = both.length > 0 ? both : methods.length === 0 ? names : names.length === 0 ? methods : []
    if (agreed.length === 1) symbol.same = agreed[0]
    else if (methods.length + names.length > 0) {
      const list = (found: readonly string[]) => found.slice(0, 4).join(', ') || 'none'
      notes.push({ kind: 'link', id: symbol.id, message: `is not linked: by its method it can be ${list(methods)}, and by its name ${list(names)}. Declare it in \`links\`` })
    }
  }
  return notes
}
