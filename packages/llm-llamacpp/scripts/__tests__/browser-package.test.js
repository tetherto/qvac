'use strict'

const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const { pathToFileURL } = require('node:url')
const test = require('node:test')
const { build } = require('esbuild')
const npmCommand = require('../npm-command.cjs')

const exec = promisify(execFile)
const packageRoot = path.resolve(__dirname, '../..')

test('npm commands use the JavaScript CLI on Windows', () => {
  assert.deepEqual(
    npmCommand('win32', { npm_execpath: 'C:\\npm\\bin\\npm-cli.js' }, 'C:\\node\\node.exe'),
    { command: 'C:\\node\\node.exe', prefix: ['C:\\npm\\bin\\npm-cli.js'] }
  )
  assert.deepEqual(npmCommand('linux', {}, '/usr/bin/node'), { command: 'npm', prefix: [] })
})

async function webVariantNames() {
  const { WEB_VARIANTS } = await import('../validate-web-prebuild.mjs')
  return WEB_VARIANTS.map(({ name }) => name)
}

test('browser prebuild validator requires every matching engine pair', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'llm-llamacpp-web-prebuild-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const { validateEngineFiles, validatePackFiles } = await import('../validate-web-prebuild.mjs')

  for (const variant of await webVariantNames()) {
    await writeFile(
      path.join(temp, `${variant}.mjs`),
      `new URL("${variant}.wasm", import.meta.url)`
    )
    await writeFile(path.join(temp, `${variant}.wasm`), variant)
  }
  assert.doesNotThrow(() => validateEngineFiles(temp))

  await rm(path.join(temp, 'llm-llamacpp-64.wasm'))
  assert.throws(() => validateEngineFiles(temp), /Missing browser engine binary/)
  await writeFile(path.join(temp, 'llm-llamacpp-64.wasm'), 'llm-llamacpp-64')
  await writeFile(
    path.join(temp, 'llm-llamacpp-64.mjs'),
    'const expected = "llm-llamacpp-64.wasm"; new URL("llm-llamacpp.wasm", import.meta.url)'
  )
  assert.throws(() => validateEngineFiles(temp), /does not resolve its matching/)

  const files = ['llm-llamacpp.mjs', 'llm-llamacpp.wasm', 'llm-llamacpp-64.mjs'].map((name) => ({
    path: `prebuilds/web/${name}`
  }))
  assert.throws(
    () => validatePackFiles(JSON.stringify([{ files }])),
    /Packed package is missing prebuilds\/web\/llm-llamacpp-64\.wasm/
  )
})

test('packed package root bundles for a browser without native Bare bindings', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'llm-llamacpp-browser-package-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const packDir = path.join(temp, 'pack')
  const extractDir = path.join(temp, 'extract')
  await mkdir(packDir)
  await mkdir(extractDir)

  const { command, prefix } = npmCommand()
  const packed = await exec(command, [...prefix, 'pack', '--json', '--pack-destination', packDir], {
    cwd: packageRoot
  })
  const [{ filename }] = JSON.parse(packed.stdout)
  await exec('tar', ['-xzf', path.join(packDir, filename), '-C', extractDir])

  const result = await build({
    absWorkingDir: packageRoot,
    bundle: true,
    entryPoints: [path.join(extractDir, 'package', 'index.js')],
    format: 'esm',
    logLevel: 'silent',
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
  const bundle = result.outputFiles.map((file) => file.text).join('\n')
  assert.doesNotMatch(bundle, /require\.addon/)
  assert.doesNotMatch(bundle, /bare-os/)

  const bundlePath = path.join(temp, 'bundle.mjs')
  await writeFile(bundlePath, bundle)
  await assert.doesNotReject(() => import(pathToFileURL(bundlePath)))
})

test('documented esbuild asset copy produces every deployable browser engine', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'llm-llamacpp-esbuild-assets-'))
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

  const variants = await webVariantNames()
  for (const variant of variants) {
    await writeFile(
      path.join(prebuilds, `${variant}.mjs`),
      `new URL('./${variant}.wasm', import.meta.url); export default function createEngine() {}`
    )
    await writeFile(path.join(prebuilds, `${variant}.wasm`), variant)
  }

  await build({
    bundle: true,
    entryPoints: [entry],
    format: 'esm',
    logLevel: 'silent',
    outdir: output,
    platform: 'browser',
    splitting: true
  })

  for (const variant of variants) {
    await copyFile(path.join(prebuilds, `${variant}.wasm`), path.join(output, `${variant}.wasm`))
  }

  const files = await readdir(output)
  for (const variant of variants) {
    assert.ok(
      files.some((name) => new RegExp(`^${variant}-[A-Z0-9]+\\.js$`).test(name)),
      variant
    )
    assert.ok(files.includes(`${variant}.wasm`), variant)
  }
})

test('browser engine choice follows JSPI and Memory64 support', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'llm-llamacpp-engine-choice-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  await mkdir(path.join(temp, 'browser'))
  await mkdir(path.join(temp, 'prebuilds', 'web'), { recursive: true })
  await copyFile(
    path.join(packageRoot, 'browser', 'create-engine.js'),
    path.join(temp, 'browser', 'create-engine.js')
  )
  for (const variant of await webVariantNames()) {
    await writeFile(
      path.join(temp, 'prebuilds', 'web', `${variant}.mjs`),
      `export default function createEngine() { return '${variant}' }`
    )
  }
  const createEngine = require(path.join(temp, 'browser', 'create-engine.js'))
  const memory64 = WebAssembly.validate(
    new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1])
  )
  const base = memory64 ? 'llm-llamacpp-64' : 'llm-llamacpp'
  const saved = { Suspending: WebAssembly.Suspending, promising: WebAssembly.promising }
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete WebAssembly[name]
      else WebAssembly[name] = value
    }
  })

  delete WebAssembly.Suspending
  delete WebAssembly.promising
  assert.equal(await createEngine({}), base)

  WebAssembly.Suspending = function Suspending() {}
  WebAssembly.promising = (fn) => fn
  assert.equal(await createEngine({}), `${base}-jspi`)
})

test('JSPI exports are exactly the engine calls the browser binding awaits', async () => {
  const cmake = await readFile(path.join(packageRoot, 'web', 'CMakeLists.txt'), 'utf8')
  const binding = await readFile(path.join(packageRoot, 'binding.browser.js'), 'utf8')
  const jspiExports = /set\(JSPI_EXPORTS\s+([^)]*)\)/.exec(cmake)[1].split(/\s+/).filter(Boolean)
  const exported = /-sEXPORTED_FUNCTIONS=([^"]+)"/.exec(cmake)[1].split(',')

  const awaited = new Set()
  const synchronous = new Set()
  let callee = null
  for (const match of binding.matchAll(/(\bcallSync|\bcall|\.ccall)\(|'(qvac_web_\w+)'/g)) {
    if (match[1]) callee = match[1]
    else (callee === 'call' ? awaited : synchronous).add(match[2])
  }

  assert.deepEqual([...jspiExports].sort(), [...awaited].sort())
  for (const name of jspiExports) {
    assert.ok(exported.includes(`_${name}`), `${name} is not exported`)
    assert.ok(!synchronous.has(name), `${name} is also called synchronously`)
  }
})
