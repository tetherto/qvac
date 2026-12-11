#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'

const platform = process.argv[2]
process.env.BUILD_PLATFORM = platform
process.argv.splice(2, 1, 'prebuilds')
await import('../scripts/verify-prebuild-linking.mjs')

function checkFabricRuntime(host) {
  execFileSync(
    process.execPath,
    [
      '../../.github/scripts/check-linux-module-cxx-runtime.mjs',
      '--fabric-host',
      host,
      `prebuilds/${host}`
    ],
    { stdio: 'inherit' }
  )
}

function checkLinuxHosts() {
  for (const host of readdirSync('prebuilds').filter((name) => name.startsWith('linux-'))) {
    checkFabricRuntime(host)
  }
}

if (platform === 'linux') checkLinuxHosts()
