'use strict'

const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { copyFile, mkdtemp, mkdir, readdir, rm, writeFile } = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const { pathToFileURL } = require('node:url')
const test = require('node:test')
const { build } = require('esbuild')
const { npmCommand } = require('../npm-cli.js')

const exec = promisify(execFile)
const packageRoot = path.resolve(__dirname, '../..')

test('browser prebuild validator requires the matching engine pair', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'asr-ggml-web-prebuild-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const { validateEngineFiles, validatePackFiles } = await import('../validate-web-prebuild.mjs')

  await writeFile(path.join(temp, 'asr-ggml.mjs'), 'new URL("asr-ggml.wasm", import.meta.url)')
  await writeFile(path.join(temp, 'asr-ggml.wasm'), 'asr-ggml')
  assert.doesNotThrow(() => validateEngineFiles(temp))

  await rm(path.join(temp, 'asr-ggml.wasm'))
  assert.throws(() => validateEngineFiles(temp), /Missing browser engine binary/)
  await writeFile(path.join(temp, 'asr-ggml.wasm'), 'asr-ggml')
  await writeFile(path.join(temp, 'asr-ggml.mjs'), 'new URL("other.wasm", import.meta.url)')
  assert.throws(() => validateEngineFiles(temp), /does not resolve its matching/)

  assert.throws(
    () => validatePackFiles(JSON.stringify([{ files: [{ path: 'prebuilds/web/asr-ggml.mjs' }] }])),
    /Packed package is missing prebuilds\/web\/asr-ggml\.wasm/
  )
})

test('packed package root bundles for a browser without native Bare bindings', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'asr-ggml-browser-package-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const packDir = path.join(temp, 'pack')
  const extractDir = path.join(temp, 'extract')
  await mkdir(packDir)
  await mkdir(extractDir)

  const [command, args] = npmCommand([
    'pack',
    '--json',
    '--ignore-scripts',
    '--pack-destination',
    packDir
  ])
  const packed = await exec(command, args, { cwd: packageRoot })
  const [{ filename }] = JSON.parse(packed.stdout)
  await exec('tar', ['-xzf', path.join(packDir, filename), '-C', extractDir])

  const result = await build({
    absWorkingDir: packageRoot,
    bundle: true,
    entryPoints: [path.join(extractDir, 'package', 'index.js')],
    format: 'esm',
    logLevel: 'silent',
    metafile: true,
    nodePaths: [path.join(packageRoot, 'node_modules')],
    platform: 'browser',
    plugins: [
      {
        name: 'external-web-engines',
        setup(build) {
          build.onResolve({ filter: /prebuilds\/web\// }, ({ path: enginePath }) => ({
            external: true,
            path: enginePath
          }))
        }
      }
    ],
    write: false
  })
  const inputs = Object.keys(result.metafile.inputs)
  assert.ok(
    inputs.some((input) => input.endsWith('package/binding.browser.js')),
    'the browser binding is bundled'
  )
  assert.deepEqual(
    inputs.filter((input) =>
      /package\/(binding|addon-unavailable)\.js$|bare-(fs|os)\//.test(input)
    ),
    [],
    'no native binding or Bare module is bundled'
  )
  const bundle = result.outputFiles.map((file) => file.text).join('\n')
  assert.doesNotMatch(bundle, /require\.addon/)

  const bundlePath = path.join(temp, 'bundle.mjs')
  await writeFile(bundlePath, bundle)
  await assert.doesNotReject(() => import(pathToFileURL(bundlePath)))
})

test('documented esbuild asset copy produces a deployable browser engine', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'asr-ggml-esbuild-assets-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const output = path.join(temp, 'dist')
  const browser = path.join(temp, 'browser')
  const prebuilds = path.join(temp, 'prebuilds', 'web')
  const entry = path.join(temp, 'worker.js')
  await mkdir(browser)
  await mkdir(prebuilds, { recursive: true })
  await copyFile(
    path.join(packageRoot, 'browser', 'create-engine.js'),
    path.join(browser, 'create-engine.js')
  )
  await writeFile(entry, "import createEngine from './browser/create-engine.js'; void createEngine")
  await writeFile(
    path.join(prebuilds, 'asr-ggml.mjs'),
    "new URL('./asr-ggml.wasm', import.meta.url); export default function createEngine() {}"
  )
  await writeFile(path.join(prebuilds, 'asr-ggml.wasm'), 'asr-ggml')

  await build({
    bundle: true,
    entryPoints: [entry],
    format: 'esm',
    logLevel: 'silent',
    outdir: output,
    platform: 'browser',
    splitting: true
  })
  await copyFile(path.join(prebuilds, 'asr-ggml.wasm'), path.join(output, 'asr-ggml.wasm'))

  const files = await readdir(output)
  assert.ok(files.some((name) => /^asr-ggml-[A-Z0-9]+\.js$/.test(name)))
  assert.ok(files.includes('asr-ggml.wasm'))
})
