/**
 * The contract of a package with clients in several languages: a manifest of
 * methods, and the JSON Schema of what each one receives and returns.
 */
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { SurfaceError, target, type Entry } from './adapters/adapter'
import type { Json } from './json-schema'

interface Method {
  name: string
  /** How it answers: `request-reply`, `server-stream`, `duplex`. */
  callShape: string
  requestSchema: string
  responseSchema: string
  /** What it sends before the answer, when it reports its progress. */
  progress?: { responseSchema: string }
}

export interface Found {
  file: string
  name: string
  schema: unknown
}

export class Contract {
  readonly file: string
  readonly methods: readonly Method[]
  private readonly folder: string
  private readonly files = new Map<string, Json>()
  private titles?: Map<string, Found>
  private senders?: Map<string, string>

  constructor(
    private readonly root: string,
    private readonly entry: Entry,
  ) {
    this.file = target(entry.entry).file
    this.folder = path.posix.dirname(this.file)
    const { methods } = this.read(path.posix.basename(this.file)) as { methods?: Method[] }
    if (!Array.isArray(methods)) throw new SurfaceError(`${this.file} has no list of methods`)
    this.methods = methods
  }

  private read(name: string): Json {
    const known = this.files.get(name)
    if (known) return known
    const full = path.join(this.root, this.folder, name)
    if (!existsSync(full)) {
      throw new SurfaceError(`${this.folder}/${name} does not exist. Its package writes it: run what \`prepare\` of the entry "${this.entry.id}" says`)
    }
    const content = JSON.parse(readFileSync(full, 'utf-8')) as Json
    this.files.set(name, content)
    return content
  }

  /** What a pointer is for: `schema.json#/$defs/loadModel.request`. */
  at(pointer: string, from: string): Found {
    const [name, where] = pointer.split('#')
    const file = name || from
    const steps = where.split('/').slice(1).map((step) => step.replace(/~1/g, '/').replace(/~0/g, '~'))
    return { file, name: steps[steps.length - 1], schema: steps.reduce<unknown>((value, step) => (value as Json | undefined)?.[step], this.read(file)) }
  }

  /** The schema with a title. The generators of the clients name their types by it. */
  titled(title: string): Found | undefined {
    if (!this.titles) {
      const titles = new Map<string, Found>()
      const visit = (value: unknown, file: string): void => {
        if (value === null || typeof value !== 'object') return
        const { title: own } = value as Json
        if (typeof own === 'string' && !titles.has(own)) titles.set(own, { file, name: own, schema: value })
        Object.values(value).forEach((item) => visit(item, file))
      }
      for (const { requestSchema, responseSchema, progress } of this.methods) {
        for (const pointer of [requestSchema, responseSchema, progress?.responseSchema]) if (pointer) this.at(pointer, '')
      }
      for (const [file, content] of this.files) visit(content, file)
      this.titles = titles
    }
    return this.titles.get(title)
  }

  /** The method that receives a type: `loadModel` for `LoadModelRequest`, and for each of its parts. */
  receiving(title: string): string | undefined {
    if (!this.senders) {
      const senders = new Map<string, string>()
      for (const { name, requestSchema } of this.methods) {
        const visit = (value: unknown): void => {
          const { title: own, anyOf, oneOf } = (value ?? {}) as Json
          if (typeof own === 'string' && !senders.has(own)) senders.set(own, name)
          for (const part of [anyOf, oneOf]) if (Array.isArray(part)) part.forEach(visit)
        }
        visit(this.at(requestSchema, '').schema)
      }
      this.senders = senders
    }
    return this.senders.get(title)
  }
}
