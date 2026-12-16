import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  realpathSync,
  rmSync,
  symlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { providerDir } from '../../actions/prebuilds-check-exports/prebuilds-check-exports.mjs'
import { resolveFabricCore } from '../lib/resolve-fabric-binary.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fabric-resolution-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function install(base, name) {
  const dir = join(base, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name, exports: { './package': './package.json' } })
  )
  return dir
}

function binary(base, host) {
  const dir = install(base, `@qvac/fabric-${host}`)
  const prebuilds = join(dir, 'prebuilds', host, `qvac__fabric-${host}`)
  mkdirSync(prebuilds, { recursive: true })
  const path = join(prebuilds, 'libqvac-ggml-base-1.so')
  writeFileSync(path, '')
  return path
}

test('resolves the published shared core beside the consumer', (t) => {
  const root = fixture(t)
  install(root, '@qvac/fabric')
  const expected = binary(root, 'linux-arm64')
  assert.equal(resolveFabricCore(root, 'linux-arm64'), expected)
})

test('prefers the platform linked by workspace Fabric over an older consumer platform', (t) => {
  const root = fixture(t)
  const consumer = join(root, 'consumer')
  const fabric = install(join(root, 'workspace'), '@qvac/fabric')
  const expected = binary(fabric, 'linux-x64')
  binary(consumer, 'linux-x64')
  symlinkSync(fabric, join(consumer, 'node_modules/@qvac/fabric'), 'junction')
  assert.equal(resolveFabricCore(consumer, 'linux-x64'), expected)
})

test('prebuild symbol checks select the linked workspace platform', (t) => {
  const root = fixture(t)
  const consumer = join(root, 'consumer')
  const fabric = install(join(root, 'workspace'), '@qvac/fabric')
  const local = join(install(fabric, '@qvac/fabric-linux-arm64'), 'prebuilds')
  binary(consumer, 'linux-arm64')
  const artifact = join(fabric, 'prebuilds', 'linux-arm64')
  mkdirSync(local, { recursive: true })
  mkdirSync(artifact, { recursive: true })
  symlinkSync(fabric, join(consumer, 'node_modules/@qvac/fabric'), 'junction')
  symlinkSync(artifact, join(local, 'linux-arm64'), 'junction')

  assert.equal(providerDir(consumer, '@qvac/fabric', 'linux-arm64'), realpathSync(artifact))
})

test('prebuild symbol checks ignore an unpacked workspace build without platform links', (t) => {
  const root = fixture(t)
  const consumer = join(root, 'consumer')
  const fabric = install(join(root, 'workspace'), '@qvac/fabric')
  const published = dirname(dirname(binary(consumer, 'linux-x64')))
  const artifact = join(fabric, 'prebuilds', 'linux-x64')
  mkdirSync(artifact, { recursive: true })
  symlinkSync(fabric, join(consumer, 'node_modules/@qvac/fabric'), 'junction')

  assert.equal(providerDir(consumer, '@qvac/fabric', 'linux-x64'), realpathSync(published))
})

test(
  'prebuild symbol checks reject symbols found only in an unselected ELF provider',
  {
    skip: process.platform !== 'linux' && !process.env.QVAC_ELF_TEST_CLANG
  },
  (t) => {
    const root = fixture(t)
    const fabric = install(root, '@qvac/fabric')
    const host = 'linux-x64'
    const selected = binary(fabric, host)
    const unselected = binary(root, host)
    const compiler = process.env.QVAC_ELF_TEST_CLANG || 'cc'
    const flags = process.env.QVAC_ELF_TEST_CLANG
      ? ['--target=x86_64-linux-gnu', '-fuse-ld=lld']
      : []
    const cc = (...args) =>
      execFileSync(compiler, [...flags, '-shared', '-fPIC', '-nostdlib', ...args])
    const source = join(root, 'test.c')
    const soname = '-Wl,-soname,libqvac-ggml-base-1.so'
    writeFileSync(source, 'void ggml_present(void) {}')
    cc(soname, '-o', selected, source)
    writeFileSync(source, 'void ggml_farthest_point_sample(void) {}')
    cc(soname, '-o', unselected, source)
    const dir = join(root, 'prebuilds', host)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      source,
      'void ggml_farthest_point_sample(void); void bare_test(void) { ggml_farthest_point_sample(); }'
    )
    cc('-o', join(dir, 'consumer.bare'), source, unselected)

    const script = fileURLToPath(
      new URL('../../actions/prebuilds-check-exports/prebuilds-check-exports.mjs', import.meta.url)
    )
    const run = () =>
      spawnSync(process.execPath, [script], {
        cwd: root,
        env: { ...process.env, PLATFORM: 'linux', PROVIDER: '@qvac/fabric' },
        encoding: 'utf8'
      })
    const before = run()
    assert.equal(before.status, 1, before.stderr)
    assert.match(before.stderr, /ggml_farthest_point_sample/)
    copyFileSync(unselected, selected)
    const after = run()
    assert.equal(after.status, 0, after.stderr)
  }
)

test('falls back to the consumer platform when workspace Fabric has none', (t) => {
  const root = fixture(t)
  const consumer = join(root, 'consumer')
  const fabric = install(join(root, 'workspace'), '@qvac/fabric')
  const expected = binary(consumer, 'linux-x64')
  symlinkSync(fabric, join(consumer, 'node_modules/@qvac/fabric'), 'junction')
  assert.equal(resolveFabricCore(consumer, 'linux-x64'), expected)
})

test('fails closed for a missing provider binary and invalid target', (t) => {
  const root = fixture(t)
  install(root, '@qvac/fabric')
  const old = install(root, '@qvac/fabric-linux-x64')
  mkdirSync(join(old, 'prebuilds/linux-x64'), { recursive: true })
  writeFileSync(join(old, 'prebuilds/linux-x64/qvac__fabric-linux-x64.bare'), '')
  assert.throws(() => resolveFabricCore(root, 'linux-x64'), /ENOENT/)
  assert.throws(() => resolveFabricCore(root, '../linux-x64'), /requires linux/)
})
