import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { spawn } from 'bare-subprocess'
import { QVACRegistryClient } from '@qvac/registry-client'
import { initEnv } from '@/runtime/env'
import { releaseRunSlot } from '@/runtime/app-storage'
import { closeRegistryClient } from '@/runtime/registry-client'
import { getConfiguredCacheDir } from '@/runtime/state'

// Captured at load: the suite may change Bare.argv during a test.
const BARE = Bare.argv[0] ?? 'bare'
// The suite runs from the package root, so the compiled child sits here.
const CHILD_SCRIPT = path.resolve(os.cwd(), 'test/dist/test/fixtures/app-storage-child.js')

export interface ChildResult {
  ok: boolean
  runDir?: string
  unlinked?: string[]
  outcome?: string
  claimed?: boolean
  path?: string
  error?: string
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function waitUntil(condition: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await sleep(20)
  }
}

export function useTempHome(t: { teardown(fn: () => void | Promise<void>): void }): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-app-storage-'))
  initEnv({ homeDir: home })
  t.teardown(async () => {
    await closeRegistryClient()
    releaseRunSlot()
    initEnv()
    fs.rmSync(home, { recursive: true, force: true })
  })
  return home
}

export function startChild(
  t: { teardown(fn: () => void | Promise<void>): void },
  mode: string,
  home: string,
  appName: string,
  holdMs: number,
  extraArgs: string[] = []
): { resultFile: string; result: () => ChildResult; exited: Promise<void> } {
  const resultFile = path.join(home, `child-${Math.random().toString(16).slice(2)}.json`)
  const child = spawn(
    BARE,
    [
      CHILD_SCRIPT,
      mode,
      home,
      resultFile,
      String(holdMs),
      appName,
      getConfiguredCacheDir(),
      ...extraArgs
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  )
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  t.teardown(async () => {
    child.kill()
    await exited
  })
  return {
    resultFile,
    result: () => JSON.parse(fs.readFileSync(resultFile, 'utf8') as unknown as string),
    exited
  }
}

export function stubRegistryOpen(t: { teardown(fn: () => void): void }): void {
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = proto['_open']
  proto['_open'] = async function (this: { corestore: { ready(): Promise<void> } }) {
    await this.corestore.ready()
  }
  t.teardown(() => {
    proto['_open'] = original
  })
}
