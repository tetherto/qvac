// Same probe/harness as the candidate, using the verified exact published native artifacts.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const addon = resolve(dirname(fileURLToPath(import.meta.url)), '..')
execFileSync(process.execPath, [join(addon, 'ci/prepare-mobile.mjs')], {
  cwd: addon,
  stdio: 'inherit'
})
const logs = join(process.env.RUNNER_TEMP, 'ios-baseline-probe')
mkdirSync(logs, { recursive: true })
const fd = openSync(join(logs, 'capture.log'), 'w')
const capture = spawn(process.execPath, [join(addon, 'ci/capture-ios-validation-app.mjs')], {
  detached: true,
  env: { ...process.env, QVAC_IOS_VARIANT: 'baseline' },
  stdio: ['ignore', fd, fd]
})
capture.unref()
