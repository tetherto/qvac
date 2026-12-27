import path from 'bare-path'
import { getConfiguredCacheDir } from '@/runtime/state'
import { SHARD_FILENAME_PATTERN } from '@/utils/cache/layout'

// The units the engine keeps in the models folder, and the contract of the
// model-links module. The browser build has its own model-links module, so this
// one uses no filesystem.
//
// A unit is what is linked and removed together: a shard, companion-set or
// legacy ONNX folder, whose files an addon finds side by side, or one file.

export const FOLDER_UNITS = new Set(['sharded', 'sets', 'onnx'])

/** In-use marks on a model's units, held while the model is loaded. */
export interface ModelFilesHold {
  readonly units: readonly string[]
  release(): void
}

export interface LinkedModel {
  /** The path to load from: the app's link, or the shared path when it cannot link. */
  path: string
  hold: ModelFilesHold
}

export type RemoveUnitResult =
  /** No app links the files any more and they are gone from disk. */
  | 'removed'
  /** This app's link is gone. Another app still links or loads the files. */
  | 'kept'
  /** A process of this app has the model loaded; nothing was changed. */
  | 'in-use'

export interface RemoveUnitOptions {
  appFolder?: string | undefined
  modelsDir?: string | undefined
  /**
   * Also remove `.part` files. Only for a caller that holds the model's
   * download locks, so no download is writing them.
   */
  removePartials?: boolean | undefined
  /** Drop only the app's link; the shared files stay for a later cleanup. */
  linkOnly?: boolean | undefined
}

/** Thrown when a shared file vanished between being resolved and being linked. */
export class SharedFileGoneError extends Error {
  readonly sharedPath: string
  constructor(sharedPath: string) {
    super(`${sharedPath} was removed before it could be linked`)
    this.name = 'SharedFileGoneError'
    this.sharedPath = sharedPath
  }
}

/** A path's place in the shared folder, with `/` separators. `null` outside it. */
export function sharedRelPath(
  sharedPath: string,
  modelsDir: string = getConfiguredCacheDir()
): string | null {
  const rel = path.relative(path.resolve(modelsDir), path.resolve(sharedPath))
  if (rel === '' || path.isAbsolute(rel)) return null
  const parts = rel.split(/[\\/]+/)
  if (parts[0] === '..' || parts[0]!.startsWith('.')) return null
  return parts.join('/')
}

/**
 * The place of a file the engine itself keeps in the shared folder: a single
 * model file at its top level, or a file of a folder unit. `null` for anything
 * else, such as a user's own model folder, which is loaded where it is.
 */
export function managedRelPath(
  sharedPath: string,
  modelsDir: string = getConfiguredCacheDir()
): string | null {
  const rel = sharedRelPath(sharedPath, modelsDir)
  if (rel === null) return null
  const parts = rel.split('/')
  if (parts.length === 1) return SHARD_FILENAME_PATTERN.test(rel) ? null : rel
  return parts.length >= 3 && FOLDER_UNITS.has(parts[0]!) ? rel : null
}

/** The unit a shared file belongs to. */
export function unitOf(rel: string): string {
  const parts = rel.split('/')
  if (parts.length >= 3 && FOLDER_UNITS.has(parts[0]!)) return `${parts[0]}/${parts[1]}`
  return rel
}

export function fromUnit(base: string, unit: string): string {
  return path.join(base, ...unit.split('/'))
}

/** The shared units under `modelsDir` that this path maps to, for callers given shared paths. */
export function unitsForSharedPaths(
  sharedPaths: readonly string[],
  modelsDir: string = getConfiguredCacheDir()
): string[] {
  const units = new Set<string>()
  for (const sharedPath of sharedPaths) {
    const rel = sharedRelPath(sharedPath, modelsDir)
    if (rel !== null) units.add(unitOf(rel))
  }
  return [...units]
}
