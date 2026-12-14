// Isolated validation ref: unchanged Gemma integration tests, registry baseline
// versus the instrumented shared-server build. No performance measurements.
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = join(pkg, 'benchmarks/results/apple-diagnostics')
mkdirSync(output, { recursive: true })
const consumer = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'qvac-apple-baseline-'))
process.on('exit', () => rmSync(consumer, { recursive: true, force: true }))
writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true }))
execFileSync(
  'npm',
  [
    'install',
    '--prefix',
    consumer,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '@qvac/llm-llamacpp@0.77.0',
    '@qvac/fabric@0.36.1',
    '@qvac/fabric-darwin-arm64@0.36.1'
  ],
  { stdio: 'inherit' }
)
const modules = join(consumer, 'node_modules')
const baseline = join(modules, '@qvac/llm-llamacpp')
// Only missing non-QVAC test dependencies are linked. The installed production
// dependencies and native providers stay exactly as npm installed them.
for (const name of readdirSync(join(pkg, 'node_modules'))) {
  if (name.startsWith('.') || name === '@qvac') continue
  const target = join(modules, name)
  if (!existsSync(target)) symlinkSync(join(pkg, 'node_modules', name), target, 'dir')
}
mkdirSync(join(baseline, 'test'), { recursive: true })
cpSync(join(pkg, 'test/integration'), join(baseline, 'test/integration'), { recursive: true })
cpSync(join(pkg, 'media'), join(baseline, 'media'), { recursive: true })
symlinkSync(join(pkg, 'test/model'), join(baseline, 'test/model'), 'dir')
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const tests = ['test/integration/gemma4.test.js']
const results = []
for (const [variant, directory] of [
  ['baseline', baseline],
  ['candidate', pkg]
]) {
  for (const test of tests) {
    const log = join(output, variant + '-gemma4.log')
    const fd = openSync(log, 'w')
    const start = Date.now()
    const result = spawnSync('bare', [test], {
      cwd: directory,
      env: { ...process.env, QVAC_SERVER_DIAGNOSTICS: variant === 'candidate' ? '1' : '0' },
      stdio: ['ignore', fd, fd],
      timeout: 15 * 60 * 1000
    })
    closeSync(fd)
    results.push({
      variant,
      test,
      sourceSha256: hash(join(directory, test)),
      exitCode: result.status,
      signal: result.signal,
      error: result.error?.message,
      elapsedMs: Date.now() - start
    })
    console.log(JSON.stringify(results.at(-1)))
    console.log(
      readFileSync(log, 'utf8')
        .split('\n')
        .filter((line) =>
          /QVAC_(MEM|SERVER)_DIAG|^not ok|^# (tests|pass|fail)|^ok [0-9]+ -/.test(line)
        )
        .join('\n')
    )
  }
}
const report = {
  purpose: 'root-cause diagnostics; no performance verdict',
  qvacCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: pkg, encoding: 'utf8' }).trim(),
  platform: process.platform,
  arch: process.arch,
  baseline: { llm: '0.77.0', fabric: '0.36.1' },
  nativeProof: JSON.parse(
    readFileSync(join(pkg, 'prebuilds/darwin-arm64/server-poc-validation.json'), 'utf8')
  ),
  results
}
writeFileSync(join(output, 'validation.json'), JSON.stringify(report, null, 2) + '\n')
if (results.some((r) => r.exitCode !== 0 || r.signal || r.error)) process.exitCode = 1
