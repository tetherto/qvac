// Fails when a shipped JavaScript file hides a `require` from
// `bare-module-lexer`, the scanner `bare-pack` uses to walk the module graph.
//
// Two ways to hide one:
// - A lexer desync is invisible at build time: `bare-pack` exits 0 and writes
//   a bundle that silently omits every module discovered after the desync
//   point. The omission only surfaces on device, as `MODULE_NOT_FOUND` for a
//   module that is plainly present in the published tarball.
// - A computed specifier. The lexer records only string literals, so
//   `require(name)`, `require.resolve(name)`, `require.addon(dir)` and
//   `require.addon.resolve(dir)` name nothing it can follow and do not work
//   bundled. `require.addon()` with no argument means `'.'` and is fine.
//
// Usage: node scripts/ci/check-bundler-requires.mjs [packageDir]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const LEXER_PACKAGE = 'bare-module-lexer'
// The mobile app bundle is produced by the `bare-pack` of the `bare-stow` that
// @qvac/sdk depends on, so the lexer has to be the one that bare-pack resolves. Reading it out of
// an ambient `node_modules` picks up whatever version happens to be hoisted
// nearby, and the desync this check hunts for differs between lexer releases.
// @qvac/sdk-tools' engines.node is the Node floor that lexer's native addon needs;
// below it the addon aborts the process instead of throwing.
const SDK_MANIFEST_PATH = fileURLToPath(new URL('../../packages/sdk/package.json', import.meta.url))
const CLI_MANIFEST_PATH = fileURLToPath(new URL('../../packages/sdk-tools/package.json', import.meta.url))
const REQUIRE_PATTERN = /require\(\s*['"]([^'"]+)['"]\s*\)/g
// A require-family call whose first argument is not a plain string literal.
// Template literals count as computed: the lexer does not follow them. The
// lookahead also rejects whitespace, or `\s*` would backtrack to match
// `require( 'x')`.
const COMPUTED_REQUIRE_PATTERN =
  /(?<![\w$.])require(?:\.addon)?(?:\.resolve)?\s*\(\s*(?![\s'")])/g
const COMMENT_PATTERN = /\/\*[\s\S]*?\*\/|(?<![:'"\\])\/\/[^\n]*/g
// Directory names that never enter a mobile bundle. Generators under `scripts/`
// and fixtures under `test/` embed require-looking strings in output text
// (scanning them produced false positives across six packages); the rest are
// build outputs, dev-only trees, or native sources. Every other directory is
// walked, so multi-directory runtime graphs (e.g. asr-ggml's `engines/`) are
// covered.
const EXCLUDED_DIRECTORY_NAMES = new Set([
  'node_modules',
  'scripts',
  'test',
  'tests',
  'benchmarks',
  'examples',
  'build',
  'prebuilds',
  'dist',
  'coverage',
  'addon'
])
const EXIT_HIDDEN_REQUIRE = 1
const EXIT_INFRASTRUCTURE = 2

function packageDirectory() {
  return path.resolve(process.argv[2] ?? '.')
}

function isScript(name) {
  return name.endsWith('.js') || name.endsWith('.cjs')
}

function isExcludedDirectory(name) {
  return name.startsWith('.') || EXCLUDED_DIRECTORY_NAMES.has(name)
}

function collectScripts(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return isExcludedDirectory(entry.name) ? [] : collectScripts(entryPath)
    }
    return entry.isFile() && isScript(entry.name) ? [entryPath] : []
  })
}

function readManifest(manifestPath) {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
}

function readBundlerRequirements() {
  return {
    bundlerSpec: `bare-stow@${readManifest(SDK_MANIFEST_PATH).dependencies['bare-stow']}`,
    nodeRange: readManifest(CLI_MANIFEST_PATH).engines.node
  }
}

function installBundler(bundlerSpec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundler-requires-'))
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'bundler-requires', private: true })
  )
  const result = spawnSync(
    'npm',
    ['install', '--no-save', '--no-audit', '--no-fund', '--prefix', root, bundlerSpec, 'semver'],
    { encoding: 'utf8' }
  )
  if (result.status !== 0) {
    throw new Error(`failed to install ${bundlerSpec}: ${result.stderr || result.stdout}`)
  }
  return installedManifest(path.join(root, 'node_modules', 'bare-stow'), 'bare-pack')
}

/** The package.json of `name` as Node resolves it from `fromDir`, nested or hoisted. */
function installedManifest(fromDir, name) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name, 'package.json')
    if (fs.existsSync(candidate)) return candidate
    if (path.dirname(dir) === dir) throw new Error(`${name} is not installed under ${fromDir}`)
  }
}

function assertNodeCanLoadLexer(bundlerManifest, nodeRange) {
  const semver = createRequire(bundlerManifest)('semver')
  if (semver.satisfies(process.versions.node, nodeRange)) return
  throw new Error(
    `${LEXER_PACKAGE} needs Node ${nodeRange} (its native addon aborts on older Node); ` +
      `running on v${process.versions.node}`
  )
}

function loadLexer() {
  const { bundlerSpec, nodeRange } = readBundlerRequirements()
  const bundlerManifest = installBundler(bundlerSpec)
  assertNodeCanLoadLexer(bundlerManifest, nodeRange)
  const lexerPath = createRequire(bundlerManifest).resolve(LEXER_PACKAGE)
  const lexer = createRequire(import.meta.url)(lexerPath)
  const version = JSON.parse(
    fs.readFileSync(path.join(path.dirname(lexerPath), 'package.json'), 'utf8')
  ).version
  process.stdout.write(`Using ${LEXER_PACKAGE}@${version} as resolved by ${bundlerSpec}.\n`)
  return lexer
}

function writtenSpecifiers(source) {
  return [...source.matchAll(REQUIRE_PATTERN)].map((match) => match[1])
}

function relativeOnly(specifiers) {
  return new Set(specifiers.filter((specifier) => specifier.startsWith('.')))
}

function lexedSpecifiers(lex, source) {
  return lex(Buffer.from(source)).imports.map((entry) => entry.specifier)
}

function hiddenSpecifiers(lex, scriptPath) {
  const source = fs.readFileSync(scriptPath, 'utf8')
  const lexed = relativeOnly(lexedSpecifiers(lex, source))
  return [...relativeOnly(writtenSpecifiers(source))].filter((specifier) => !lexed.has(specifier))
}

function reportHidden(directory, scriptPath, specifiers) {
  const relativePath = path.relative(directory, scriptPath)
  for (const specifier of specifiers) {
    process.stderr.write(
      `::error file=${relativePath}::require('${specifier}') is invisible to bare-module-lexer, ` +
        'so bare-pack will leave it out of the mobile app bundle\n'
    )
  }
}

// Comments are blanked rather than removed so match offsets keep their lines.
export function computedRequireLines(source) {
  const code = source.replace(COMMENT_PATTERN, (comment) => comment.replace(/[^\n]/g, ' '))
  return [...code.matchAll(COMPUTED_REQUIRE_PATTERN)].map(
    (match) => code.slice(0, match.index).split('\n').length
  )
}

function reportComputed(directory, scriptPath, lines) {
  const relativePath = path.relative(directory, scriptPath)
  for (const line of lines) {
    process.stderr.write(
      `::error file=${relativePath},line=${line}::require with a computed specifier is ` +
        'invisible to bare-module-lexer and does not work bundled; use a string literal ' +
        '(an "imports" map entry such as "#host-addon" picks per host)\n'
    )
  }
}

function countHidden(lex, directory, scripts) {
  let hidden = 0
  for (const scriptPath of scripts) {
    const specifiers = hiddenSpecifiers(lex, scriptPath)
    const computed = computedRequireLines(fs.readFileSync(scriptPath, 'utf8'))
    if (specifiers.length > 0) reportHidden(directory, scriptPath, specifiers)
    if (computed.length > 0) reportComputed(directory, scriptPath, computed)
    hidden += specifiers.length + computed.length
  }
  return hidden
}

function checkPackage() {
  const directory = packageDirectory()
  if (!fs.existsSync(path.join(directory, 'package.json'))) {
    throw new Error(`no package.json in ${directory}`)
  }
  const lex = loadLexer()
  const scripts = collectScripts(directory)
  const hidden = countHidden(lex, directory, scripts)
  process.stdout.write(
    `Checked ${scripts.length} script(s) in ${path.basename(directory)}: ` +
      `${hidden} require(s) hidden from the bundler.\n`
  )
  return hidden === 0 ? 0 : EXIT_HIDDEN_REQUIRE
}

// Exit codes: 0 = clean, 1 = a require is hidden from the bundler,
// 2 = the check itself could not run (install/lexer/package resolution) —
// callers must not report an infrastructure failure as a bundler omission.
function main() {
  try {
    process.exit(checkPackage())
  } catch (error) {
    process.stderr.write(`::error::check-bundler-requires could not run: ${error.message}\n`)
    process.exit(EXIT_INFRASTRUCTURE)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
