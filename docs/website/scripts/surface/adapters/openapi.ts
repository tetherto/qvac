/**
 * Reads the OpenAPI document of a server: a JSON file, or what a function of
 * the package returns (`<file>#<function>`).
 */
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { ask } from '../child'
import { symbolId } from '../ids'
import { opaque, type Note, type Param, type Response, type SurfaceSymbol, type TypeNode } from '../ir'
import { field, typeOf, type Json, type Options } from '../json-schema'
import { packageOf } from '../entries'
import { checkDependencies } from '../workspace'
import { SurfaceError, target, type Input, type Output } from './adapter'

interface Operation {
  summary?: string
  description?: string
  tags?: string[]
  deprecated?: boolean
  parameters?: { name: string; in: string; required?: boolean; description?: string; deprecated?: boolean; schema?: Json }[]
  requestBody?: { required?: boolean; description?: string; content?: Record<string, { schema?: Json }> }
  responses?: Record<string, { description?: string; content?: Record<string, { schema?: Json }> }>
}

interface Document {
  openapi?: string
  paths?: Record<string, Record<string, Operation>>
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']
const PLACES = ['path', 'query', 'header'] as const

/** What a framework writes when the route says nothing. */
const SAYS_NOTHING = 'Default Response'

/** The same content in several formats is one type, with its formats. */
function contents(content: Record<string, { schema?: Json }> = {}): { schema: Json; media: string[] }[] {
  const found = new Map<string, { schema: Json; media: string[] }>()
  for (const [media, { schema = {} }] of Object.entries(content)) {
    const key = JSON.stringify(schema)
    const own = found.get(key)
    if (own) own.media.push(media)
    else found.set(key, { schema, media: [media] })
  }
  return [...found.values()]
}

export function openapi({ root, entry, prefix }: Input): Output {
  const { file, name } = target(entry.entry)
  const full = path.join(root, file)
  if (!existsSync(full)) throw new SurfaceError(`${file} does not exist`)
  let document: Document
  if (name) {
    const folder = packageOf(root, file)
    checkDependencies(root, folder)
    document = ask<Document>({ script: 'function-read.mjs', cwd: path.join(root, folder), input: { file: full, name }, what: `the document of ${entry.entry}` })
  } else document = JSON.parse(readFileSync(full, 'utf-8')) as Document
  if (!document.paths) throw new SurfaceError(`${entry.entry} is not an OpenAPI document`)

  const symbols = new Map<string, SurfaceSymbol>()
  const notes: Note[] = []
  const options = (choices: boolean): Options => ({
    choices,
    ref: (pointer): TypeNode => {
      const steps = pointer.split('/').slice(1)
      const schema = pointer.startsWith('#/') ? steps.reduce<unknown>((value, step) => (value as Json | undefined)?.[step], document) : undefined
      if (schema === undefined) return opaque(pointer, 'the document does not define it')
      const id = symbolId(prefix, 'type', steps[steps.length - 1])
      if (!symbols.has(id)) {
        const item: SurfaceSymbol = { id, kind: 'type', name: steps[steps.length - 1], exported: false }
        symbols.set(id, item)
        item.type = typeOf(schema, options(choices))
      }
      return { kind: 'ref', id }
    },
  })

  for (const [route, operations] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = operations[method]
      if (!operation) continue
      const call = `${method.toUpperCase()} ${route}`
      const id = symbolId(prefix, 'endpoint', call)
      const params: Param[] = (operation.parameters ?? []).flatMap((item) => {
        const place = PLACES.find((known) => known === item.in)
        if (!place) return []
        const schema = { ...item.schema, ...(item.description && { description: item.description }), ...(item.deprecated && { deprecated: true }) }
        return [{ ...field(item.name, schema, !item.required, options(true)), in: place }]
      })
      const bodies = contents(operation.requestBody?.content)
      const signatures = (bodies.length > 0 ? bodies : [undefined]).map((body) => ({
        params: body
          ? [
              ...params,
              {
                name: 'body',
                type: typeOf(body.schema, options(true)),
                optional: operation.requestBody?.required === false,
                ...(operation.requestBody?.description && { description: operation.requestBody.description }),
                in: 'body' as const,
                media: body.media,
              },
            ]
          : params,
        returns: { kind: 'external' as const, name: 'Response' },
      }))
      const responses = Object.entries(operation.responses ?? {}).flatMap(([status, { description, content }]): Response[] => {
        const text = description && description !== SAYS_NOTHING ? { description } : {}
        const types = contents(content)
        return types.length === 0 ? [{ status, ...text }] : types.map(({ schema, media }) => ({ status, ...text, type: typeOf(schema, options(false)), media }))
      })
      const success = responses.filter(({ status }) => /^(2|default)/.test(status))
      if (success.length === 0) notes.push({ kind: 'answer', id, message: 'declares no answer of success' })
      // A 204 has no body.
      else if (success.every(({ type, description, status }) => !type && !description && status !== '204')) notes.push({ kind: 'answer', id, message: 'does not describe its answer' })
      const text = [operation.summary, operation.description].filter((part) => part?.trim())
      symbols.set(id, {
        id,
        kind: 'endpoint',
        name: call,
        exported: true,
        call,
        ...(text.length > 0 && { description: text.join('\n\n') }),
        ...(operation.deprecated && { deprecated: { message: 'Deprecated.' } }),
        signatures,
        responses,
        ...(operation.tags?.[0] && { group: operation.tags[0] }),
      })
    }
  }
  return { symbols: [...symbols.values()], notes, files: [file] }
}
