// The release uses its own reviewed npm workspace lock, not a mutable npm install.
import assert from 'node:assert/strict'
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  copyFileSync,
  existsSync,
  realpathSync,
  symlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const workspaces = ['packages/inference', 'packages/sdk']
const fields = [
  'name',
  'version',
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta'
]
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
const canonical = (value) =>
  JSON.stringify(value, (_, entry) =>
    entry && !Array.isArray(entry) && typeof entry === 'object'
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
      : entry
  )
const esbuildAlias = (arch, version) =>
  `swift-esbuild-darwin-${arch}-${version.replaceAll('.', '-')}`
function releaseOverrides(sdk) {
  const overrides = { ...(sdk.overrides || {}) }
  if (overrides['@electron/rebuild']) {
    overrides['@electron/rebuild'] = {
      '.': overrides['@electron/rebuild'],
      '@electron/node-gyp': '10.2.0-electron.2'
    }
  }
  return overrides
}

export function linkEsbuildBinaries(directory, lock) {
  for (const [path, entry] of Object.entries(lock.packages).filter(([path]) =>
    path.endsWith('/esbuild')
  )) {
    for (const arch of ['arm64', 'x64']) {
      const target = join(directory, 'node_modules', esbuildAlias(arch, entry.version))
      const metadata = read(join(target, 'package.json'))
      assert.equal(metadata.name, `@esbuild/darwin-${arch}`, 'esbuild binary name mismatch')
      assert.equal(metadata.version, entry.version, 'esbuild binary version mismatch')
      const link = join(directory, path, 'node_modules/@esbuild', `darwin-${arch}`)
      if (existsSync(link)) {
        assert.equal(realpathSync(link), realpathSync(target), 'unexpected esbuild binary link')
      } else {
        mkdirSync(dirname(link), { recursive: true })
        symlinkSync(relative(dirname(link), target), link)
      }
    }
  }
}

export function validateReleaseLock(directory, manifest, lock, readManifest = read) {
  assert.equal(lock.lockfileVersion, 3, 'release lock must use lockfileVersion 3')
  assert.equal(
    canonical(manifest.overrides || {}),
    canonical(releaseOverrides(readManifest(join(directory, 'packages/sdk/package.json')))),
    'release override manifest drift; refresh the lock'
  )
  for (const field of ['name', 'version', 'dependencies', 'workspaces']) {
    assert.equal(
      canonical(lock.packages[''][field] || (field === 'dependencies' ? {} : undefined)),
      canonical(manifest[field] || (field === 'dependencies' ? {} : undefined)),
      'release root manifest drift; refresh the lock'
    )
  }
  for (const workspace of workspaces) {
    const source = readManifest(join(directory, workspace, 'package.json'))
    const pinned = lock.packages[workspace]
    assert.ok(pinned, 'missing release workspace')
    for (const field of fields) {
      assert.equal(
        canonical(source[field]),
        canonical(pinned[field]),
        `${workspace} manifest drift; refresh the release lock (${field})`
      )
    }
  }
  for (const [path, entry] of Object.entries(lock.packages)) {
    assert.ok(
      !path.startsWith('/') && !path.includes('\\') && !path.split('/').includes('..'),
      'unsafe path in release lock'
    )
    if (path === '' || workspaces.includes(path)) continue
    if (entry.link) {
      assert.ok(workspaces.includes(entry.resolved), 'unexpected workspace link in release lock')
      continue
    }
    assert.match(
      entry.resolved || '',
      /^https:\/\/registry\.npmjs\.org\/[^?#]+\.tgz$/,
      'untrusted registry download in release lock'
    )
    assert.match(
      entry.integrity || '',
      /^sha512-[A-Za-z0-9+/]{86}==$/,
      'missing SHA-512 integrity in release lock'
    )
    if (path.endsWith('/esbuild')) {
      for (const arch of ['arm64', 'x64']) {
        assert.equal(
          manifest.dependencies[esbuildAlias(arch, entry.version)],
          `npm:@esbuild/darwin-${arch}@${entry.version}`,
          'missing locked esbuild binary version; refresh the release lock'
        )
      }
    }
  }
}

function npm(args, directory) {
  assert.equal(
    execFileSync('npm', ['--version', '--logs-dir=/dev/null'], { encoding: 'utf8' }).trim(),
    '11.20.0',
    'release lock requires npm 11.20.0'
  )
  const config = mkdtempSync(join(tmpdir(), 'swift-npm-config-'))
  try {
    for (const name of ['user', 'global']) writeFileSync(join(config, name), '')
    execFileSync(
      'npm',
      [...args, '--ignore-scripts', '--no-audit', '--no-fund', '--logs-dir=/dev/null'],
      {
        cwd: directory,
        stdio: 'inherit',
        env: {
          ...process.env,
          NPM_CONFIG_USERCONFIG: join(config, 'user'),
          NPM_CONFIG_GLOBALCONFIG: join(config, 'global')
        }
      }
    )
  } finally {
    rmSync(config, { recursive: true, force: true })
  }
}

// Refresh is a maintainer operation. CI's install mode never resolves or changes this lock.
async function refresh() {
  const scratch = mkdtempSync(join(tmpdir(), 'swift-release-lock-'))
  try {
    for (const workspace of workspaces) {
      mkdirSync(join(scratch, workspace), { recursive: true })
      copyFileSync(join(root, workspace, 'package.json'), join(scratch, workspace, 'package.json'))
    }
    const sdk = read(join(root, 'packages/sdk/package.json'))
    const overrides = releaseOverrides(sdk)
    const manifest = {
      name: 'qvac-swift-release-build',
      version: '0.0.0',
      private: true,
      workspaces,
      dependencies: {},
      overrides
    }
    write(join(scratch, 'package.json'), manifest)
    npm(['install', '--package-lock-only', '--install-strategy=nested'], scratch)
    const initial = read(join(scratch, 'package-lock.json'))
    const locked = (name) =>
      initial.packages[`packages/sdk/node_modules/${name}`] ||
      initial.packages[`node_modules/${name}`]
    for (const name of Object.keys(sdk.dependencies).filter(
      (name) => name.startsWith('@qvac/') && name !== '@qvac/inference'
    )) {
      const version = locked(name)?.version
      assert.ok(version, `no locked SDK dependency ${name}`)
      const response = await fetch(
        `https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`
      )
      assert.ok(response.ok, `could not read ${name}@${version}`)
      const metadata = await response.json()
      const host = metadata.imports?.['#host-addon']
      const names = []
      const collect = (value) => {
        if (typeof value === 'string' && /^@qvac\/[a-z0-9-]+$/.test(value)) names.push(value)
        else if (value && typeof value === 'object') Object.values(value).forEach(collect)
      }
      collect(host?.ios)
      collect(host?.darwin)
      for (const native of names) {
        assert.ok(
          !manifest.dependencies[native] || manifest.dependencies[native] === version,
          `conflicting native versions for ${native}`
        )
        manifest.dependencies[native] = version
      }
    }
    // Optional packages are omitted during the cross-architecture install. These
    // binaries are explicit so either macOS runner architecture can execute tsx.
    const esbuildVersions = new Set(
      Object.entries(initial.packages)
        .filter(([path]) => path.endsWith('/esbuild'))
        .map(([, entry]) => entry.version)
    )
    for (const version of esbuildVersions) {
      for (const arch of ['arm64', 'x64']) {
        manifest.dependencies[esbuildAlias(arch, version)] =
          `npm:@esbuild/darwin-${arch}@${version}`
      }
    }
    manifest.dependencies = Object.fromEntries(
      Object.entries(manifest.dependencies).sort(([a], [b]) => a.localeCompare(b))
    )
    write(join(scratch, 'package.json'), manifest)
    npm(['install', '--package-lock-only', '--install-strategy=nested', '--force'], scratch)
    const lock = read(join(scratch, 'package-lock.json'))
    validateReleaseLock(root, manifest, lock)
    mkdirSync(join(here, 'release-dependencies'), { recursive: true })
    write(join(here, 'release-dependencies/package.json'), manifest)
    copyFileSync(
      join(scratch, 'package-lock.json'),
      join(here, 'release-dependencies/package-lock.json')
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

// CI's workspace, published and train installs rewrite package.json before
// verify:deps. Compare the four files from the same checked-out commit.
function checkCommittedLock() {
  const committed = (path) =>
    JSON.parse(
      execFileSync('git', ['show', 'HEAD:' + relative(root, path).replaceAll('\\', '/')], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024
      })
    )
  validateReleaseLock(
    root,
    committed(join(here, 'release-dependencies/package.json')),
    committed(join(here, 'release-dependencies/package-lock.json')),
    committed
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'refresh') await refresh()
  else if (process.argv[2] === 'check') checkCommittedLock()
  else if (process.argv[2] === 'install') {
    const manifest = read(join(here, 'release-dependencies/package.json'))
    const lock = read(join(here, 'release-dependencies/package-lock.json'))
    validateReleaseLock(root, manifest, lock)
    write(join(root, 'package.json'), manifest)
    write(join(root, 'package-lock.json'), lock)
    // --force permits the explicitly locked iOS and both macOS architecture
    // packages. It does not bypass integrity checks; scripts and optional
    // platform downloads remain disabled. No dependency resolution occurs here.
    npm(['ci', '--install-strategy=nested', '--force', '--omit=optional'], root)
    linkEsbuildBinaries(root, lock)
  } else throw new Error('usage: release-dependencies.mjs check | refresh | install')
}
