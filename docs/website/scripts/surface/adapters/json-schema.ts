/**
 * Reads the contract of a package with clients in several languages, as one
 * symbol for each method. The clients are linked through it, and it describes
 * what they leave open.
 */
import { symbolId } from '../ids'
import { opaque, type SurfaceSymbol, type TypeNode } from '../ir'
import { typeOf, type Options } from '../json-schema'
import type { Input, Output } from './adapter'
import { Contract } from '../contract'

/** How a method answers, as the type that a client would return. */
const ANSWERS: Readonly<Record<string, string>> = {
  'request-reply': 'Reply',
  'server-stream': 'Stream',
  duplex: 'Duplex',
}

export function jsonSchema({ root, entry, prefix }: Input): Output {
  const contract = new Contract(root, entry)
  const symbols = new Map<string, SurfaceSymbol>()
  const resolve = (pointer: string, from: string, choices: boolean): TypeNode => {
    const { file, schema } = contract.at(pointer, from)
    return schema === undefined ? opaque(pointer, 'the contract does not define it') : typeOf(schema, optionsOf(file, choices))
  }
  const optionsOf = (from: string, choices: boolean): Options => ({
    choices,
    ref: (pointer) => {
      const { file, name, schema } = contract.at(pointer, from)
      if (schema === undefined) return opaque(pointer, 'the contract does not define it')
      const id = symbolId(prefix, 'type', name)
      if (!symbols.has(id)) {
        const item: SurfaceSymbol = { id, kind: 'type', name, exported: false }
        symbols.set(id, item)
        item.type = typeOf(schema, optionsOf(file, choices))
      }
      return { kind: 'ref', id }
    },
  })

  for (const { name, callShape, requestSchema, responseSchema, progress } of contract.methods) {
    const id = symbolId(prefix, 'method', name)
    const answers = [responseSchema, ...(progress ? [progress.responseSchema] : [])].map((pointer) => resolve(pointer, '', false))
    symbols.set(id, {
      id,
      kind: 'method',
      name,
      exported: false,
      signatures: [
        {
          params: [{ name: 'request', type: resolve(requestSchema, '', true), optional: false }],
          returns: ANSWERS[callShape] ? { kind: 'external', name: ANSWERS[callShape], args: answers } : opaque(callShape, 'a form of call that is not known'),
        },
      ],
    })
  }
  return { symbols: [...symbols.values()], notes: [], files: [contract.file] }
}
