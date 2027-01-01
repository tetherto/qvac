/** What every adapter receives and returns. */
import type { Contract } from '../contract'
import type { Note, SurfaceSymbol } from '../ir'

/** An entry of `surface`, as the values of a collection declare it. */
export interface Entry {
  id: string
  adapter: string
  entry: string
  interface?: string
  client?: string
  prepare?: string[]
  /** The folder of what the package generates from its contract. */
  generated?: string
  sources?: string[]
  links?: Record<string, string>
}

export interface Input {
  /** The root of the repository that is read. */
  root: string
  entry: Entry
  /** What goes before every id. */
  prefix: string
  /** The contract of the package, for its clients and for its first entry. */
  contract?: Contract
}

export interface Output {
  symbols: SurfaceSymbol[]
  notes: Note[]
  /** The files of the repository that were read, from its root. */
  files: string[]
}

export type Adapter = (input: Input) => Output | Promise<Output>

/** The entry cannot be built: the command stops with exit code 2. */
export class SurfaceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SurfaceError'
  }
}

/** The file and the export of `<file>#<name>`. */
export function target(entry: string): { file: string; name?: string } {
  const at = entry.indexOf('#')
  return at < 0 ? { file: entry } : { file: entry.slice(0, at), name: entry.slice(at + 1) }
}

/** What a text in the source says to use instead of something deprecated. */
export function deprecation(text: string): { message: string; replacement?: string } {
  const message = text.replace(/\s+/g, ' ').trim()
  const name = /\{@link\s+([\w$.]+)|`([\w$.]+)(?:\(\))?`/.exec(message)
  const replacement = name?.[1] ?? name?.[2]
  return { message: message || 'Deprecated.', ...(replacement && /\b(use|replaced|instead|prefer)\b/i.test(message) ? { replacement } : {}) }
}
