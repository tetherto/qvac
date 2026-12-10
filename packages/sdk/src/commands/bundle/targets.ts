import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type stow from 'bare-stow'
import semver from 'semver'
import { BundleTargetNotInstalledError, BundleTargetUnsupportedError } from '@/utils/errors-client'

/** The target package releases that work with the SDK's bare-stow. */
export const BUNDLE_TARGET_PACKAGE_RANGE = '^0.4.0'

export const BUNDLE_TARGETS = ['bare-sidecar', 'react-native', 'pear-runtime', 'bare-kit'] as const

export type BundleTarget = (typeof BUNDLE_TARGETS)[number]

export type BundleLanguage = 'javascript' | 'kotlin' | 'python' | 'swift'

/** The harness file bare-stow writes in a `javascript` harness package. */
export const HARNESS_FILE = 'index.js'

interface TargetSpec {
  load(projectRoot: string): Promise<stow.Target | stow.TargetName>
}

export async function loadTargetPackage(
  target: BundleTarget,
  packageName: string,
  projectRoot: string
): Promise<stow.Target> {
  for (const from of [path.join(projectRoot, 'package.json'), import.meta.url]) {
    const requireFrom = createRequire(from)
    let resolved: string
    try {
      resolved = requireFrom.resolve(packageName)
    } catch {
      continue
    }
    const { version } = JSON.parse(
      readFileSync(requireFrom.resolve(`${packageName}/package`), 'utf8')
    ) as { version?: unknown }
    if (typeof version !== 'string' || !semver.satisfies(version, BUNDLE_TARGET_PACKAGE_RANGE)) {
      throw new BundleTargetUnsupportedError(
        target,
        packageName,
        String(version),
        BUNDLE_TARGET_PACKAGE_RANGE
      )
    }
    return ((await import(pathToFileURL(resolved).href)) as { default: stow.Target }).default
  }
  throw new BundleTargetNotInstalledError(target, packageName)
}

export const TARGETS: Record<BundleTarget, TargetSpec> = {
  'bare-sidecar': {
    load: async () => 'bare-sidecar'
  },
  'react-native': {
    load: (projectRoot) =>
      loadTargetPackage('react-native', 'bare-stow-target-react-native', projectRoot)
  },
  'pear-runtime': {
    load: (projectRoot) =>
      loadTargetPackage('pear-runtime', 'bare-stow-target-pear-runtime', projectRoot)
  },
  'bare-kit': {
    load: async () => 'bare-kit'
  }
}

export function isBundleTarget(value: string): value is BundleTarget {
  return (BUNDLE_TARGETS as readonly string[]).includes(value)
}
