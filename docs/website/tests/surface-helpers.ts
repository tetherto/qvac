import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterAll } from 'vitest'
import { run } from '../scripts/build-surface'
import { indexOf, type Index } from '../scripts/surface/ids'
import type { Field, Surface, SurfaceSymbol, TypeNode } from '../scripts/surface/ir'

const WEBSITE = path.resolve(import.meta.dirname, '..')
export const FIXTURES = path.join(WEBSITE, 'tests', 'fixtures', 'surface')

const created: string[] = []
afterAll(() => created.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

export function temporary(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'surface-test-'))
  created.push(dir)
  return dir
}

/** A copy of the fixtures, to change one thing. */
export function checkout(): string {
  const root = temporary()
  cpSync(FIXTURES, root, { recursive: true })
  symlinkSync(path.join(WEBSITE, 'node_modules'), path.join(root, 'node_modules'))
  return root
}

export function edit(root: string, file: string, from: string, to: string): void {
  const full = path.join(root, file)
  const content = readFileSync(full, 'utf-8')
  if (!content.includes(from)) throw new Error(`${file} does not have: ${from}`)
  writeFileSync(full, content.replace(from, to))
}

export const command = (root: string, out: string, ...argv: string[]) =>
  run(['--no-prepare', '--root', root, '--versions', path.join(root, 'versions'), '--out', out, ...argv])

export interface Built extends Surface {
  text: string
  index: Index
}

/** Builds one entry, and reads what was written. */
export async function build(root: string, name: string, entry: string): Promise<Built> {
  const out = temporary()
  const { code, stderr } = await command(root, out, '--package', name, '--entry', entry)
  if (code !== 0) throw new Error(stderr)
  const text = readFileSync(path.join(out, name, `${entry}.json`), 'utf-8')
  const surface = JSON.parse(text) as Surface
  return { ...surface, text, index: indexOf(surface) }
}

export function symbol(surface: Built, id: string): SurfaceSymbol {
  const found = surface.index.get(id)
  if (!found) throw new Error(`there is no ${id}. There are: ${[...surface.index.keys()].join(', ')}`)
  return found
}

/** A type in one line, close to how a person writes it. */
export function show(type: TypeNode | undefined): string {
  if (!type) return '(none)'
  const field = ({ name, type: own, optional, default: value }: Field) => `${name}${optional ? '?' : ''}: ${show(own)}${value === undefined ? '' : ` = ${value}`}`
  switch (type.kind) {
    case 'primitive':
      return type.name
    case 'literal':
      return JSON.stringify(type.value)
    case 'object':
      return `{ ${[...type.fields.map(field), ...(type.index ? [`[${show(type.index.key)}]: ${show(type.index.value)}`] : [])].join('; ')} }${(type.also ?? []).map((item) => ` & ${show(item)}`).join('')}`
    case 'array':
      return `(${show(type.items)})[]`
    case 'tuple':
      return `[${type.items.map(show).join(', ')}]`
    case 'union':
      return `${type.choice ? `<${type.choice.by}>` : ''}${type.of.map(show).join(' | ')}`
    case 'function':
      return type.signatures.map(({ params, returns }) => `(${params.map(field).join(', ')}) => ${show(returns)}`).join(' & ')
    case 'ref':
      return type.id
    case 'external':
      return `${type.name}${type.args ? `<${type.args.map(show).join(', ')}>` : ''}`
    case 'opaque':
      return `?${type.text}`
  }
}

/** Every way to call a symbol, one in each line. */
export const signatures = (item: SurfaceSymbol): string[] => (item.signatures ?? []).map((signature) => show({ kind: 'function', signatures: [signature] }))
