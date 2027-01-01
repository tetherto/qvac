/**
 * Reads the contract of a package with clients in several languages: a manifest
 * of methods, and the JSON Schema of what each one receives and returns. The
 * clients are linked through it, and it describes what they leave open.
 */
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { symbolId } from '../ids'
import { opaque, type SurfaceSymbol, type TypeNode } from '../ir'
import { typeOf, type Json, type Options } from '../json-schema'
import { SurfaceError, target, type Input, type Output } from './adapter'

interface Method {
  name: string
  callShape: string
  requestSchema: string
  responseSchema: string
  progressSchema?: string
}

/** How a method answers, as the type that a client would return. */
const ANSWERS: Readonly<Record<string, string>> = {
  'request-reply': 'Reply',
  'server-stream': 'Stream',
  duplex: 'Duplex',
}

export function jsonSchema({ root, entry, prefix }: Input): Output {
  const { file } = target(entry.entry)
  const folder = path.posix.dirname(file)
  const read = (name: string): Json => {
    const full = path.join(root, folder, name)
    if (!existsSync(full)) throw new SurfaceError(`${folder}/${name} does not exist. Its package writes it: run what \`prepare\` of the entry "${entry.id}" says`)
    return JSON.parse(readFileSync(full, 'utf-8')) as Json
  }
  const { methods } = read(path.posix.basename(file)) as { methods?: Method[] }
  if (!Array.isArray(methods)) throw new SurfaceError(`${file} has no list of methods`)

  const files = new Map<string, Json>()
  const symbols = new Map<string, SurfaceSymbol>()
  /** A pointer: `schema.json#/$defs/loadModel.request`. */
  const at = (pointer: string, from: string): { file: string; name: string; schema: unknown } => {
    const [name, where] = pointer.split('#')
    const source = name || from
    if (!files.has(source)) files.set(source, read(source))
    const steps = where.split('/').slice(1).map((step) => step.replace(/~1/g, '/').replace(/~0/g, '~'))
    const schema = steps.reduce<unknown>((value, step) => (value as Json | undefined)?.[step], files.get(source))
    return { file: source, name: steps[steps.length - 1], schema }
  }
  const resolve = (pointer: string, from: string, choices: boolean): TypeNode => {
    const found = at(pointer, from)
    if (found.schema === undefined) return opaque(pointer, 'the contract does not define it')
    return typeOf(found.schema, optionsOf(found.file, choices))
  }
  const optionsOf = (from: string, choices: boolean): Options => ({
    choices,
    ref: (pointer) => {
      const found = at(pointer, from)
      if (found.schema === undefined) return opaque(pointer, 'the contract does not define it')
      const id = symbolId(prefix, 'type', found.name)
      if (!symbols.has(id)) {
        const item: SurfaceSymbol = { id, kind: 'type', name: found.name, exported: false }
        symbols.set(id, item)
        item.type = typeOf(found.schema, optionsOf(found.file, choices))
      }
      return { kind: 'ref', id }
    },
  })

  for (const method of methods) {
    const answer = resolve(method.responseSchema, file, false)
    const progress = method.progressSchema && resolve(method.progressSchema, file, false)
    const kind = ANSWERS[method.callShape]
    symbols.set(symbolId(prefix, 'method', method.name), {
      id: symbolId(prefix, 'method', method.name),
      kind: 'method',
      name: method.name,
      exported: false,
      signatures: [
        {
          params: [{ name: 'request', type: resolve(method.requestSchema, file, true), optional: false }],
          returns: kind ? { kind: 'external', name: kind, args: progress ? [answer, progress] : [answer] } : opaque(method.callShape, 'a form of call that is not known'),
        },
      ],
      source: { file, line: 1 },
    })
  }
  return { symbols: [...symbols.values()], notes: [], files: [file] }
}
