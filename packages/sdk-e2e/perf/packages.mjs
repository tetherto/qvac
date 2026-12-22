// npm helpers the desktop and mobile perf setups share: the candidate packed from this checkout and a release's
// publish date.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packages = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

// npm.cmd needs a shell on Windows, which joins arguments unquoted: quote paths, and run nothing else through one.
export function run(cmd, argv, cwd) {
  const shell = cmd === 'npm.cmd'
  const quoted = shell ? argv.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : argv
  return execFileSync(cmd, quoted, { cwd, stdio: ['ignore', 'pipe', 'inherit'], shell }).toString()
}

// deps: tarballs to build against, such as a release's @qvac/inference that is not published yet.
function pack(pkg, out, deps = []) {
  const cwd = join(packages, pkg)
  run(npm, ['install', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', ...deps], cwd)
  run(npm, ['run', 'build'], cwd)
  return join(
    out,
    JSON.parse(run(npm, ['pack', '--ignore-scripts', '--json', '--pack-destination', out], cwd))[0]
      .filename
  )
}

// @qvac/sdk and @qvac/inference packed from this checkout into <dir>/tgz once per run, replacing older tarballs, so a
// rerun after a code change measures the new code.
let tarballs
export function candidateTarballs(dir) {
  if (tarballs) return tarballs
  const out = join(dir, 'tgz')
  mkdirSync(out, { recursive: true })
  for (const f of readdirSync(out)) if (/^qvac-(inference|sdk)-\d/.test(f)) rmSync(join(out, f))
  const inference = pack('inference', out)
  tarballs = { inference, sdk: pack('sdk', out, [inference]) }
  return tarballs
}

// @qvac/test-suite packed from this checkout into <dir>/tgz, as sdk-e2e.yml builds the e2e app with: the published
// release can lag the repository's app template. Packed once per run, replacing an older tarball, so the app is built
// from the source probeHash() records.
let testSuite
export function testSuiteTarball(dir) {
  if (testSuite) return testSuite
  const out = join(dir, 'tgz')
  mkdirSync(out, { recursive: true })
  for (const f of readdirSync(out)) if (f.startsWith('qvac-test-suite-')) rmSync(join(out, f))
  testSuite = pack('test-suite', out)
  return testSuite
}

const view = (spec, field) => JSON.parse(run(npm, ['view', spec, field, '--json']) || 'null')

// A @qvac/sdk version or dist-tag's version and the date its tree is installed as of: its publish date, or later when
// a @qvac dependency it asks for was not published yet. A release train can publish the SDK before its engine.
export function release(spec) {
  if (!/^[\w.+-]+$/.test(spec)) throw new Error(`expected a version or dist-tag, got ${spec}`)
  const version = [].concat(view(`@qvac/sdk@${spec}`, 'version')).pop()
  let published = view('@qvac/sdk', 'time')[version]
  const dependencies = view(`@qvac/sdk@${version}`, 'dependencies') ?? {}
  for (const [name, range] of Object.entries(dependencies)) {
    if (!name.startsWith('@qvac/')) continue
    const times = view(name, 'time')
    const first = []
      .concat(view(`${name}@${range}`, 'version') ?? [])
      .map((v) => times[v])
      .sort()[0]
    if (!first)
      throw new Error(`@qvac/sdk@${version} asks for ${name}@${range}, which npm does not have`)
    if (first > published) published = first
  }
  return { version, published }
}
