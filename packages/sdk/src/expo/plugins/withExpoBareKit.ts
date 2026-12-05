import configPlugins from '@expo/config-plugins'
import type { ExpoConfig } from 'expo/config'
import * as fs from 'fs'
import { createRequire } from 'module'
import * as path from 'path'
import semver from 'semver'
import { DEFAULT_IOS_ENGINE } from '@/commands/bundle/link'
import { findInAncestorNodeModules } from '@/expo/plugins/find-in-ancestor-node-modules'
import { MOBILE_WORKER_ENTRY, qvacWorkerOptions } from '@/expo/plugins/mobile-worker'
import {
  buildMobileBundle,
  iosEngineOf,
  type MobileBundleOptions
} from '@/expo/plugins/withMobileBundle'

const { withDangerousMod, withPlugins } = configPlugins

const EXPO_BARE_KIT = 'expo-bare-kit'

/** The first release whose bare-stow converts a JavaScriptCore bundle to CommonJS when it packs. */
const MIN_EXPO_BARE_KIT_VERSION = '0.4.0'

/** The expo-bare-kit the app depends on, as installed, or null when its package.json lists none. */
function findExpoBareKit(projectRoot: string): string | null {
  if (!dependsOn(projectRoot, EXPO_BARE_KIT)) return null
  return findInAncestorNodeModules(projectRoot, EXPO_BARE_KIT)
}

function dependsOn(projectRoot: string, name: string): boolean {
  let manifest: {
    dependencies?: Record<string, unknown>
    devDependencies?: Record<string, unknown>
  }
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  } catch {
    return false
  }
  return name in (manifest.dependencies ?? {}) || name in (manifest.devDependencies ?? {})
}

/** The bare-stow that expo-bare-kit, installed in `dir`, links Bare Kit with. */
function expoBareKitBareStowDir(dir: string): string {
  return path.dirname(createRequire(path.join(dir, 'package.json')).resolve('bare-stow/package'))
}

function assertExpoBareKitSupported(dir: string) {
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    version?: unknown
  }
  if (typeof version === 'string' && semver.gte(version, MIN_EXPO_BARE_KIT_VERSION)) return
  throw new Error(
    `QVAC: expo-bare-kit ${String(version)} is installed, but @qvac/sdk/expo-plugin needs ` +
      `${MIN_EXPO_BARE_KIT_VERSION} or later to add the SDK worker to it. Upgrade expo-bare-kit.`
  )
}

/**
 * Expo plugin for apps that depend on expo-bare-kit: adds the SDK worker to
 * expo-bare-kit's workers, which links Bare Kit and the addons of every
 * worker once, on the iOS engine of `iosEngine`, and builds the worker entry
 * it packs.
 */
function withExpoBareKit(
  config: ExpoConfig,
  options: MobileBundleOptions & { projectRoot: string; expoBareKitDir: string }
): ExpoConfig {
  const { projectRoot, expoBareKitDir, ...bundleOptions } = options
  assertExpoBareKitSupported(expoBareKitDir)
  const linker = {
    name: 'expo-bare-kit',
    bareStowDir: expoBareKitBareStowDir(expoBareKitDir)
  } as const

  config = withPlugins(config, [
    [
      EXPO_BARE_KIT,
      {
        workers: [[MOBILE_WORKER_ENTRY, qvacWorkerOptions(projectRoot)]],
        ios: { engine: iosEngineOf(bundleOptions) ?? DEFAULT_IOS_ENGINE }
      }
    ]
  ])

  // A mod added later runs first, so the entry exists when expo-bare-kit links it.
  for (const platform of ['android', 'ios'] as const) {
    config = withDangerousMod(config, [
      platform,
      (mod) => buildMobileBundle(mod, bundleOptions, linker)
    ])
  }
  return config
}

export { MIN_EXPO_BARE_KIT_VERSION, expoBareKitBareStowDir, findExpoBareKit }

export default withExpoBareKit
