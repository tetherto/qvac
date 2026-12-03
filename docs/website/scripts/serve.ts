#!/usr/bin/env bun
/**
 * Serves `out/` locally, on port 8080.
 *
 * With `DOCS_PREVIEW_ORIGIN` set to a deployed non-production site, every path
 * missing from `out/` is fetched from that site. A shell build then shows the
 * published lines beside the working tree: the shell and the `preview` lines
 * come from the local build, and `/<collection>/vX.Y/…`, the `latest` and
 * version-less aliases, and Markdown negotiation come from the site, which
 * resolves them through its own redirects and the object store.
 *
 * The origin is read from the environment, never written here: it names
 * private infrastructure. Without it, `out/` is served alone.
 */
import { spawnSync } from 'node:child_process'
import * as path from 'node:path'

const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..')

/** The `http-server` arguments for an origin, or for none. */
export function serveArgs(origin: string | undefined): string[] {
  const args = ['http-server', 'out', '-p', '8080', '-c-1']
  const trimmed = origin?.trim()
  if (!trimmed) return args
  const url = new URL(trimmed)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`DOCS_PREVIEW_ORIGIN must be an http(s) URL, got '${trimmed}'`)
  }
  return [...args, '--proxy', url.origin]
}

if (import.meta.main) {
  const origin = process.env.DOCS_PREVIEW_ORIGIN
  if (!origin?.trim()) {
    console.log('DOCS_PREVIEW_ORIGIN is unset: serving out/ alone, without published lines.')
  }
  const result = spawnSync('npx', serveArgs(origin), {
    cwd: WEBSITE_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  process.exit(result.status ?? 1)
}
