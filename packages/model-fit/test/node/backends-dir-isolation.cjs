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

function run(command, args, marker, scanDirectory) {
  const env = { ...process.env, QVAC_TEST_BACKEND_MARKER: marker }
  // Normal cases exercise packaged discovery, irrespective of the caller's
  // trusted process override. The scan control explicitly selects its fixture.
  delete env.QVAC_FABRIC_BACKENDS_DIR
  if (scanDirectory !== undefined) env.QVAC_FABRIC_BACKENDS_DIR = scanDirectory
  const result = spawnSync(command, args, {
    cwd: packageRoot,
    env,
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
  for (const file of ['package.json', 'index.js', 'binding.js', 'binding-internal.js']) {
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

  // Use the same ggml directory scan as the removed per-model path. An OS
  // dlopen control alone cannot detect a candidate name/export/suffix drift.
  const scanMarker = path.join(scratch, 'scan.marker')
  const scanOutput = run(
    bare,
    [worker, isolatedPackage, 'paramsFit', backendsDir],
    scanMarker,
    backendsDir
  )
  const scanResult = JSON.parse(scanOutput.trim())
  assert.equal(scanResult.entryPoint, 'paramsFit')
  // Fabric links Apple's backends statically: its directory scan is a no-op.
  // Check that contract too, then continue to all six isolation cases below.
  if (process.platform === 'darwin') {
    assert.equal(scanResult.reason, 'model-unreadable')
    assert.equal(fs.existsSync(scanMarker), false, 'static backends do not scan the directory')
    console.log('PASS static Apple discovery leaves the scan marker absent')
  } else {
    // Dynamic builds have no registered device with this marker-only directory;
    // builds with a static CPU can reach the missing-model check instead.
    assert.ok(['no-backend-device', 'model-unreadable'].includes(scanResult.reason))
    assert.equal(fs.readFileSync(scanMarker, 'utf8'), 'loaded', 'ggml scans the marker candidate')
    console.log('PASS ggml directory-scan control writes its marker')
  }

  for (const entryPoint of [
    'fitParams',
    'fitParamsAsync',
    'paramsFit',
    'paramsFitAsync',
    'llamaConfigFit',
    'llamaConfigFitAsync'
  ]) {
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
