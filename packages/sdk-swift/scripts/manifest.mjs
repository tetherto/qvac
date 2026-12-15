// Reads the facts the release scripts share with the package's Package.swift.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const manifestPath = path.join(packageRoot, 'Package.swift')

/** Compares two `x.y.z` versions: negative when `a` is older than `b`. */
export function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i]
  return 0
}

/** The minimum bare-kit-swift version a manifest names, or null. */
export function bareKitMinimum(manifest) {
  return /bare-kit-swift", from: "([^"]+)"/.exec(manifest)?.[1] ?? null
}

/** The bare-kit-swift traits a manifest enables, which pick its engine. */
export function bareKitTraits(manifest) {
  const traits = /bare-kit-swift", from: "[^"]+", traits: \[([^\]]*)\]/.exec(manifest)?.[1] ?? ''
  return [...traits.matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort()
}

/** Pin the same engine as the SDK. BareKit's default V8 and JavaScriptCore
 * both produce BareKit.framework if the consumer enables both traits. */
export function pinnedDependency(pin, manifest) {
  const traits = pin.identity === 'bare-kit-swift' ? bareKitTraits(manifest) : []
  const selection = traits.length ? `, traits: ${JSON.stringify(traits)}` : ''
  return `.package(url: ${JSON.stringify(pin.location)}, revision: ${JSON.stringify(pin.state.revision)}${selection})`
}

function match(pattern, text, what) {
  const found = pattern.exec(text)
  if (!found) throw new Error(`Package.swift declares no ${what}`)
  return found
}

function platformVersion(platforms, name) {
  const [, major, minor] = match(new RegExp(`\\.${name}\\(\\.v(\\d+)(?:_(\\d+))?\\)`), platforms, `${name} platform`)
  return `${major}.${minor ?? '0'}`
}

/**
 * The manifest's text, tools version, `platforms` list as written, and
 * minimum iOS and macOS versions as `major.minor`.
 */
export async function readManifest() {
  const text = await readFile(manifestPath, 'utf8')
  const toolsVersion = match(/^\/\/ swift-tools-version: *(\S+)/, text, 'swift-tools-version')[1]
  const platforms = match(/platforms: (\[[^\]]*\])/, text, 'platforms')[1]
  return {
    text,
    toolsVersion,
    platforms,
    ios: platformVersion(platforms, 'iOS'),
    macos: platformVersion(platforms, 'macOS')
  }
}
