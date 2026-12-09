// Invoked by CTest with the current build's addon and marker fixture.
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const [buildDir, addon, fixture, control] = process.argv.slice(2)
const bare = require('bare-runtime')()
const packageRoot = path.resolve(__dirname, '../..')
const worker = path.join(packageRoot, 'test/fixtures/backends-dir-worker.js')
const scratch = fs.mkdtempSync(path.join(buildDir, 'backends-dir-regression-'))

function run(command, args, marker) {
  const result = spawnSync(command, args, {
    cwd: packageRoot,
    env: { ...process.env, QVAC_TEST_BACKEND_MARKER: marker },
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null, result.stderr)
  assert.equal(result.status, 0, `${command}: ${result.stdout}\n${result.stderr}`)
  return result.stdout
}

try {
  // Use the real public entry points with this build's addon, rather than an
  // older installed prebuild. Keeping the package beneath build/ preserves
  // normal dependency resolution through the source package's node_modules.
  const isolatedPackage = path.join(scratch, 'package')
  const prebuilds = path.join(isolatedPackage, 'prebuilds', `${process.platform}-${process.arch}`)
  fs.mkdirSync(prebuilds, { recursive: true })
  for (const file of ['package.json', 'index.js', 'binding.js']) {
    fs.copyFileSync(path.join(packageRoot, file), path.join(isolatedPackage, file))
  }
  fs.copyFileSync(addon, path.join(prebuilds, path.basename(addon).replace(/@\d+\.bare$/, '.bare')))

  const backendsDir = path.join(scratch, 'caller-backends')
  fs.mkdirSync(backendsDir)
  const candidate = path.join(backendsDir, path.basename(fixture))
  fs.copyFileSync(fixture, candidate)

  const controlMarker = path.join(scratch, 'control.marker')
  run(control, [candidate], controlMarker)
  assert.equal(
    fs.readFileSync(controlMarker, 'utf8'),
    'loaded',
    'explicit load executes the fixture'
  )
  console.log('PASS explicit-load control writes its marker')

  for (const entryPoint of ['fitParams', 'fitParamsAsync', 'paramsFit', 'paramsFitAsync']) {
    const marker = path.join(scratch, `${entryPoint}.marker`)
    const output = run(bare, [worker, isolatedPackage, entryPoint, backendsDir], marker)
    assert.deepEqual(JSON.parse(output.trim()), { entryPoint, reason: 'model-unreadable' })
    assert.equal(
      fs.existsSync(marker),
      false,
      `${entryPoint} must not load caller backend libraries`
    )
    console.log(`PASS ${entryPoint} leaves its marker absent in a fresh process`)
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
