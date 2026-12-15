#!/usr/bin/env node
// Builds a throwaway package that depends on a Swift package release the way an
// app does, by URL and exact version, with every worker profile product of
// build/profiles/manifest.json, for the iOS simulator and for macOS. A
// dynamic library links each profile's frameworks, so a wrong checksum, a
// missing archive or an unresolved addon fails here.
//
//   node scripts/check-release-consumer.mjs --package <git url> --version <version>
// Add --local with a file: URL to test staged native artifacts before upload.
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { readManifest } from './manifest.mjs'

const { values: options } = parseArgs({
  options: {
    package: { type: 'string' },
    version: { type: 'string' },
    local: { type: 'boolean', default: false }
  }
})
if (!options.package || !options.version) {
  throw new Error(
    'Usage: node scripts/check-release-consumer.mjs --package <git url> --version <version>'
  )
}

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const consumer = path.join(packageRoot, 'build', 'consumer')
const identity = path
  .basename(new URL(options.package).pathname)
  .replace(/\.git$/, '')
  .toLowerCase()
const { profiles } = JSON.parse(
  await readFile(path.join(packageRoot, 'build', 'profiles', 'manifest.json'), 'utf8')
)
const frameworks = Object.values(profiles).map((profile) => profile.framework)
const { toolsVersion, platforms } = await readManifest()
const locked = JSON.parse(await readFile(path.join(packageRoot, 'Package.resolved'), 'utf8'))
const pins = locked.pins
assert.ok(Array.isArray(pins) && pins.length > 0, 'Missing reviewed Swift dependency pins')
assert.equal(
  new Set(pins.map((pin) => pin.identity)).size,
  pins.length,
  'Duplicate Swift dependency identity'
)
for (const pin of pins) {
  assert.match(pin.location, /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
  assert.match(pin.state.revision, /^[0-9a-f]{40}$/)
}
// Direct root requirements override the package's version ranges with the
// reviewed commits. Resolve once, verify the complete graph, then forbid any
// automatic resolution in both consumer builds.
const dependencies = [
  options.local
    ? `    .package(path: ${JSON.stringify(fileURLToPath(options.package))}),`
    : `    .package(url: ${JSON.stringify(options.package)}, exact: ${JSON.stringify(options.version)}),`,
  ...pins.map(
    (pin) =>
      `    .package(url: ${JSON.stringify(pin.location)}, revision: ${JSON.stringify(pin.state.revision)}),`
  )
].join('\n')

const products = ['QvacSDK', 'QvacBareKit', ...frameworks]
  .map(
    (name) =>
      `        .product(name: ${JSON.stringify(name)}, package: ${JSON.stringify(identity)}),`
  )
  .join('\n')

await rm(consumer, { recursive: true, force: true })
await mkdir(path.join(consumer, 'Sources', 'Consumer'), { recursive: true })
await writeFile(
  path.join(consumer, 'Package.swift'),
  `// swift-tools-version: ${toolsVersion}
import PackageDescription

let package = Package(
  name: "Consumer",
  platforms: ${platforms},
  products: [.library(name: "Consumer", type: .dynamic, targets: ["Consumer"])],
  dependencies: [
${dependencies}
  ],
  targets: [
    .target(
      name: "Consumer",
      dependencies: [
${products}
      ]
    )
  ]
)
`
)
await writeFile(
  path.join(consumer, 'Sources', 'Consumer', 'Consumer.swift'),
  `import Foundation
import QvacBareKit
import QvacSDK

public func start(_ profile: QvacWorkerProfile, homeDirectory: URL) async throws -> QvacClient {
  try await QvacClient.start(profile: profile, homeDirectory: homeDirectory)
}
`
)

function run(command, args) {
  console.log(`\n$ ${command} ${args.join(' ')}`)
  execFileSync(command, args, { cwd: consumer, stdio: 'inherit' })
}

async function verifyPins(file) {
  const resolved = JSON.parse(await readFile(file, 'utf8'))
  const actual = resolved.pins.filter((pin) => pin.identity !== identity)
  assert.deepEqual(
    Object.fromEntries(
      actual.map((pin) => [pin.identity, { location: pin.location, revision: pin.state.revision }])
    ),
    Object.fromEntries(
      pins.map((pin) => [pin.identity, { location: pin.location, revision: pin.state.revision }])
    ),
    'Swift dependency graph changed from the reviewed Package.resolved'
  )
}
run('swift', ['package', 'resolve'])
const resolved = path.join(consumer, 'Package.resolved')
await verifyPins(resolved)
const xcodeResolved = path.join(
  consumer,
  '.swiftpm/xcode/package.xcworkspace/xcshareddata/swiftpm/Package.resolved'
)
await mkdir(path.dirname(xcodeResolved), { recursive: true })
await copyFile(resolved, xcodeResolved)
run('xcodebuild', [
  '-scheme',
  'Consumer',
  '-destination',
  'generic/platform=iOS Simulator',
  '-derivedDataPath',
  path.join(consumer, '.derived'),
  '-quiet',
  '-disableAutomaticPackageResolution',
  '-onlyUsePackageVersionsFromResolvedFile',
  'build'
])
await verifyPins(xcodeResolved)
run('swift', ['build', '--force-resolved-versions'])
await verifyPins(resolved)
console.log(
  `\n${options.package} ${options.version} resolves and links ${frameworks.length} worker profiles on iOS and macOS`
)
