'use strict'

// Unit tests for scripts/npm-cli.js, which runs npm without a shell so that
// Windows does not need to spawn the npm.cmd shim.
//
// Run locally:
//   node --test scripts/__tests__/npm-cli.test.js

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const { npmCliCandidates, resolveNpmCli, npmCommand } = require('../npm-cli')

const NODE_DIR = path.join(path.sep, 'tools', 'node')
const NODE = path.join(NODE_DIR, 'node.exe')
const BESIDE_NODE = path.join(NODE_DIR, 'node_modules', 'npm', 'bin', 'npm-cli.js')
const UNDER_LIB = path.join(NODE_DIR, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')

function only(...present) {
  const files = new Set(present)
  return (candidate) => files.has(candidate)
}

test('the npm that started the script comes first', () => {
  const started = path.join(path.sep, 'opt', 'npm', 'bin', 'npm-cli.js')
  assert.deepEqual(npmCliCandidates({ env: { npm_execpath: started }, execPath: NODE }), [
    started,
    BESIDE_NODE,
    UNDER_LIB
  ])
})

test('a pnpm or yarn entry point is not mistaken for npm', () => {
  const pnpm = path.join(path.sep, 'opt', 'pnpm', 'bin', 'pnpm.cjs')
  assert.deepEqual(npmCliCandidates({ env: { npm_execpath: pnpm }, execPath: NODE }), [
    BESIDE_NODE,
    UNDER_LIB
  ])
})

test('the npm bundled beside node.exe runs through node on Windows', () => {
  const options = { env: {}, execPath: NODE, platform: 'win32', exists: only(BESIDE_NODE) }
  assert.equal(resolveNpmCli(options), BESIDE_NODE)
  assert.deepEqual(npmCommand(['run', 'build:ts'], options), [
    NODE,
    [BESIDE_NODE, 'run', 'build:ts']
  ])
})

test('the npm under lib runs through node on POSIX', () => {
  const options = { env: {}, execPath: NODE, platform: 'linux', exists: only(UNDER_LIB) }
  assert.deepEqual(npmCommand(['pack'], options), [NODE, [UNDER_LIB, 'pack']])
})

test('POSIX falls back to npm on PATH', () => {
  const options = { env: {}, execPath: NODE, platform: 'darwin', exists: only() }
  assert.deepEqual(npmCommand(['pack'], options), ['npm', ['pack']])
})

test('Windows refuses to fall back to the npm.cmd shim', () => {
  const options = { env: {}, execPath: NODE, platform: 'win32', exists: only() }
  assert.throws(() => npmCommand(['pack'], options), /npm\.cmd needs a shell on Windows/)
})

test('the resolved command runs npm on this machine', () => {
  const [command, args] = npmCommand(['--version'])
  const result = spawnSync(command, args, { encoding: 'utf8' })
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0)
  assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+/)
})
