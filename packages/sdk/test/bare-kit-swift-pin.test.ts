import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { parseBareKitPins } from '@/commands/verify/bare-kit-runtime'

const SDK_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SWIFT_PACKAGE_SWIFT = path.resolve(SDK_DIR, '..', 'sdk-swift', 'Package.swift')

/** The bare-kit-swift version bare-stow asks for when it bundles for JavaScriptCore, as the Swift SDK does. */
function bareStowSwiftMinimum(): string | null {
  const bareStowDir = path.dirname(
    createRequire(path.join(SDK_DIR, 'package.json')).resolve('bare-stow/package')
  )
  const target = fs.readFileSync(path.join(bareStowDir, 'lib', 'target', 'bare-kit.js'), 'utf8')
  return parseBareKitPins(target, 'javascriptcore').ios
}

function packageSwiftMinimum(): string | null {
  const manifest = fs.readFileSync(SWIFT_PACKAGE_SWIFT, 'utf8')
  const match =
    /"https:\/\/github\.com\/holepunchto\/bare-kit-swift(?:\.git)?"\s*,\s*from:\s*"(\d+\.\d+\.\d+[^"\s]*)"/.exec(
      manifest
    )
  return match?.[1] ?? null
}

describe('bare-kit-swift minimum', () => {
  it("in the Swift SDK's Package.swift is no lower than the bare-stow the SDK bundles with needs", () => {
    const bareStow = bareStowSwiftMinimum()
    const packageSwift = packageSwiftMinimum()
    assert.ok(bareStow, 'bare-stow names no bare-kit-swift version')
    assert.ok(packageSwift, 'Package.swift has no bare-kit-swift minimum')
    assert.ok(
      semver.gte(packageSwift, bareStow),
      `Package.swift allows bare-kit-swift ${packageSwift}, bare-stow needs ${bareStow} or newer`
    )
  })
})
