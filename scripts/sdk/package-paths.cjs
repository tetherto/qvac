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
 * The @qvac/inference engine ships out of the sdk package, and the Python and
 * Kotlin clients are generated from it, version-locked to it, and have no
 * changelog of their own, so commits under those directories belong in the
 * SDK changelog. This widens the PR scan only; version and changelog output
 * still key off the package's own dir.
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
const CHANGELOG_EXTRA_SCAN_DIRS = Object.freeze({
  sdk: Object.freeze([
    'packages/inference',
    'packages/sdk-python',
    'packages/sdk-kotlin'
  ])
})

/**
 * The tag prefix and directory a package released under before it was renamed.
 * Until it has a tag of its own, its changelog and release plan start from the
 * newest old tag, and they also scan the old directory, because git log does
 * not follow a directory rename.
 * @type {Readonly<Record<string, Readonly<{ tagPrefix: string, dir: string }>>>}
 */
const PREVIOUS_NAMES = Object.freeze({
  'sdk-tools': Object.freeze({ tagPrefix: 'cli', dir: 'packages/cli' })
})

function getPackageDir (packageName) {
  if (!packageName || typeof packageName !== 'string') {
    throw new Error('packageName is required')
  }
  return PACKAGE_DIR_OVERRIDES[packageName] || `packages/${packageName}`
}

/**
 * Release tag prefixes for a package, its own first.
 * @param {string} packageName
 * @returns {string[]}
 */
function getTagPrefixes (packageName) {
  const previous = PREVIOUS_NAMES[packageName]
  return previous ? [packageName, previous.tagPrefix] : [packageName]
}

/**
 * The package's own dir plus the dir it had before a rename.
 * @param {string} packageName
 * @returns {string[]}
 */
function getHistoryDirs (packageName) {
  const own = getPackageDir(packageName)
  const previous = PREVIOUS_NAMES[packageName]
  return previous ? [own, previous.dir] : [own]
}

/**
 * All directories whose commits count toward a package's changelog: the
 * package's history dirs plus any CHANGELOG_EXTRA_SCAN_DIRS entries.
 * @param {string} packageName
 * @returns {string[]}
 */
function getChangelogScanDirs (packageName) {
  const extra = CHANGELOG_EXTRA_SCAN_DIRS[packageName] || []
  return [...getHistoryDirs(packageName), ...extra]
}

function getNpmName (packageName) {
  return `@qvac/${packageName}`
}

module.exports = {
  PACKAGE_DIR_OVERRIDES,
  CHANGELOG_EXTRA_SCAN_DIRS,
  PREVIOUS_NAMES,
  getPackageDir,
  getTagPrefixes,
  getHistoryDirs,
  getChangelogScanDirs,
  getNpmName
}
