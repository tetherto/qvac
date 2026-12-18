#!/usr/bin/env node
// Checks the mobile consumer app that `qvac-test build:consumer:<platform>` built: the APK or IPA
// must hold a library for every native addon its Bare workers link, and every backend those addons
// declare. An app built with expo-bare-kit (QVAC_E2E_EXPO_BARE_KIT=1) also holds the second worker,
// which must share a native addon package with the SDK worker without a conflicting library.
//
// Usage: node scripts/check-mobile-artifact.mjs <android|ios> [--artifact <path>] [--host <host>]...
// The artifact defaults to the platform's consumer.apk or consumer.ipa, and the hosts to the
// device's. Pass an .app folder with --host ios-arm64-simulator to check a simulator build.

import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { checkNativeArtifact, checkWorkerAddons } from '@qvac/sdk/commands'

const E2E = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PLATFORMS = {
  android: { artifact: 'consumer.apk', hosts: ['android-arm64'] },
  ios: { artifact: 'consumer.ipa', hosts: ['ios-arm64'] }
}
const { SECOND_WORKER_ENTRY } = createRequire(import.meta.url)(
  '../runners/js/mobile/expo/with-second-worker.cjs'
)

function bundleIn(dir) {
  const bundle = existsSync(dir)
    ? readdirSync(dir).find((name) => /\.bundle(\.[cm]?js)?$/.test(name))
    : undefined
  if (bundle === undefined) throw new Error(`No worker bundle in ${dir}`)
  return path.join(dir, bundle)
}

const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { artifact: { type: 'string' }, host: { type: 'string', multiple: true } }
  })
  const platform = PLATFORMS[positionals[0]]
  if (platform === undefined) throw new Error('Usage: check-mobile-artifact.mjs <android|ios>')

  const appDir = path.join(E2E, 'build', 'consumers', positionals[0])
  const artifactPath = path.resolve(values.artifact ?? path.join(appDir, platform.artifact))
  const hosts = values.host ?? platform.hosts

  const bundles = [{ name: 'qvac', bundlePath: bundleIn(path.join(appDir, 'qvac', 'worker')) }]
  const withSecondWorker = process.env.QVAC_E2E_EXPO_BARE_KIT === '1'
  if (withSecondWorker) {
    // expo-bare-kit's Metro wrapper packs each worker it lists when the app's JavaScript is bundled.
    const packed = path.join(appDir, '.expo', 'bare-kit', SECOND_WORKER_ENTRY.replace(/\.js$/, ''))
    bundles.push({ name: 'second', bundlePath: bundleIn(packed) })
  }

  const failures = []
  const { packages } = await checkWorkerAddons({ projectRoot: appDir, bundles, hosts })
  for (const pkg of packages) {
    console.log(`${pkg.name}@${pkg.version ?? '?'}: ${pkg.workers.join(', ')}`)
  }
  if (withSecondWorker && !packages.some((pkg) => pkg.workers.length === bundles.length)) {
    failures.push('The second worker shares no native addon package with the SDK worker.')
  }

  const result = await checkNativeArtifact({ projectRoot: appDir, artifactPath, bundles, hosts })
  console.log(
    `${path.basename(artifactPath)}: ${megabytes(result.artifactBytes)}, ` +
      `${result.nativeFiles.length} native files of ${megabytes(result.nativeBytes)} unpacked`
  )
  for (const [host, { present, missing }] of Object.entries(result.backends)) {
    console.log(
      `${host} backends: ${present.join(', ') || '(none declared)'}` +
        (missing.length > 0 ? `; missing ${missing.join(', ')}` : '')
    )
  }
  failures.push(...result.issues.map((issue) => `${issue.code}: ${issue.message}`))

  if (failures.length > 0) throw new Error(failures.join('\n'))
  console.log(
    `Every native addon of ${bundles.map(({ name }) => name).join(' and ')} is in the app.`
  )
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
