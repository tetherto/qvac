'use strict'

const assert = require('node:assert/strict')
const { readFileSync, realpathSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const packageRoot = path.resolve(__dirname, '../..')
const fabricRoot = path.resolve(packageRoot, '../fabric')

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function fabricSourceVersion() {
  const fabric = readJson(path.join(fabricRoot, 'vcpkg.json')).dependencies.find(
    (dependency) => dependency.name === 'qvac-fabric'
  )
  return fabric['version>='].replace(/#\d+$/, '')
}

// Native builds use Fabric through the installed @qvac/fabric; the browser
// build compiles the Fabric source pinned in web/source-lock.json.
// fabric.qvacFabric is the version of the @qvac/fabric package the pin
// matches, and fabric.version is the Fabric source the browser build uses.
// A package version alone does not name its source: the workspace package
// keeps its version while its source moves. Moving this package to another
// @qvac/fabric, or the workspace package to another source, then fails here
// until the pin moves too.
test('the browser build pins the Fabric source of the installed @qvac/fabric', () => {
  const lock = readJson(path.join(packageRoot, 'web/source-lock.json'))
  const installedManifest = require.resolve('@qvac/fabric/package', { paths: [packageRoot] })
  const installed = readJson(installedManifest).version
  const update = 'Update web/source-lock.json (fabric version, commit, url, sha256, qvacFabric).'
  assert.ok(
    lock.fabric.url.endsWith(`/v${lock.fabric.version}`),
    `web/source-lock.json downloads ${lock.fabric.url} but names Fabric ${lock.fabric.version}. ${update}`
  )
  assert.equal(
    lock.fabric.qvacFabric,
    installed,
    `web/source-lock.json matches @qvac/fabric ${lock.fabric.qvacFabric}, but ${installed} is installed. ${update}`
  )
  // The workspace @qvac/fabric names its Fabric source in vcpkg.json, so
  // when it is the installed one, the browser build must use that source.
  if (realpathSync(path.dirname(installedManifest)) === realpathSync(fabricRoot)) {
    assert.equal(
      lock.fabric.version,
      fabricSourceVersion(),
      `@qvac/fabric ${installed} is built from Fabric ${fabricSourceVersion()}, but web/source-lock.json pins ${lock.fabric.version}. ${update}`
    )
  }
})
