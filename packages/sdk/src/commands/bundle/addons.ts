import fs, { promises as fsp } from 'node:fs'
import path from 'node:path'
import { bundleRoot, readBundle } from '@/commands/bundle/read-bundle'
import type { Logger } from '@/logging/types'

interface ListBundledAddonsOptions {
  bundlePath: string
  projectRoot: string
  logger: Logger
  includeAudioDecoder?: boolean
}

export const AUDIO_DECODER_ADDON = 'bare-ffmpeg'

const NODE_MODULES_RE = /\/node_modules\/(@[^/]+\/[^/]+|[^/]+)(?=\/)/g

export function buildNestedPathIndex(
  resolutions: Record<string, unknown>,
  projectRoot: string,
  toPath: (key: string) => string = (key) => path.join(projectRoot, key)
): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>()
  for (const key of Object.keys(resolutions)) {
    for (const match of key.matchAll(NODE_MODULES_RE)) {
      const pkgName = match[1]
      // Not a package: `.bin`, bare-stow's `.bare-stow`.
      if (!pkgName || pkgName.startsWith('.')) continue
      const idx = match.index
      if (idx === undefined) continue
      const marker = `/node_modules/${pkgName}/`
      const candidate = toPath(key.slice(0, idx + marker.length) + 'package.json')
      let set = index.get(pkgName)
      if (!set) {
        set = new Set()
        index.set(pkgName, set)
      }
      set.add(candidate)
    }
  }
  return index
}

/** The native addon packages the bundle's module graph loads, sorted by name. */
export async function listBundledAddons(options: ListBundledAddonsOptions): Promise<string[]> {
  const { bundlePath, projectRoot, logger, includeAudioDecoder = true } = options

  const bundle = await readBundle(bundlePath)
  const pathsByPackage = buildNestedPathIndex(
    bundle.resolutions,
    bundleRoot(bundle.main, projectRoot)
  )

  const addons: string[] = []
  for (const [pkgName, candidates] of pathsByPackage) {
    let pkgJson: { addon?: boolean } | null = null
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          pkgJson = JSON.parse(await fsp.readFile(candidate, 'utf8')) as { addon?: boolean }
          break
        }
      } catch (err) {
        logger.warn(`   Could not read ${candidate}: ${(err as Error).message}`)
      }
    }
    if (pkgJson?.addon === true && (includeAudioDecoder || pkgName !== AUDIO_DECODER_ADDON)) {
      addons.push(pkgName)
    }
  }

  return addons.sort()
}

export async function listBundledAddonModules(
  options: ListBundledAddonsOptions
): Promise<string[]> {
  const addons = new Set(await listBundledAddons(options))
  const bundle = await readBundle(options.bundlePath)
  const root = bundleRoot(bundle.main, options.projectRoot)

  return Object.keys(bundle.resolutions)
    .filter((key) => {
      const packages = [...key.matchAll(NODE_MODULES_RE)]
      const owner = packages[packages.length - 1]?.[1]
      return owner !== undefined && addons.has(owner)
    })
    .map((key) => path.join(root, key.slice(1)))
    .sort()
}
