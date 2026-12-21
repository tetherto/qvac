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

/** The minimum expo-bare-kit that packs and watches the SDK worker. */
const MIN_EXPO_BARE_KIT_VERSION = '0.4.1'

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

/**
 * The minimum bare-stow expo-bare-kit links Bare Kit with. expo-bare-kit
 * minifies the worker, and only Bare 1.40 and later read every name a minified
 * CommonJS module exports. bare-stow 0.4.0 and 0.4.1 accept bare-kit-swift
 * 2.5.0, which runs Bare 1.39; 0.4.2 requires 2.6.0.
 */
const MIN_EXPO_BARE_KIT_BARE_STOW_VERSION = '0.4.2'

function packageVersion(dir: string): unknown {
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    version?: unknown
  }
  return version
}

function assertExpoBareKitSupported(dir: string, bareStowDir: string) {
  const version = packageVersion(dir)
  if (typeof version !== 'string' || semver.lt(version, MIN_EXPO_BARE_KIT_VERSION)) {
    throw new Error(
      `QVAC: expo-bare-kit ${String(version)} is installed, but @qvac/sdk/expo-plugin needs ` +
        `${MIN_EXPO_BARE_KIT_VERSION} or later to add the SDK worker to it. Upgrade expo-bare-kit.`
    )
  }
  const bareStowVersion = packageVersion(bareStowDir)
  if (
    typeof bareStowVersion !== 'string' ||
    semver.lt(bareStowVersion, MIN_EXPO_BARE_KIT_BARE_STOW_VERSION)
  ) {
    throw new Error(
      `QVAC: expo-bare-kit links Bare Kit with bare-stow ${String(bareStowVersion)}, which ` +
        `accepts a bare-kit-swift that cannot load the SDK worker. Update bare-stow to ` +
        `${MIN_EXPO_BARE_KIT_BARE_STOW_VERSION} or later, for example by refreshing the lockfile.`
    )
  }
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
  const bareStowDir = expoBareKitBareStowDir(expoBareKitDir)
  assertExpoBareKitSupported(expoBareKitDir, bareStowDir)
  // expo-bare-kit packs the app's workers when Metro starts, after prebuild,
  // so prebuild has no bundle of theirs to compare.
  if (bundleOptions.otherWorkers !== undefined) {
    throw new Error(
      'QVAC: otherWorkers is not supported when expo-bare-kit adds Bare Kit, which packs ' +
        'your workers after prebuild. Remove the option and check the built app with ' +
        'checkWorkerAddons and checkNativeArtifact from @qvac/sdk/commands.'
    )
  }
  const linker = { name: 'expo-bare-kit', bareStowDir } as const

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
