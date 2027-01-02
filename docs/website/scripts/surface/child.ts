/**
 * Runs a script of an adapter in another process, in the folder of the package
 * that is read, because the script loads code of that package.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { SurfaceError } from './adapters/adapter'

const BIN = path.resolve(import.meta.dirname, '..', '..', 'node_modules', '.bin')

export interface Child {
  /** A file beside the adapters. */
  script: string
  /** The program that runs it. Bun reads TypeScript and the paths of a tsconfig. */
  with?: 'bun' | 'python3'
  cwd: string
  /** What it receives, as JSON. */
  input: unknown
  /** What failed, for the message of an error. */
  what: string
}

/** The script receives two paths: the file with its input, and the one where it writes its answer. */
export function ask<T>({ script, with: program = 'bun', cwd, input, what }: Child): T {
  const dir = mkdtempSync(path.join(tmpdir(), 'surface-'))
  try {
    const [asked, answered] = [path.join(dir, 'asked.json'), path.join(dir, 'answered.json')]
    writeFileSync(asked, JSON.stringify(input))
    const { status, stderr, error } = spawnSync(program, [path.join(import.meta.dirname, 'adapters', script), asked, answered], {
      cwd,
      encoding: 'utf-8',
      maxBuffer: 1 << 28,
      timeout: 120_000,
      env: { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH ?? ''}` },
    })
    if (error || status !== 0) throw new SurfaceError(`${what} cannot be read:\n${error?.message ?? stderr}`)
    try {
      return JSON.parse(readFileSync(answered, 'utf-8')) as T
    } catch {
      throw new SurfaceError(`${what} cannot be read: it is not JSON`)
    }
  } finally {
    rmSync(dir, { recursive: true })
  }
}
