// Installs the two SDK versions side by side for the perf A/B.
// Usage: node perf/setup.mjs [--dir perf-out] [--baseline latest] [--candidate local|<npm spec>] [--python]
// Baseline: an npm release with its whole dependency tree as of its publish date.
// Candidate: @qvac/sdk and @qvac/inference packed from this checkout into <dir>/tgz on every run.
// --python also installs tetherto-qvac-sdk into <arm>/venv: the same version from PyPI, or built from this checkout.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const packages = resolve(here, '../..')
const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: 'perf-out' },
    baseline: { type: 'string', default: 'latest' },
    candidate: { type: 'string', default: 'local' },
    python: { type: 'boolean', default: false }
  }
})
const dir = resolve(args.dir)
const models = process.env.QVAC_PERF_MODELS || join(homedir(), '.qvac', 'models')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
// npm.cmd needs a shell on Windows, which joins arguments unquoted: quote paths, and run nothing else through one.
function run(cmd, argv, cwd) {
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

// Packed once per run, replacing older tarballs, so a rerun after a code change measures the new code.
let tarballs
function candidateTarballs() {
  if (tarballs) return tarballs
  const out = join(dir, 'tgz')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const inference = pack('inference', out)
  tarballs = { inference, sdk: pack('sdk', out, [inference]) }
  return tarballs
}

function release(spec) {
  if (!/^[\w.+-]+$/.test(spec)) throw new Error(`expected a version or dist-tag, got ${spec}`)
  const version = []
    .concat(JSON.parse(run(npm, ['view', `@qvac/sdk@${spec}`, 'version', '--json'])))
    .pop()
  const published = JSON.parse(run(npm, ['view', '@qvac/sdk', 'time', '--json']))[version]
  return { version, published }
}

function du(path) {
  if (!existsSync(path) || path.endsWith('.package-lock.json')) return 0 // npm's install record, not a package
  const s = statSync(path)
  return s.isDirectory() ? readdirSync(path).reduce((sum, f) => sum + du(join(path, f)), 0) : s.size
}

// Installs, outside --before, bare-performance 2 (no release before February 2026) and the Bare runtime the SDK
// worker runs. Returns its version, or undefined when npm lacks it and run.mjs skips Bare.
function bareLeg(root) {
  const sdk = createRequire(join(root, 'node_modules', '@qvac', 'sdk', 'package.json'))
  const { bare } = sdk('bare-sidecar/versions')
  const versions = JSON.parse(run(npm, ['view', 'bare-runtime', 'versions', '--json']))
  const published = versions.includes(bare)
  const extras = ['bare-performance@2', ...(published ? [`bare-runtime@${bare}`] : [])]
  run(npm, ['install', '--no-save', '--no-audit', '--no-fund', ...extras], root)
  if (!published) {
    console.warn(`npm has no bare-runtime ${bare}; skipping the Bare leg`)
    return undefined
  }
  // npm leaves the binary without the execute bit that bare's launcher would set.
  chmodSync(createRequire(join(root, 'package.json'))('bare-runtime')(), 0o755)
  return bare
}

function python(root, version, local) {
  run(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'venv', join(root, 'venv')])
  const py = join(root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const pip = (...argv) => run(py, ['-m', 'pip', 'install', '-q', ...argv])
  if (local) {
    const pkg = join(packages, 'sdk-python')
    pip('-e', `${pkg}[gen]`)
    run(py, [join(pkg, 'scripts', 'generate.py')])
    pip('--force-reinstall', '--no-deps', pkg)
  } else {
    // PyPI publishes after npm and has skipped versions: a release PyPI answers 404 for is skipped, and setup.json
    // records why. An unreachable PyPI throws, as does any other install error.
    const status = run(py, [
      '-c',
      [
        'import sys, urllib.error, urllib.request',
        'try:',
        `    print(urllib.request.urlopen('https://pypi.org/pypi/tetherto-qvac-sdk/${version}/json').status)`,
        'except urllib.error.HTTPError as e:',
        '    print(e.code)'
      ].join('\n')
    ]).trim()
    if (status === '404') {
      const skipped = `tetherto-qvac-sdk ${version} is not on PyPI`
      console.warn(`${skipped}; skipping the Python leg`)
      return { skipped }
    }
    pip(`tetherto-qvac-sdk==${version}`)
  }
  cpSync(join(here, 'probe.py'), join(root, 'probe.py'))
  return {
    size: du(
      run(py, [
        '-c',
        'import os, tetherto.qvac_sdk as p; print(os.path.dirname(p.__file__))'
      ]).trim()
    )
  }
}

function install(arm, spec) {
  const root = join(dir, arm)
  rmSync(root, { recursive: true, force: true })
  mkdirSync(join(root, 'home'), { recursive: true })
  cpSync(join(here, 'null-plugin'), join(root, 'null-plugin'), { recursive: true })
  const local = spec === 'local' && candidateTarballs()
  const pinned = !local && release(spec)
  const pkg = {
    name: 'qvac-perf', // the same in both arms, so sizes differ only by what is installed
    private: true,
    type: 'module',
    dependencies: {
      '@qvac/sdk': local ? `file:${local.sdk}` : pinned.version,
      'qvac-perf-null-plugin': 'file:./null-plugin'
    },
    ...(local && { overrides: { '@qvac/inference': `file:${local.inference}` } })
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2))
  // Written here, not committed: a package.json in the repository makes nx count every project as affected.
  writeFileSync(
    join(root, 'null-plugin', 'package.json'),
    JSON.stringify({
      name: 'qvac-perf-null-plugin',
      private: true,
      type: 'module',
      exports: { './plugin': './plugin.js' }
    })
  )
  const before = pinned ? [`--before=${pinned.published}`] : []
  run(npm, ['install', '--install-links', '--no-audit', '--no-fund', ...before], root)
  const installed = du(join(root, 'node_modules'))
  const bare = bareLeg(root)
  writeFileSync(
    join(root, 'qvac.config.json'),
    JSON.stringify({
      cacheDirectory: models,
      plugins: [
        '@qvac/sdk/llamacpp-completion/plugin',
        '@qvac/sdk/llamacpp-embedding/plugin',
        'qvac-perf-null-plugin/plugin'
      ]
    })
  )
  cpSync(join(here, 'probe.mjs'), join(root, 'probe.mjs'))
  run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { bundleSdk } from '@qvac/sdk/commands'; await bundleSdk({ configPath: 'qvac.config.json', hosts: ['${process.platform}-${process.arch}'] })`
    ],
    root
  )
  const packed = JSON.parse(
    run(
      npm,
      ['pack', local ? local.sdk : `@qvac/sdk@${pinned.version}`, '--dry-run', '--json'],
      root
    )
  )[0]
  const client = args.python ? python(root, packed.version, local) : {}
  return {
    spec,
    version: packed.version,
    ...(client.skipped && { pythonSkipped: client.skipped }),
    published: pinned?.published,
    bare,
    size: {
      sdkPack: packed.size,
      sdkUnpacked: packed.unpackedSize,
      installed,
      worker: du(join(root, 'qvac')),
      ...(client.size != null && { pythonClient: client.size })
    }
  }
}

const meta = {
  baseline: install('baseline', args.baseline),
  candidate: install('candidate', args.candidate)
}
writeFileSync(join(dir, 'setup.json'), JSON.stringify(meta, null, 2))
console.log(JSON.stringify(meta, null, 2))
