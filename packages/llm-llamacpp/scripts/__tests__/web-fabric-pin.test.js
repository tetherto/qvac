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

// Native builds use the installed @qvac/fabric; the browser build compiles the
// Fabric source pinned in web/source-lock.json. The workspace package keeps its
// version while its source moves, so its source is checked too.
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

test('the browser service proof and the native Fabric PoC pin the same commit', () => {
  const { fabric } = readJson(path.join(packageRoot, 'web/server-poc-lock.json'))
  const port = readFileSync(
    path.join(fabricRoot, 'poc/overlay-ports/qvac-fabric/portfile.cmake'),
    'utf8'
  )
  assert.match(fabric.commit, /^[a-f0-9]{40}$/)
  assert.match(fabric.sha256, /^[a-f0-9]{64}$/)
  assert.equal(fabric.commit, port.match(/^\s*REF\s+(\S+)/m)?.[1])
  assert.equal(
    fabric.url,
    `https://github.com/tetherto/qvac-fabric/archive/${fabric.commit}.tar.gz`
  )
})
