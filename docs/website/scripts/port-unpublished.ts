#!/usr/bin/env bun
/**
 * Port edits made to the former unpublished content onto the documentation
 * roots that replaced it.
 *
 * Usage (from docs/website):
 *   bun run scripts/port-unpublished.ts <from> [<to>]
 *
 * The development line of the SDK, the CLI and RAG used to live in
 * `docs/website/content/_unpublished/{sdk,cli,rag}/next/`. It now lives in
 * each package's documentation root, `packages/{sdk,cli,rag}/docs/users/`. A
 * change made to the old folder between `<from>` and `<to>` (default `HEAD`)
 * is applied to the new one with a three-way merge, so only a line both sides
 * edited conflicts.
 *
 * Use it after merging a branch that still edits the old folder: pass the
 * commit the branch last shared with this one.
 */
import { execFileSync } from 'node:child_process'
import * as path from 'node:path'

const MONOREPO = path.resolve(import.meta.dirname, '..', '..', '..')
const MOVES: ReadonlyArray<[string, string]> = [
  ['docs/website/content/_unpublished/sdk/next/', 'packages/sdk/docs/users/'],
  ['docs/website/content/_unpublished/cli/next/', 'packages/cli/docs/users/'],
  ['docs/website/content/_unpublished/rag/next/', 'packages/rag/docs/users/'],
]

function git(args: string[], input?: string): string {
  return execFileSync('git', args, { cwd: MONOREPO, encoding: 'utf-8', input, maxBuffer: 256 * 1024 * 1024 })
}

/** The diff of the old folders, with every path rewritten to its new home. */
export function rewrittenDiff(diff: string): string {
  let out = diff
  for (const [from, to] of MOVES) out = out.split(from).join(to)
  return out
}

function main(): void {
  const [from, to = 'HEAD'] = process.argv.slice(2)
  if (!from) {
    console.error('usage: port-unpublished.ts <from> [<to>]')
    process.exit(2)
  }
  const diff = git(['diff', '--binary', '--full-index', from, to, '--', ...MOVES.map(([old]) => old)])
  if (!diff.trim()) {
    console.log(`No change to the former unpublished content between ${from} and ${to}.`)
    return
  }
  const touched = new Set([...rewrittenDiff(diff).matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1]))
  let conflicts = false
  try {
    git(['apply', '--3way', '--whitespace=nowarn', '-'], rewrittenDiff(diff))
  } catch (error) {
    conflicts = true
    console.error(String((error as { stderr?: string }).stderr ?? error))
  }

  console.log(`Ported ${touched.size} file(s) from ${from}..${to}. Review the result with git diff.`)
  if (conflicts) {
    console.error('Some hunks conflict: resolve the files git status marks UU, then stage them.')
    process.exitCode = 1
  }
}

if (import.meta.main) main()
