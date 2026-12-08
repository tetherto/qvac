#!/usr/bin/env node
// Runs verify-prebuild-symbols' checker; it moves here when that action is deleted.

import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const VERIFIER = fileURLToPath(
  new URL('../verify-prebuild-symbols/verify-prebuild-symbols.mjs', import.meta.url)
)

// Match qvac_addon_fabric_layout: resolve from the meta package first, then
// from the consumer for cross-built targets.
export function providerDir(workdir, provider, host) {
  const consumer = createRequire(join(resolve(workdir), 'package.json'))
  const runtime = createRequire(consumer.resolve(`${provider}/package`))
  const suffix = host.startsWith('ios-') ? 'ios' : host
  const spec = `${provider}-${suffix}/package`
  let manifest
  try {
    manifest = runtime.resolve(spec)
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    manifest = consumer.resolve(spec)
  }
  return realpathSync(join(dirname(manifest), 'prebuilds', host))
}

function main(env) {
  if (env.PLATFORM === 'win32')
    return console.log('Symbol check skipped on win32: PE is not analyzed')
  const childEnv = { ...process.env }
  if (env.PLATFORM === 'android') {
    const tc =
      env.ANDROID_TOOLCHAIN_ROOT ||
      join(env.ANDROID_NDK_HOME || '', 'toolchains/llvm/prebuilt/linux-x86_64')
    Object.assign(childEnv, {
      READELF: join(tc, 'bin/llvm-readelf'),
      NM: join(tc, 'bin/llvm-nm')
    })
  }
  const run = (dir, provider) => {
    const args = ['--dir', dir, '--platform', env.PLATFORM]
    if (env.ENFORCE_EXPORTS === 'true') args.push('--enforce-exports')
    if (provider) args.push('--provider-dir', provider)
    execFileSync(process.execPath, [VERIFIER, ...args], { stdio: 'inherit', env: childEnv })
  }
  if (!env.PROVIDER || !existsSync('prebuilds')) return run('prebuilds')
  const hosts = readdirSync('prebuilds', { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${env.PLATFORM}-`))
    .map((entry) => entry.name)
  if (hosts.length === 0) return run('prebuilds')
  for (const host of hosts) {
    run(join('prebuilds', host), providerDir('.', env.PROVIDER, host))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.env)
