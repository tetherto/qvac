#!/usr/bin/env bun
/**
 * Publish documentation lines from a release branch by pinning them.
 *
 * Usage:
 *   bun run scripts/update-pins.ts --ref <release-branch> --sha <commit> --package <dir>... [--summary <file>]
 *
 * For each documented software whose package directory (`packages/<dir>`) is
 * named, reads the package's version at `<commit>`, the release branch's head
 * once its release PR has merged, and edits its versions file. The version
 * must be the one the branch releases: the
 * `x.y.z` of a `release-<package>-x.y.z` name, or, on a train branch, whose
 * name carries only the anchor's version, any version other than the one at
 * the fork point (the merge base of `<commit>` and the checkout, main):
 *
 * - its minor has no line: the line is declared, pinned to `<ref>@<commit>`,
 *   in version order — first for a new minor;
 * - its line is pinned elsewhere: the pin moves to `<ref>@<commit>` when the
 *   ref is a later patch branch, or when any declared path changed between the
 *   two commits;
 * - its line is held in place: nothing is pinned, and the run says why;
 * - its version is not the one the branch releases while its line is pinned to
 *   another branch: nothing moves. Reading a branch before its bump as a
 *   release of the previous version would move that line onto the new branch.
 *
 * The packages are named rather than inferred, because a release branch holds
 * every package of the monorepo and releases only some of them. Writes nothing
 * when nothing moves. Under GitHub Actions it writes `moved=<count>` and
 * `tags=<names>` to `$GITHUB_OUTPUT`: one tag per line it declares or moves
 * (`pinTag`), which the workflow pushes so the pinned commit outlives its
 * release branch, and `objects=<software>@<version>...`: every line whose
 * object the move calls for, the displaced current line included.
 *
 *   bun run scripts/update-pins.ts --object <software>@<version>=<id>...
 *
 * records the ids of the objects built for those lines, once they are
 * packaged (`scripts/build-object.ts`). `--summary` writes a Markdown description of the moves,
 * the body of the pull request that carries them.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { dropCurrencyMarkers } from './lib/line-titles'
import {
  compareLineVersions,
  isPinnedLine,
  parseVersionsFile,
  type VersionsFile,
  type VersionsLine,
} from '../src/lib/versions-file'

const WEBSITE = path.resolve(import.meta.dirname, '..')
const MONOREPO = path.resolve(WEBSITE, '..', '..')
const VERSIONS_DIR = path.join(WEBSITE, 'versions')

export interface PinRequest {
  ref: string
  sha: string
  /** The package's version this release publishes, `x.y.z`. */
  packageVersion: string
  /** Whether that version is the one the branch releases (see `releasesVersion`). */
  releasesVersion: boolean
  /** Whether a declared path differs between `from` and `sha`. */
  changedSince: (from: string) => boolean
  /** The package's version at another commit, or `null` when it cannot be read there. */
  versionAt?: (sha: string) => string | null
}

export type PinMove =
  | { kind: 'declare'; version: string }
  | { kind: 'move'; version: string; from: { ref: string; sha: string } }
  | { kind: 'unchanged'; version: string; reason: string }
  | { kind: 'held-in-place'; version: string }

/**
 * The tag that keeps a pinned commit reachable once branch retention deletes
 * its release branch: the materializer fetches a line by its SHA, and GitHub
 * serves only commits some ref still reaches. Named like retention's own
 * `vcpkg/<port>-<version>-pv<n>` tags, and never like a release tag
 * (`<package>-v<x.y.z>`), which release tooling reads.
 */
export function pinTag(packageDir: string, version: string, sha: string): string {
  return `docs/${path.posix.basename(packageDir)}-${version}-${sha.slice(0, 12)}`
}

/**
 * The line a declaration pushes down from current, if any: the previous first
 * line, when a newer one is declared before it. Its object states that it is
 * the latest, so publishing the new line rebuilds it too.
 */
export function displacedLine(declaration: VersionsFile, next: VersionsFile): VersionsLine | null {
  const previous = declaration.lines[0]
  if (!previous || next.lines[0]?.version === previous.version) return null
  return previous
}

/**
 * Sets the object id of each named line, `<version>` → `<id>`. A line keeps
 * every other field, so a pin and its object stay one entry.
 */
export function withObjectIds(declaration: VersionsFile, ids: Readonly<Record<string, string>>): VersionsFile {
  const unknown = Object.keys(ids).filter((version) => !declaration.lines.some((line) => line.version === version))
  if (unknown.length > 0) throw new Error(`${declaration.path} declares no line ${unknown.join(', ')}`)
  return {
    ...declaration,
    lines: declaration.lines.map((line) => (ids[line.version] ? { ...line, object: ids[line.version] } : line)),
  }
}

/** The documentation root's package directory: `packages/sdk/docs/users` → `packages/sdk`. */
export function packageDirOf(declaration: VersionsFile): string {
  return path.posix.dirname(path.posix.dirname(declaration.paths[0]))
}

export function lineOf(packageVersion: string): string {
  const match = /^(\d+)\.(\d+)\.\d+/.exec(packageVersion)
  if (!match) throw new Error(`'${packageVersion}' is not a release version`)
  return `v${match[1]}.${match[2]}`
}

/** The `x.y.z` a release branch name ends with, if any. */
function branchVersion(ref: string): number[] | null {
  const match = /-(\d+)\.(\d+)\.(\d+)$/.exec(ref)
  return match ? match.slice(1).map(Number) : null
}

/**
 * Whether `packageVersion` is the version `ref` releases for the package in
 * `packageDir`. A `release-<package>-x.y.z` branch names it, so a version
 * prepared on main before the cut counts. A train branch names only its
 * anchor's version, so there the version must differ from the one at the
 * fork point from main (`forkedVersion`).
 */
export function releasesVersion(ref: string, packageDir: string, packageVersion: string, forkedVersion: string | null): boolean {
  const single = /^release-(?!train-)([a-z0-9][a-z0-9-]*)-(\d+\.\d+\.\d+)$/.exec(ref)
  if (single && single[1] === path.posix.basename(packageDir)) return packageVersion === single[2]
  return packageVersion !== forkedVersion
}

/** Negative when `a` is the older `x.y.z`. */
function compareReleases(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

function semver(version: string): number[] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  return match ? match.slice(1).map(Number) : null
}

/**
 * Whether the request would replace a pin with an older release of the same
 * package. The package's own versions are compared: a train branch names only
 * its anchor's version, so a CLI pinned from `release-train-sdk-0.26.0` and
 * then patched on `release-cli-0.22.1` would otherwise read as a step back.
 * The branch names decide when the pinned commit cannot be read, and when the
 * two versions tie: a patch branch pinned before its bump merged still reads
 * its minor's earlier version, and a docs fix on the earlier patch branch must
 * not take the line back from it.
 */
function olderRelease(request: PinRequest, existing: { ref: string; sha: string }): boolean {
  const pinned = request.versionAt?.(existing.sha)
  const a = semver(request.packageVersion)
  const b = pinned ? semver(pinned) : null
  if (a && b && compareReleases(a, b) !== 0) return compareReleases(a, b) < 0
  const fromRef = branchVersion(request.ref)
  const toRef = branchVersion(existing.ref)
  return fromRef !== null && toRef !== null && compareReleases(fromRef, toRef) < 0
}

/** What pinning a release does to one versions file, and the file that results. */
export function planPin(declaration: VersionsFile, request: PinRequest): { move: PinMove; next: VersionsFile } {
  const version = lineOf(request.packageVersion)
  const lines = declaration.lines
  const existing = lines.find((line) => line.version === version)
  const pinned: VersionsLine = { version, ref: request.ref, sha: request.sha }

  // A retired minor stays retired: a docs fix on its retained release branch,
  // or a re-run of its release, must not publish it again, and a train's other
  // packages still pin.
  if (!existing && declaration.retired.includes(version)) {
    return { move: { kind: 'unchanged', version, reason: 'retired' }, next: declaration }
  }
  if (!existing) {
    const index = lines.findIndex((line) => compareLineVersions(line.version, version) < 0)
    const nextLines = [...lines]
    nextLines.splice(index === -1 ? lines.length : index, 0, pinned)
    return { move: { kind: 'declare', version }, next: { ...declaration, lines: nextLines } }
  }
  if (!isPinnedLine(existing)) return { move: { kind: 'held-in-place', version }, next: declaration }
  if (!request.releasesVersion && existing.ref !== request.ref) {
    return { move: { kind: 'unchanged', version, reason: 'not the version this branch releases yet' }, next: declaration }
  }
  if (existing.ref === request.ref && existing.sha === request.sha) {
    return { move: { kind: 'unchanged', version, reason: 'already pinned to this commit' }, next: declaration }
  }
  if (olderRelease(request, existing)) {
    return { move: { kind: 'unchanged', version, reason: `${existing.ref} releases a later patch` }, next: declaration }
  }
  if (existing.ref === request.ref && !request.changedSince(existing.sha)) {
    return { move: { kind: 'unchanged', version, reason: 'no documented path changed' }, next: declaration }
  }
  const nextLines = lines.map((line) => (line.version === version ? pinned : line))
  return {
    move: { kind: 'move', version, from: { ref: existing.ref, sha: existing.sha } },
    next: { ...declaration, lines: nextLines },
  }
}

function git(...args: string[]): string {
  return execFileSync('git', ['-C', MONOREPO, ...args], { encoding: 'utf-8' }).trim()
}

function readAt(sha: string, file: string): string | null {
  try {
    return execFileSync('git', ['-C', MONOREPO, 'show', `${sha}:${file}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

function changedBetween(from: string, to: string, paths: readonly string[]): boolean {
  try {
    execFileSync('git', ['-C', MONOREPO, 'diff', '--quiet', from, to, '--', ...paths], { stdio: 'ignore' })
    return false
  } catch {
    return true
  }
}

function describe(declaration: VersionsFile, move: PinMove, ref: string, sha: string): string {
  const where = `\`${ref}\` @ \`${sha.slice(0, 12)}\``
  switch (move.kind) {
    case 'declare':
      return `- ${declaration.package} ${move.version}: declared, pinned to ${where}.`
    case 'move':
      return `- ${declaration.package} ${move.version}: pin moved from \`${move.from.ref}\` @ \`${move.from.sha.slice(0, 12)}\` to ${where}.`
    case 'unchanged':
      return `- ${declaration.package} ${move.version}: unchanged (${move.reason}).`
    case 'held-in-place':
      return `- ${declaration.package} ${move.version}: still held in place under \`content/docs/\`; pinning it also removes that folder, by hand.`
  }
}

/**
 * `--object <software>@<version>=<id>`, repeated: records the ids of objects
 * built for those lines, the second step of a publication, after the objects
 * the first step's pins call for have been built and packaged.
 */
function setObjectIds(argv: string[]): void {
  const ids = new Map<string, Record<string, string>>()
  for (let i = 0; i < argv.length; i += 2) {
    const match = argv[i] === '--object' ? /^([a-z0-9/-]+)@(v\d+\.\d+)=([0-9a-f]{12,64})$/.exec(argv[i + 1] ?? '') : null
    if (!match) throw new Error('usage: update-pins.ts --object <software>@<version>=<id>...')
    const [, slug, version, id] = match
    ids.set(`/${slug}`, { ...ids.get(`/${slug}`), [version]: id })
  }
  for (const file of readdirSync(VERSIONS_DIR).filter((name) => name.endsWith('.json')).sort()) {
    const full = path.join(VERSIONS_DIR, file)
    const raw = JSON.parse(readFileSync(full, 'utf-8')) as Record<string, unknown>
    const declaration = parseVersionsFile(file, raw)
    const named = ids.get(declaration.path)
    if (!named) continue
    ids.delete(declaration.path)
    const next = withObjectIds(declaration, named)
    writeFileSync(full, `${JSON.stringify({ ...raw, lines: next.lines }, null, 2)}\n`)
    console.log(`${declaration.path}: ${Object.entries(named).map(([version, id]) => `${version} → ${id}`).join(', ')}`)
  }
  if (ids.size > 0) throw new Error(`no versions file documents ${[...ids.keys()].join(', ')}`)
}

function parseArgs(argv: string[]): { ref: string; sha: string; packages: string[]; summary: string | null } {
  let ref = ''
  let sha = ''
  let summary: string | null = null
  const packages: string[] = []
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]]
    if (value === undefined) throw new Error(`${flag} needs a value`)
    if (flag === '--ref') ref = value
    else if (flag === '--sha') sha = value
    else if (flag === '--package') packages.push(value)
    else if (flag === '--summary') summary = value
    else throw new Error(`unknown argument '${flag}'`)
  }
  if (!ref || !sha || packages.length === 0) {
    throw new Error('usage: update-pins.ts --ref <branch> --sha <commit> --package <dir>... [--summary <file>]')
  }
  return {
    ref,
    sha: git('rev-parse', `${sha}^{commit}`),
    packages,
    summary,
  }
}

if (import.meta.main && process.argv.includes('--object')) {
  setObjectIds(process.argv.slice(2))
} else if (import.meta.main) {
  const { ref, sha, packages, summary } = parseArgs(process.argv.slice(2))
  const forkPoint = git('merge-base', 'HEAD', sha)
  const report: string[] = []
  const tags: string[] = []
  const objects: string[] = []
  let moved = 0
  for (const file of readdirSync(VERSIONS_DIR).filter((name) => name.endsWith('.json')).sort()) {
    const full = path.join(VERSIONS_DIR, file)
    const raw = JSON.parse(readFileSync(full, 'utf-8')) as Record<string, unknown>
    const declaration = parseVersionsFile(file, raw)
    if (declaration.repo) continue
    const packageDir = packageDirOf(declaration)
    if (!packages.includes(path.posix.basename(packageDir))) continue
    const manifest = readAt(sha, `${packageDir}/package.json`)
    if (!manifest) {
      report.push(`- ${declaration.package}: no \`${packageDir}/package.json\` at this commit; nothing pinned.`)
      continue
    }
    if (readAt(sha, `${declaration.paths[0]}/meta.json`) === null) {
      report.push(`- ${declaration.package}: no documentation root at this commit; nothing pinned.`)
      continue
    }
    const { version: packageVersion } = JSON.parse(manifest) as { version: string }
    const forked = readAt(forkPoint, `${packageDir}/package.json`)
    const forkedVersion = forked ? (JSON.parse(forked) as { version: string }).version : null
    const { move, next } = planPin(declaration, {
      ref,
      sha,
      packageVersion,
      releasesVersion: releasesVersion(ref, packageDir, packageVersion, forkedVersion),
      changedSince: (from) => changedBetween(from, sha, declaration.paths),
      versionAt: (at) => {
        const pinnedManifest = readAt(at, `${packageDir}/package.json`)
        return pinnedManifest ? (JSON.parse(pinnedManifest) as { version: string }).version : null
      },
    })
    report.push(describe(declaration, move, ref, sha))
    if (move.kind === 'declare' || move.kind === 'move') {
      // Only `lines` changes; every other field keeps its place and spelling.
      writeFileSync(full, `${JSON.stringify({ ...raw, lines: next.lines }, null, 2)}\n`)
      tags.push(pinTag(packageDir, move.version, sha))
      moved++
      const slug = declaration.path.slice(1)
      objects.push(`${slug}@${move.version}`)
      // The line pushed down from current is rebuilt, so its object stops
      // stating that it is the latest. Held in place, its titles also lose
      // their `(latest)` marker in the same change as the pin.
      const displaced = displacedLine(declaration, next)
      if (displaced) {
        objects.push(`${slug}@${displaced.version}`)
        const folder = path.join(WEBSITE, 'content/docs', slug, displaced.version)
        if (!isPinnedLine(displaced) && existsSync(folder)) {
          const relabelled = await dropCurrencyMarkers(folder)
          if (relabelled.length > 0) git('add', '--', ...relabelled)
        }
        report.push(`- ${declaration.package} ${displaced.version}: no longer current; its object is rebuilt.`)
      }
    }
  }
  const body = [`Documentation lines published from \`${ref}\` @ \`${sha.slice(0, 12)}\`:`, '', ...report].join('\n')
  console.log(body)
  if (summary) writeFileSync(summary, `${body}\n`)
  if (process.env.GITHUB_OUTPUT) {
    writeFileSync(
      process.env.GITHUB_OUTPUT,
      `moved=${moved}\ntags=${tags.join(' ')}\nobjects=${objects.join(' ')}\n`,
      { flag: 'a' },
    )
  }
}
