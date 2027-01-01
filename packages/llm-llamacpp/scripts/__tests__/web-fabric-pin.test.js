'use strict'

const assert = require('node:assert/strict')
const { existsSync, readFileSync, realpathSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const packageRoot = path.resolve(__dirname, '../..')
const fabricRoot = path.resolve(packageRoot, '../fabric')

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

// An overlay port replaces the registry's qvac-fabric, and can build a commit
// that has no release tag yet.
function fabricOverlay() {
  const config = readJson(path.join(fabricRoot, 'vcpkg-configuration.json'))
  for (const ports of config['overlay-ports'] ?? []) {
    const port = path.resolve(fabricRoot, ports, 'qvac-fabric')
    if (!existsSync(port)) continue
    const portfile = readFileSync(path.join(port, 'portfile.cmake'), 'utf8')
    const ref = portfile.match(/^\s*REF\s+"?([0-9a-f]{40})"?\s*$/m)?.[1]
    assert.ok(ref, `${port}/portfile.cmake must name its source by a full commit in REF`)
    return { ref, version: readJson(path.join(port, 'vcpkg.json')).version }
  }
  return null
}

function fabricSourceVersion() {
  const fabric = readJson(path.join(fabricRoot, 'vcpkg.json')).dependencies.find(
    (dependency) => dependency.name === 'qvac-fabric'
  )
  return fabric['version>='].replace(/#\d+$/, '')
}

// Native builds use the installed @qvac/fabric; the browser build compiles the
// Fabric source pinned in web/source-lock.json. The workspace package keeps its
// version while its source moves, so its source is checked too.
test('the browser build pins the Fabric source of the installed @qvac/fabric', () => {
  const lock = readJson(path.join(packageRoot, 'web/source-lock.json'))
  const installedManifest = require.resolve('@qvac/fabric/package', { paths: [packageRoot] })
  const installed = readJson(installedManifest).version
  const update = 'Update web/source-lock.json (fabric version, commit, url, sha256, qvacFabric).'
  const overlay = fabricOverlay()
  if (overlay) {
    assert.equal(
      lock.fabric.commit,
      overlay.ref,
      `The qvac-fabric overlay port builds ${overlay.ref}, but web/source-lock.json pins ${lock.fabric.commit}. ${update}`
    )
  }
  assert.ok(
    lock.fabric.url.endsWith(`/v${lock.fabric.version}`) ||
      (overlay && lock.fabric.url.endsWith(`/${overlay.ref}`)),
    `web/source-lock.json downloads ${lock.fabric.url} but names Fabric ${lock.fabric.version}. ${update}`
  )
  assert.equal(
    lock.fabric.qvacFabric,
    installed,
    `web/source-lock.json matches @qvac/fabric ${lock.fabric.qvacFabric}, but ${installed} is installed. ${update}`
  )
  // The workspace @qvac/fabric names its Fabric source in the overlay port, or
  // else in vcpkg.json, so when it is the installed one, the browser build must
  // use that source.
  if (realpathSync(path.dirname(installedManifest)) === realpathSync(fabricRoot)) {
    const source = overlay ? overlay.version : fabricSourceVersion()
    assert.equal(
      lock.fabric.version,
      source,
      `@qvac/fabric ${installed} is built from Fabric ${source}, but web/source-lock.json pins ${lock.fabric.version}. ${update}`
    )
  }
})
