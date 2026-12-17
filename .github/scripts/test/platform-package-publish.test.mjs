import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { staticLibs, tools } from '../../actions/prebuilds-strip/prebuilds-strip.mjs'
import { SLICE_DEFINITIONS, stageSlice } from '../../../scripts/ci/slice-platform-packages.mjs'
import {
  checkPackageSizes,
  backendsFirst,
  bySize,
  plan
} from '../../actions/npm-publish-platform-packages/npm-publish-platform-packages.mjs'

const meta = { name: '@qvac/fabric', version: '1.0.0' }
const slices = ['linux-x64-cuda', 'linux-x64'].map((host) => ({
  name: '@qvac/fabric-' + host,
  version: meta.version
}))

test('packed-size preflight checks every backend and base package', () => {
  const checked = []
  checkPackageSizes(slices, (slice) => {
    checked.push(slice.name)
    return { size: 134_000_000 }
  })
  assert.deepEqual(
    checked,
    slices.map((slice) => slice.name)
  )
  assert.throws(
    () => checkPackageSizes(slices, () => ({ size: 191_000_000 })),
    /packed size.*exceeds/
  )
  assert.throws(() => checkPackageSizes(slices, () => ({})), /exceeds/)
})

test('a retry publishes only missing packages after validating existing backend contents', () => {
  const publish = plan({
    meta,
    slices,
    view: (args) =>
      args[1].includes('cuda')
        ? { status: 0, stdout: '1.0.0', stderr: '' }
        : { status: 1, stdout: '', stderr: 'E404' },
    integrity: { published: () => 'same', staged: () => 'same' }
  })
  assert.deepEqual(publish, slices.slice(1))
})

test('a backend from another build prevents a partial release from continuing', () => {
  assert.throws(
    () =>
      plan({
        meta,
        slices,
        view: (args) =>
          args[1].includes('cuda')
            ? { status: 0, stdout: '1.0.0', stderr: '' }
            : { status: 1, stdout: '', stderr: 'E404' },
        integrity: { published: () => 'other', staged: () => 'same' }
      }),
    /different build/
  )
})

test('CUDA publishes before the base even when directory order and size order put base first', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-order-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const suffix of ['linux-x64', 'linux-x64-cuda']) {
    const dir = path.join(root, 'qvac-fabric-' + suffix)
    fs.mkdirSync(dir)
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@qvac/fabric-' + suffix, version: '1.0.0' })
    )
  }
  const actual = fs
    .readdirSync(root)
    .sort()
    .map((dir) => JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'))))
  assert.equal(actual[0].name, '@qvac/fabric-linux-x64')
  const sized = bySize(actual, () => 100_000_000, 200_417_383).order
  const ordered = backendsFirst(sized, {
    optionalDependencies: { '@qvac/fabric-linux-x64': '1.0.0' }
  })
  assert.deepEqual(
    ordered.map((slice) => slice.name),
    ['@qvac/fabric-linux-x64-cuda', '@qvac/fabric-linux-x64']
  )
  assert.deepEqual(
    backendsFirst(ordered.slice(1), {
      optionalDependencies: { '@qvac/fabric-linux-x64': '1.0.0' }
    }),
    ordered.slice(1)
  )
})

test(
  'translation SDK archives survive stripping and platform slicing',
  {
    skip: process.platform !== 'linux' && process.platform !== 'darwin'
  },
  (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-translation-slice-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))

    const prebuildsDir = path.join(root, 'prebuilds')
    const archiveDir = path.join('linux-x64', 'qvac__fabric-linux-x64', 'translation')
    const translation = path.join(prebuildsDir, archiveDir)
    fs.mkdirSync(translation, { recursive: true })
    const object = path.join(root, 'engine.o')
    const source = path.join(root, 'engine.c')
    fs.writeFileSync(source, 'int translate(void) { return 42; }\n')
    execFileSync('cc', ['-g', '-c', source, '-o', object])
    const archives = ['bergamot', 'indictrans'].map((engine) => {
      const file = path.join(translation, `libqvac-fabric-${engine}.archive`)
      execFileSync('ar', ['rcs', file, object])
      return file
    })
    const [cmd, args, debug] = tools(process.platform, '').debug(archives[0])
    assert.match(execFileSync(cmd, args, { encoding: 'utf8' }), debug)

    const discarded = path.join(translation, 'discard.a')
    fs.copyFileSync(archives[0], discarded)
    assert.deepEqual(staticLibs(prebuildsDir), [discarded])
    fs.writeFileSync(
      path.join(translation, 'translation-dependencies.json'),
      '{"sentencepiece":"0.2.0#2"}'
    )

    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('../../actions/prebuilds-strip/prebuilds-strip.mjs', import.meta.url))
      ],
      {
        env: { ...process.env, PLATFORM: process.platform, WORKDIR: root }
      }
    )
    assert.equal(fs.existsSync(discarded), false)

    const slice = stageSlice(
      SLICE_DEFINITIONS.find(({ suffix }) => suffix === 'linux-x64'),
      {
        metaManifest: meta,
        workdir: root,
        outDir: path.join(root, 'slices'),
        prebuildsDir
      }
    )
    const program = path.join(root, 'main.c')
    fs.writeFileSync(program, 'int translate(void); int main(void) { return translate() != 42; }\n')
    for (const archive of archives) {
      const file = path.join(slice, 'prebuilds', archiveDir, path.basename(archive))
      const [inspect, inspectArgs, debugSections] = tools(process.platform, '').debug(file)
      assert.doesNotMatch(execFileSync(inspect, inspectArgs, { encoding: 'utf8' }), debugSections)
      const executable = path.join(root, 'check')
      execFileSync('cc', [program, file, '-o', executable])
      execFileSync(executable)
    }
    assert.ok(
      fs.existsSync(path.join(slice, 'prebuilds', archiveDir, 'translation-dependencies.json'))
    )
  }
)
