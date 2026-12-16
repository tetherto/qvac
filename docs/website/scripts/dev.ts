#!/usr/bin/env bun
/**
 * The local preview server: `npm run dev`.
 *
 * Materializes each product's unreleased line as `preview` (`--include-dev`,
 * `--preview-only`), transpiles the examples as `prebuild:examples` does, and
 * starts `next dev` on the shell with those lines, as `npm run build` builds
 * it. Published lines are objects in the store; `npm run serve` shows them
 * beside a local build. The preview is a copy of each product's documentation
 * root and examples, so this keeps watching them and materializes again on
 * every change: an edit under `packages/<package>/docs/users/` reaches
 * `/<collection>/preview/` without a restart.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import * as path from 'node:path'
import { MONOREPO_ROOT, materializeLines } from './materialize-lines'
import { declaredSoftware } from '../src/lib/versions'

/** How long a burst of saves settles before the preview is materialized again. */
const SETTLE_MS = 300

/**
 * The folders the preview lines are copied from: every declared path of each
 * product kept in this monorepo, as absolute paths that exist on disk.
 */
export function previewSources(
  files?: Readonly<Record<string, unknown>>,
  monorepoRoot: string = MONOREPO_ROOT,
): string[] {
  return declaredSoftware(files)
    .filter(({ declaration }) => declaration.kind === 'product' && declaration.repo === null)
    .flatMap(({ declaration }) => declaration.paths)
    .map((relative) => path.join(monorepoRoot, relative))
    .filter((absolute) => existsSync(absolute))
}

/** The build target the preview renders: the shell with the unreleased lines. */
const PREVIEW_ENV = { ...process.env, DOCS_BUILD_TARGET: 'shell', DOCS_INCLUDE_PREVIEW: 'true' }

/**
 * Puts the preview's images at the URLs its pages reference, as a build does
 * before `next build` (`scripts/copy-line-images.ts`).
 */
function copyLineImages(): boolean {
  return spawnSync('bun', ['run', 'scripts/copy-line-images.ts'], { stdio: 'inherit', env: PREVIEW_ENV }).status === 0
}

async function main(): Promise<void> {
  await materializeLines({ includeDev: true, previewOnly: true })
  if (!copyLineImages()) process.exit(1)
  const examples = spawnSync('npm', ['run', 'prebuild:examples'], { stdio: 'inherit' })
  if (examples.status !== 0) process.exit(examples.status ?? 1)

  // One materialization at a time; changes that land during one run it again.
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let pending = false
  const refresh = async (): Promise<void> => {
    if (running) {
      pending = true
      return
    }
    running = true
    try {
      await materializeLines({ includeDev: true, previewOnly: true, log: () => {} })
      if (!copyLineImages()) throw new Error('its images were not copied')
      console.log('[docs] preview refreshed')
    } catch (error) {
      console.error(`[docs] preview not refreshed: ${(error as Error).message}`)
    } finally {
      running = false
      if (pending) {
        pending = false
        void refresh()
      }
    }
  }
  const watchers: FSWatcher[] = previewSources().map((source) =>
    watch(source, { recursive: true }, () => {
      clearTimeout(timer)
      timer = setTimeout(() => void refresh(), SETTLE_MS)
    }),
  )

  // The shell with the unreleased lines, as `npm run build` renders it.
  // Published lines are objects; `npm run serve` shows them beside a build.
  const next = spawn('npx', ['next', 'dev', '--turbo', '-p', '3001'], {
    stdio: 'inherit',
    env: PREVIEW_ENV,
  })
  const stop = () => next.kill('SIGINT')
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  next.on('exit', (code) => {
    for (const watcher of watchers) watcher.close()
    process.exit(code ?? 0)
  })
}

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(error.message)
    process.exit(1)
  })
}
