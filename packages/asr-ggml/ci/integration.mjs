#!/usr/bin/env node
// Run both engines' integration suites, both engines' GPU suites and, on the Vulkan host, the GPU smoke test.
// The manifest supplies the models.
//
//   node ci/integration.mjs [--no-gpu] [--whisper-gpu] [--cuda-lib <dir>] [--vulkan-smoke] [--set NAME=value]...
//
// On Windows it also runs the package contract and generated-output checks.

import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const PKG = fileURLToPath(new URL('..', import.meta.url))
const WIN = process.platform === 'win32'

export function options(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'no-gpu': { type: 'boolean', default: false },
      'whisper-gpu': { type: 'boolean', default: false },
      'cuda-lib': { type: 'string', default: '' },
      'vulkan-smoke': { type: 'boolean', default: false },
      set: { type: 'string', multiple: true, default: [] },
      matrix: { type: 'string' },
      suite: { type: 'string', default: 'rtf' }
    },
    strict: true
  })
  const set = {}
  for (const pair of values.set) {
    const at = pair.indexOf('=')
    if (at < 1) throw new Error(`--set takes NAME=value, got '${pair}'`)
    set[pair.slice(0, at)] = pair.slice(at + 1)
  }
  return { ...values, set }
}

// The prebuilds on the library path, as main exported them outside Windows.
export function libEnv(extra = '') {
  if (WIN) return {}
  const lib = join(PKG, 'prebuilds', `${process.platform}-${process.arch}`)
  return { LD_LIBRARY_PATH: extra ? `${lib}:${extra}` : lib, DYLD_LIBRARY_PATH: lib }
}

export function run(cmd, args, env = process.env) {
  return spawnSync(cmd, args, { cwd: PKG, env, stdio: 'inherit', shell: WIN }).status
}

const must = (status) => {
  if (status !== 0) process.exit(status ?? 1)
}

export function linkPlatform() {
  must(run('npm', ['run', 'link:platform']))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const o = options(process.argv.slice(2))
  const base = { ...process.env, ...o.set }
  linkPlatform()
  const noGpu = o['no-gpu'] ? 'true' : 'false'
  must(
    run('npm', ['run', 'test:integration'], {
      ...base,
      ...libEnv(o['cuda-lib']),
      NO_GPU: noGpu,
      INTEGRATION_TEST_TIMEOUT: '1800'
    })
  )
  // Each engine's GPU suite asserts the backend its run actually selected. They run separately because
  // --whisper-gpu turns on only Whisper's GPU half (with its relaxed gate) on a host whose GPU Parakeet's strict
  // gate does not accept.
  must(
    run('npm', ['run', 'test:integration:whisper:gpu'], {
      ...base,
      ...libEnv(o['cuda-lib']),
      NO_GPU: o['whisper-gpu'] ? 'false' : noGpu,
      INTEGRATION_TEST_TIMEOUT: WIN ? '1800' : '600'
    })
  )
  must(
    run('npm', ['run', 'test:integration:parakeet:gpu'], {
      ...base,
      ...libEnv(o['cuda-lib']),
      NO_GPU: noGpu,
      INTEGRATION_TEST_TIMEOUT: WIN ? '1800' : '600'
    })
  )
  if (o['vulkan-smoke'])
    must(
      run('npm', ['run', 'test:stand-alone:gpu'], {
        ...base,
        LD_LIBRARY_PATH: libEnv().LD_LIBRARY_PATH
      })
    )
  // The package contract and generated-output checks drive npm themselves, and Windows spawns npm unlike the
  // Linux host the PR checks run them on, so the Windows host runs them as well, after the suites built the package.
  if (WIN) {
    must(run('node', ['--test', 'test/package/package-contract.test.js']))
    must(run('node', ['scripts/check-generated.mjs']))
  }
}
