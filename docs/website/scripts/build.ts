#!/usr/bin/env bun
/**
 * Builds one target of the site: the shell, or one published line's object.
 *
 * Usage:
 *   bun run scripts/build.ts shell [--preview]
 *   bun run scripts/build.ts object <software>@<version>
 *
 * - `shell` renders everything that is not a published line, and with
 *   `--preview` each collection's unreleased line as `preview`. Sevalla
 *   deploys a shell without `--preview`.
 * - `object` renders one published line (`sdk@v0.24`) with its assets under
 *   that line's path.
 *
 * The target reaches every step through `DOCS_BUILD_TARGET`, `DOCS_OBJECT`
 * and `DOCS_INCLUDE_PREVIEW` (see `src/lib/build-target.ts`), set here so the
 * same command works on every platform. `npm run build` is the shell with the
 * preview lines; no build renders every published line.
 */
import { spawnSync } from 'node:child_process'
import * as path from 'node:path'

const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..')

type Step = [command: string, ...args: string[]]

/** The steps of a target, in order, and the environment they share. */
export function planBuild(args: readonly string[]): { env: Record<string, string>; steps: Step[] } {
  const [target, ...rest] = args
  if (target === 'shell') {
    const unknown = rest.filter((arg) => arg !== '--preview')
    if (unknown.length > 0) throw new Error(`unknown argument for shell: ${unknown.join(' ')}`)
    const preview = rest.includes('--preview')
    return {
      env: { DOCS_BUILD_TARGET: 'shell', DOCS_INCLUDE_PREVIEW: String(preview) },
      steps: [
        ['bun', 'run', 'scripts/materialize-lines.ts', '--preview-only', ...(preview ? ['--include-dev'] : [])],
        ['npm', 'run', 'prebuild:examples'],
        ['bun', 'run', 'scripts/copy-line-images.ts'],
        ['npx', 'next', 'build'],
        ['bun', 'run', 'scripts/write-line-redirects.ts'],
        ['bun', 'run', 'scripts/generate-llm-md-files.ts'],
        ['bun', 'run', 'scripts/check-links.ts'],
        ['bun', 'run', 'scripts/check-redirects.ts'],
        ['bun', 'run', 'scripts/check-artifacts.ts'],
        ['bun', 'run', 'scripts/check-navbar-links.ts'],
        ['bun', 'run', 'scripts/check-breadcrumb-row.ts'],
      ],
    }
  }
  if (target === 'object') {
    const [line, ...unknown] = rest
    if (!line || unknown.length > 0) throw new Error('object expects one <software>@<version>')
    return {
      env: { DOCS_BUILD_TARGET: 'object', DOCS_OBJECT: line },
      steps: [
        ['bun', 'run', 'scripts/materialize-lines.ts', '--only', line],
        ['npm', 'run', 'prebuild:examples'],
        ['bun', 'run', 'scripts/copy-line-images.ts'],
        ['npx', 'next', 'build'],
        ['bun', 'run', 'scripts/generate-llm-md-files.ts'],
        ['bun', 'run', 'scripts/check-links.ts'],
        ['bun', 'run', 'scripts/check-artifacts.ts'],
        ['bun', 'run', 'scripts/check-navbar-links.ts'],
        ['bun', 'run', 'scripts/check-breadcrumb-row.ts'],
        // Last: it moves the assets and writes the object to dist-objects/.
        ['bun', 'run', 'scripts/build-object.ts'],
      ],
    }
  }
  throw new Error('usage: build.ts shell [--preview] | object <software>@<version>')
}

if (import.meta.main) {
  let plan: ReturnType<typeof planBuild>
  try {
    plan = planBuild(process.argv.slice(2))
  } catch (error) {
    console.error((error as Error).message)
    process.exit(2)
  }
  for (const [command, ...args] of plan.steps) {
    const result = spawnSync(command, args, {
      cwd: WEBSITE_ROOT,
      stdio: 'inherit',
      env: { ...process.env, ...plan.env },
      shell: process.platform === 'win32',
    })
    if (result.status !== 0) {
      console.error(`${[command, ...args].join(' ')} failed`)
      process.exit(result.status ?? 1)
    }
  }
}
