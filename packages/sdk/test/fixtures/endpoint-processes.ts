// Shared by the session endpoint tests: starts caller processes that connect
// with `connectSession`, and reads the result files they write.

import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const SDK_DIR = path.resolve(__dirname, '../..')
export const ENDPOINT_WORKER_SCRIPT = path.resolve(__dirname, 'endpoint-worker.mjs')
const CONSUMER_SCRIPT = path.resolve(__dirname, 'endpoint-consumer.ts')

export type Json = Record<string, unknown>

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function waitUntil(condition: () => boolean, what: string, timeoutMs = 20_000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`)
    await sleep(25)
  }
}

/** The JSON a child wrote to `file`, once the file has content. */
export async function resultOf(file: string, what: string): Promise<Json> {
  await waitUntil(() => fs.existsSync(file) && fs.statSync(file).size > 0, what)
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Json
}

export interface Child {
  child: ChildProcess
  exited: Promise<void>
  resultFile: string
}

/**
 * Starts a TypeScript fixture as a Node process. The fixture gets the path
 * `<work>/<name>.json` as its only argument and writes its outcome there.
 */
export function startNodeFixture(
  script: string,
  work: string,
  name: string,
  env: NodeJS.ProcessEnv = {}
): Child {
  const resultFile = path.join(work, `${name}.json`)
  const child = spawn(process.execPath, ['--import', 'tsx', script, resultFile], {
    cwd: SDK_DIR,
    stdio: ['pipe', 'inherit', 'inherit'],
    env: { ...process.env, ...env }
  })
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  return { child, exited, resultFile }
}

/**
 * Starts a caller process in `mode` of `endpoint-consumer.ts`. The descriptor
 * goes to the caller on its stdin, where no other process reads it.
 */
export function startConsumer(
  work: string,
  mode: string,
  name: string,
  descriptor: string,
  ...rest: string[]
): Child {
  const resultFile = path.join(work, `${name}.json`)
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', CONSUMER_SCRIPT, mode, resultFile, ...rest],
    {
      cwd: SDK_DIR,
      stdio: ['pipe', 'inherit', 'inherit'],
      // A caller that started a worker of its own would start the real one.
      env: { ...process.env, QVAC_WORKER_PATH: '' }
    }
  )
  child.stdin!.end(descriptor)
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  return { child, exited, resultFile }
}
