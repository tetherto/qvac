#!/usr/bin/env bun
/**
 * Port edits made to the former unpublished content onto the documentation
 * roots that replaced it.
 *
 * Usage (from docs/website):
 *   bun run scripts/port-unpublished.ts <from> <to>
 *
 * The development line of the SDK, the CLI and RAG used to live in
 * `docs/website/content/_unpublished/{sdk,cli,rag}/next/`. It now lives in
 * each package's documentation root: `packages/sdk/docs/users/`,
 * `packages/sdk-tools/docs/users/` and `packages/rag/docs/users/`. A
 * change made to the old folder between `<from>` and `<to>` is applied to the
 * new one with a three-way merge, so only a line both sides edited conflicts.
 *
 * `<from>` and `<to>` are both commits that still hold the old folders: the
 * point the incoming branch last shared with this one, and that branch's tip.
 * A range whose end no longer holds them includes this migration, whose
 * deletions would be replayed onto the migrated pages, so it is refused.
 *
 * Use it after merging a branch that still edits the old folder: pass the
 * commit the branch last shared with this one.
 */
import { execFileSync } from 'node:child_process'
import * as path from 'node:path'

const MONOREPO = path.resolve(import.meta.dirname, '..', '..', '..')
const MOVES: ReadonlyArray<[string, string]> = [
  ['docs/website/content/_unpublished/sdk/next/', 'packages/sdk/docs/users/'],
  ['docs/website/content/_unpublished/cli/next/', 'packages/sdk-tools/docs/users/'],
  ['docs/website/content/_unpublished/rag/next/', 'packages/rag/docs/users/'],
]

function git(args: string[], input?: string): string {
  return execFileSync('git', args, { cwd: MONOREPO, encoding: 'utf-8', input, maxBuffer: 256 * 1024 * 1024 })
}

/**
 * The old folders a range moves away: present at `from`, absent at `to`. A
 * diff over such a range carries the migration's own deletions.
 */
export function movedAway(present: (commit: string, folder: string) => boolean, from: string, to: string): string[] {
  return MOVES.map(([old]) => old).filter((old) => present(from, old) && !present(to, old))
}

function holds(commit: string, folder: string): boolean {
  try {
    git(['cat-file', '-e', `${commit}:${folder.replace(/\/$/, '')}`])
    return true
  } catch {
    return false
  }
}

/**
 * The diff of the old folders, with each file's path rewritten to its new
 * home. Only the header of each file's patch names paths; its hunks are page
 * content, and a page may mention an old path, so they are left as they are.
 */
export function rewrittenDiff(diff: string): string {
  let header = false
  return diff
    .split('\n')
    .map((line) => {
      if (line.startsWith('diff --git ')) header = true
      else if (line.startsWith('@@') || line.startsWith('GIT binary patch') || line.startsWith('Binary files ')) header = false
      if (!header) return line
      let out = line
      for (const [from, to] of MOVES) out = out.split(from).join(to)
      return out
    })
    .join('\n')
}

function main(): void {
  const [from, to] = process.argv.slice(2)
  if (!from || !to) {
    console.error('usage: port-unpublished.ts <from> <to>  (both commits must still hold the old folders)')
    process.exit(2)
  }
  const moved = movedAway(holds, from, to)
  if (moved.length > 0) {
    console.error(
      `${from}..${to} includes the move of ${moved.join(', ')}: its diff would delete the migrated pages.\n` +
        'Pass the incoming branch: its merge base with this one, and its tip.',
    )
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
