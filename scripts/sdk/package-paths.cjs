/**
 * Map changelog/release `--package=` slugs to repo directories.
 * Default: packages/<slug>. Plugins: see PACKAGE_DIR_OVERRIDES.
 */

'use strict'

/** @type {Readonly<Record<string, string>>} */
const PACKAGE_DIR_OVERRIDES = Object.freeze({
  'opencode-plugin': 'plugins/opencode',
  'openclaw-plugin': 'plugins/openclaw'
})

/**
 * Extra directories to scan for changelog PRs beyond a package's own dir.
 * The @qvac/inference engine ships out of the sdk package, and the Python,
 * Kotlin and Swift clients are generated from it, version-locked to it, and have
 * no changelog of their own, so commits under those directories belong in the
 * SDK changelog. This widens the PR scan only; version and changelog output
 * still key off the package's own dir.
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
const CHANGELOG_EXTRA_SCAN_DIRS = Object.freeze({
  sdk: Object.freeze([
    'packages/inference',
    'packages/sdk-python',
    'packages/sdk-kotlin',
    'packages/sdk-swift'
  ])
})

/**
 * The last release tag and the directory a package had before it was renamed.
 * Until it has a tag of its own, its changelog and release plan start from that
 * exact tag. Commits under the old directory count only up to the commit that
 * created the new one, because git log does not follow a directory rename and
 * the old directory can be reused by another package afterwards.
 * @type {Readonly<Record<string, Readonly<{ lastTag: string, dir: string }>>>}
 */
const PREVIOUS_NAMES = Object.freeze({
  'sdk-tools': Object.freeze({ lastTag: 'cli-v0.22.0', dir: 'packages/cli' })
})

function getPackageDir (packageName) {
  if (!packageName || typeof packageName !== 'string') {
    throw new Error('packageName is required')
  }
  return PACKAGE_DIR_OVERRIDES[packageName] || `packages/${packageName}`
}

function runGit (args) {
  return require('node:child_process').execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim()
}

/**
 * The tag a renamed package released under last, or null when the package has
 * no previous name or that tag is not in this clone.
 * @param {string} packageName
 * @returns {string|null}
 */
function getPreviousTag (packageName) {
  const previous = PREVIOUS_NAMES[packageName]
  if (!previous) return null
  try {
    runGit(['rev-parse', '--verify', '--quiet', `refs/tags/${previous.lastTag}`])
    return previous.lastTag
  } catch {
    return null
  }
}

/**
 * All directories whose commits count toward a package's changelog: the
 * package dir plus any CHANGELOG_EXTRA_SCAN_DIRS entries.
 * @param {string} packageName
 * @returns {string[]}
 */
function getChangelogScanDirs (packageName) {
  const extra = CHANGELOG_EXTRA_SCAN_DIRS[packageName] || []
  return [getPackageDir(packageName), ...extra]
}

// The commit that added dir/package.json last, as seen from headRef, or '' when none did.
function createdCommit (dir, headRef) {
  try {
    // log.follow would report a rename as R and find the old dir's first add instead.
    return runGit(['-c', 'log.follow=false', 'log', '-n1', '--diff-filter=A', '--format=%H', headRef, '--', `:(top)${dir}/package.json`])
  } catch {
    return ''
  }
}

/**
 * The git log revisions and directories whose commits count toward a package
 * since baseRef: `dirs` (default: the package dir) over baseRef..headRef, and,
 * for a renamed package, the old dir up to the commit that created the new one.
 * That second range is empty once baseRef is past the rename. A package that
 * took over a renamed package's dir starts after that commit, since the
 * renamed package keeps the history before it.
 * @param {string} packageName
 * @param {string|null} baseRef
 * @param {{ headRef?: string, dirs?: string[] }} [options]
 * @returns {Array<{ revs: string[], dirs: string[] }>}
 */
function getHistoryScopes (packageName, baseRef, options = {}) {
  const own = getPackageDir(packageName)
  const headRef = options.headRef || 'HEAD'
  const revs = baseRef ? [`${baseRef}..${headRef}`] : [headRef]
  const movedOut = Object.keys(PREVIOUS_NAMES).find((name) => PREVIOUS_NAMES[name].dir === own)
  if (movedOut) {
    const created = createdCommit(getPackageDir(movedOut), headRef)
    // Parents only: a squash merge adds the new package and rewrites the reused dir in one commit.
    if (created) revs.push(`^${created}^@`)
  }
  const scopes = [{ revs, dirs: options.dirs || [own] }]
  const previous = PREVIOUS_NAMES[packageName]
  if (!previous || !baseRef) return scopes
  const created = createdCommit(own, headRef)
  scopes.push({ revs: [`${baseRef}..${created || headRef}`], dirs: [previous.dir] })
  return scopes
}

function getNpmName (packageName) {
  return `@qvac/${packageName}`
}

module.exports = {
  PACKAGE_DIR_OVERRIDES,
  CHANGELOG_EXTRA_SCAN_DIRS,
  PREVIOUS_NAMES,
  getPackageDir,
  getChangelogScanDirs,
  getPreviousTag,
  getHistoryScopes,
  getNpmName
}
