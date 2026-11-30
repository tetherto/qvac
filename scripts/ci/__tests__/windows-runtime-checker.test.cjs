const assert = require('node:assert/strict')
const test = require('node:test')
const { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const checker =
  import('../../../.github/actions/prebuilds-check-windows-runtime/prebuilds-check-windows-runtime.mjs')

test('packaged VC14 Release runtimes are accepted, including suffixed DLLs', async () => {
  const { violations } = await checker
  const names = [
    'msvcp140.dll',
    'msvcp140_1.dll',
    'msvcp140_2.dll',
    'msvcp140_atomic_wait.dll',
    'msvcp140_codecvt_ids.dll',
    'vcruntime140.dll',
    'vcruntime140_1.dll',
    'concrt140.dll'
  ]
  const packaged = new Set(names)
  assert.deepEqual(
    violations('addon.bare', names.map((name) => name.toUpperCase()).join('\r\n'), packaged),
    []
  )
})

test('packaging cannot make Debug or legacy runtimes acceptable', async () => {
  const { violations } = await checker
  for (const name of [
    'msvcp140d.dll',
    'msvcp140d_atomic_wait.dll',
    'msvcp140d_codecvt_ids.dll',
    'vcruntime140d.dll',
    'vcruntime140_1d.dll',
    'concrt140d.dll',
    'ucrtbased.dll',
    'msvcr120.dll',
    'msvcp120.dll',
    'concrt120.dll'
  ]) {
    for (const packaged of [new Set(), new Set([name])]) {
      assert.deepEqual(violations('addon.bare', name, packaged), [
        `addon.bare -> unsupported Debug/legacy runtime ${name}`
      ])
    }
  }
})

test('Release runtime imports require a packaged DLL', async () => {
  const { violations } = await checker
  assert.deepEqual(violations('addon.bare', 'msvcp140_atomic_wait.dll'), [
    'addon.bare -> missing packaged runtime msvcp140_atomic_wait.dll'
  ])
})

test('Windows system runtimes and dumpbin banners are not redistributable imports', async () => {
  const { violations } = await checker
  assert.deepEqual(
    violations(
      'addon.bare',
      [
        'Dump of file C:\\package\\msvcp140d.dll',
        'ucrtbase.dll',
        'msvcrt.dll',
        'api-ms-win-crt-runtime-l1-1-0.dll',
        'kernel32.dll'
      ].join('\r\n')
    ),
    []
  )
})

function fixture(t, manifest = {}) {
  const root = mkdtempSync(join(tmpdir(), 'windows-runtime-layout-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'consumer', ...manifest }))
  return root
}

function runtime(root, host = 'win32-x64', nested = '') {
  const dir = join(root, 'prebuilds', host, nested)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'MSVCP140.dll'), '')
}

function dependency(root, name) {
  const pkg = join(root, 'node_modules', name)
  mkdirSync(pkg, { recursive: true })
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name, exports: { './package': './package.json' } })
  )
  return pkg
}

test('runtime discovery accepts host-root files and ignores directories named like DLLs', async (t) => {
  const { packagedRuntimes } = await checker
  const root = fixture(t)
  runtime(root)
  mkdirSync(join(root, 'prebuilds/win32-x64/vcruntime140.dll'))
  const { available, misplaced } = packagedRuntimes(root, 'win32-x64')
  assert.deepEqual([...available], ['msvcp140.dll'])
  assert.deepEqual(misplaced, [])
})

test('declared dependency, optional dependency and peer roots can supply the same-host CRT', async (t) => {
  const { packagedRuntimes, violations } = await checker
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const root = fixture(t, { [field]: { 'native-provider': '1.0.0' } })
    runtime(dependency(root, 'native-provider'))
    const { available, misplaced } = packagedRuntimes(root, 'win32-x64')
    assert.deepEqual(violations('addon.bare', 'MSVCP140.dll', available), [])
    assert.deepEqual(misplaced, [])
  }
})

test('unrelated packages, dev dependencies and different hosts cannot supply the CRT', async (t) => {
  const { packagedRuntimes, violations } = await checker
  const root = fixture(t, {
    dependencies: { 'wrong-host': '1.0.0' },
    devDependencies: { 'build-tool': '1.0.0' }
  })
  runtime(dependency(root, 'unrelated'))
  runtime(dependency(root, 'build-tool'))
  runtime(dependency(root, 'wrong-host'), 'win32-arm64')
  const { available } = packagedRuntimes(root, 'win32-x64')
  assert.deepEqual(violations('addon.bare', 'MSVCP140.dll', available), [
    'addon.bare -> missing packaged runtime MSVCP140.dll'
  ])
})

test('workspace links and transitive native dependencies retain runtime discovery', async (t) => {
  const { packagedRuntimes } = await checker
  const root = fixture(t, { dependencies: { provider: '1.0.0' } })
  const workspace = join(root, 'workspace/provider')
  mkdirSync(workspace, { recursive: true })
  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify({ name: 'provider', dependencies: { core: '1.0.0' } })
  )
  runtime(dependency(workspace, 'core'))
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(workspace, join(root, 'node_modules/provider'), 'junction')
  assert.ok(packagedRuntimes(root, 'win32-x64').available.has('msvcp140.dll'))
})

test('backend-local CRT copies are rejected even alongside a valid shared root copy', async (t) => {
  const { packagedRuntimes } = await checker
  for (const withRoot of [false, true]) {
    const root = fixture(t)
    runtime(root, 'win32-x64', 'native-addon')
    if (withRoot) runtime(root)
    const { available, misplaced } = packagedRuntimes(root, 'win32-x64')
    assert.equal(available.has('msvcp140.dll'), withRoot)
    assert.equal(misplaced.length, 1)
    assert.match(misplaced[0], /backend-local CRT/)
  }
})

test('nested CRT rejection follows declared dependencies but stays within the selected host', async (t) => {
  const { packagedRuntimes } = await checker
  const root = fixture(t, { dependencies: { provider: '1.0.0' } })
  runtime(dependency(root, 'unrelated'), 'win32-x64', 'backend')
  const provider = dependency(root, 'provider')
  runtime(provider, 'win32-arm64', 'backend')
  assert.deepEqual(packagedRuntimes(root, 'win32-x64').misplaced, [])
  runtime(provider, 'win32-x64', 'backend')
  assert.equal(packagedRuntimes(root, 'win32-x64').misplaced.length, 1)
})
