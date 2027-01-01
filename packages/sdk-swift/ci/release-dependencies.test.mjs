import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const read = (name) =>
  JSON.parse(readFileSync(new URL('./release-dependencies/' + name, import.meta.url), 'utf8'))

test('the nested worker can resolve undeclared and optional imports from the release root', () => {
  const { packages } = read('package-lock.json')
  const { dependencies } = read('package.json')
  for (const name of ['hypercore-crypto', 'quickbit-native', 'simdle-native']) {
    const entry = packages['node_modules/' + name]
    assert.match(dependencies[name] || '', /^\d+\.\d+\.\d+$/, name)
    assert.equal(entry.version, dependencies[name])
    assert.ok(!entry.optional && !entry.devOptional && !entry.link)
  }
})

test('the checked-in release lock resolves the local inference workspace', async () => {
  const { validateLockedPackages } = await import('./release-dependencies.mjs')
  const manifest = read('package.json')
  const lock = read('package-lock.json')
  validateLockedPackages(manifest, lock)
  for (const path of [
    'node_modules/@qvac/inference',
    'packages/sdk/node_modules/@qvac/inference',
    'packages/node_modules/@qvac/inference'
  ]) {
    const shadowed = structuredClone(lock)
    shadowed.packages[path] = { version: lock.packages['packages/inference'].version }
    assert.throws(() => validateLockedPackages(manifest, shadowed), /local inference workspace/)
  }
})

test('Apple runtimes must survive omission of optional dependencies across both workspaces', async () => {
  const { validateLockedPackages, appleDependencies } = await import('./release-dependencies.mjs')
  const manifest = read('package.json')
  const lock = read('package-lock.json')
  const fabric = 'node_modules/@qvac/fabric'
  const version = lock.packages[fabric].version
  // Before the refresh promotes Fabric, it is only reachable through an addon.
  const nested = 'packages/inference/node_modules/@qvac/llm-llamacpp/' + fabric
  const initial = { packages: { [nested]: lock.packages[fabric] } }
  const required = appleDependencies(initial)
  for (const suffix of ['', '-ios', '-darwin-arm64', '-darwin-x64']) {
    const path = fabric + suffix
    assert.equal(required['@qvac/fabric' + suffix], version)
    const saved = lock.packages[path]
    for (const invalid of [
      undefined,
      { ...saved, optional: true },
      { ...saved, version: '0.0.0' }
    ]) {
      if (invalid) lock.packages[path] = invalid
      else delete lock.packages[path]
      assert.throws(() => validateLockedPackages(manifest, lock), /Apple dependency|native version/)
    }
    lock.packages[path] = saved
  }
  lock.packages[nested] = { ...lock.packages[fabric], version: '0.0.0' }
  assert.throws(() => validateLockedPackages(manifest, lock), /native version/)
})

test('each locked esbuild gets its own matching binaries without running install scripts', async () => {
  const { linkEsbuildBinaries } = await import('./release-dependencies.mjs')
  const root = mkdtempSync(join(tmpdir(), 'swift-esbuild-'))
  try {
    const packages = {}
    for (const [parent, version] of [
      ['sdk', '0.27.7'],
      ['sdk/node_modules/tsx', '0.28.2']
    ]) {
      const path = `packages/${parent}/node_modules/esbuild`
      mkdirSync(join(root, path), { recursive: true })
      packages[path] = { version }
      for (const arch of ['arm64', 'x64']) {
        const alias = `swift-esbuild-darwin-${arch}-${version.replaceAll('.', '-')}`
        const directory = join(root, 'node_modules', alias)
        mkdirSync(directory, { recursive: true })
        writeFileSync(
          join(directory, 'package.json'),
          JSON.stringify({ name: `@esbuild/darwin-${arch}`, version })
        )
      }
    }
    linkEsbuildBinaries(root, { packages })
    for (const [path, entry] of Object.entries(packages)) {
      const linked = JSON.parse(
        readFileSync(join(root, path, 'node_modules/@esbuild/darwin-arm64/package.json'))
      )
      assert.equal(linked.version, entry.version)
    }
    writeFileSync(
      join(root, 'node_modules/swift-esbuild-darwin-arm64-0-28-2/package.json'),
      JSON.stringify({ name: '@esbuild/darwin-arm64', version: '0.27.7' })
    )
    assert.throws(() => linkEsbuildBinaries(root, { packages }), /binary version/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('release dependency lock accepts the canonical manifests and rejects dependency drift or unverified downloads', async () => {
  const { validateReleaseLock } = await import('./release-dependencies.mjs')
  const root = mkdtempSync(join(tmpdir(), 'swift-lock-'))
  try {
    for (const name of ['sdk', 'inference']) {
      mkdirSync(join(root, 'packages', name), { recursive: true })
      writeFileSync(
        join(root, 'packages', name, 'package.json'),
        JSON.stringify({
          name: '@qvac/' + name,
          version: '1.2.3',
          dependencies: { example: '^1.0.0' }
        })
      )
    }
    const manifest = {
      name: 'swift-release-build',
      private: true,
      version: '0.0.0',
      workspaces: ['packages/inference', 'packages/sdk'],
      dependencies: {}
    }
    const lock = {
      lockfileVersion: 3,
      packages: {
        '': { name: manifest.name, version: manifest.version, workspaces: manifest.workspaces },
        'packages/sdk': {
          name: '@qvac/sdk',
          version: '1.2.3',
          dependencies: { example: '^1.0.0' }
        },
        'packages/inference': {
          name: '@qvac/inference',
          version: '1.2.3',
          dependencies: { example: '^1.0.0' }
        },
        'node_modules/example': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz',
          integrity: 'sha512-' + Buffer.alloc(64).toString('base64')
        },
        'node_modules/@qvac/sdk': { resolved: 'packages/sdk', link: true },
        'node_modules/@qvac/inference': { resolved: 'packages/inference', link: true }
      }
    }
    validateReleaseLock(root, manifest, lock)
    for (const workspace of ['packages/sdk', 'packages/inference']) {
      const stale = structuredClone(lock)
      stale.packages[workspace].version += '-stale'
      assert.throws(
        () => validateReleaseLock(root, manifest, stale),
        /manifest drift.*version.*npm@11\.20\.0 .*release-dependencies\.mjs refresh/
      )
    }
    const changed = structuredClone(lock)
    changed.packages['packages/sdk'].dependencies.example = '^2.0.0'
    assert.throws(() => validateReleaseLock(root, manifest, changed), /manifest|refresh/)
    const unsafe = structuredClone(lock)
    unsafe.packages['node_modules/example'].resolved = 'https://evil.example/package.tgz'
    assert.throws(() => validateReleaseLock(root, manifest, unsafe), /registry|download/)
    const unhashed = structuredClone(lock)
    delete unhashed.packages['node_modules/example'].integrity
    assert.throws(() => validateReleaseLock(root, manifest, unhashed), /integrity/)
    const link = structuredClone(lock)
    link.packages['node_modules/example'] = { link: true, resolved: '../outside' }
    assert.throws(() => validateReleaseLock(root, manifest, link), /workspace|link/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
