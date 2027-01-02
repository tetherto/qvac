import type { ZodType, z } from 'zod'
import type { openSchema, settingsSchema, sourceSchema } from './schemas'

/** Options of `open`. */
export type OpenOptions = z.input<typeof openSchema>
export type Settings = z.input<typeof settingsSchema>
export type Source = z.input<typeof sourceSchema>

interface Tree {
  name: string
  children?: Tree[]
}

export interface Status {
  result: { status: 'ready'; at: number } | { status: 'failed'; error: string }
}

/** What `open` returns. */
export interface Session {
  readonly id: string
  /** Sends a text. */
  send(text: string, options?: { signal?: AbortSignal }): AsyncGenerator<string>
  close: typeof close
  /** Starts a part of the session. */
  part(name: string): Part
}

/** What a method returns, and no function does. */
export interface Part {
  /**
   * Reads the part.
   *
   * @throws {OpenError} When the session is closed.
   */
  load(): Promise<string>
}

/**
 * Opens a session.
 *
 * @example
 * open({ engine: 'text', source: { url: 'a' } })
 * @throws {OpenError} When the file does not exist.
 * @returns The open session.
 */
export async function open(options: OpenOptions, extra?: { tree: Tree } & { level: number }): Promise<Session> {
  void options
  void extra
  throw new OpenError('no')
}

/** Closes a session. */
export function close(id: string): Promise<void> {
  return Promise.resolve(void id)
}

/**
 * Configures the package.
 *
 * @param input.verbose - Writes more.
 * @deprecated Use {@link open} instead.
 */
export function configure(input: { verbose?: boolean; parser: ZodType }, settings: Settings): Status {
  void settings
  return { result: { status: input.verbose ? 'failed' : 'ready', at: 0 } as Status['result'] & { status: 'ready' } }
}

/** Reads a number. */
export function read(key: string): number
/** Reads a list. @deprecated Use {@link open} instead. */
export function read(key: string[]): number[]
export function read(key: string | string[]): number | number[] {
  return Array.isArray(key) ? [] : key.length
}

/** Starts, with an identifier that is known before the end. */
export function start(): Promise<Source> & { requestId: string } {
  return Object.assign(Promise.resolve({ url: '' }), { requestId: '' })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function loose(value: any): void {
  void value
}

/** @internal */
export function hidden(): void {}

/** Cannot open. */
export class OpenError extends Error {
  readonly code = 7
  private readonly secret = 1
  /** The code, as a text. */
  label(): string {
    return String(this.code + this.secret)
  }
}

export const MODEL_A = { name: 'MODEL_A', engine: 'image' } as const
export const LIMIT = 10
/** Counts calls. */
export const counter = {
  /** Adds one. */
  add: (by = 1): number => by,
}
