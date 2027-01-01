/**
 * The entries of a package: what each one reads, and what it is built with. The
 * plan of CI uses it before anything is installed, so it imports no dependency.
 */
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { SurfaceError, target, type Entry } from './adapters/adapter'

export interface Package {
  /** The name of its file of values: `sdk`. */
  name: string
  package: string
  entries: Entry[]
}

/** The folder of the package that has a file, from the root of the repository. */
export function packageOf(root: string, file: string): string {
  let dir = path.dirname(path.join(root, file))
  if (existsSync(path.join(root, file, 'package.json'))) dir = path.join(root, file)
  while (dir.startsWith(root) && dir !== root) {
    if (['package.json', 'pyproject.toml', 'build.gradle.kts', 'Package.swift'].some((name) => existsSync(path.join(dir, name)))) {
      return path.relative(root, dir).split(path.sep).join('/')
    }
    dir = path.dirname(dir)
  }
  throw new SurfaceError(`${file} is not in a package`)
}

/** The folders whose change can change the surface. */
export const sourcesOf = (root: string, entry: Entry): string[] => entry.sources ?? [packageOf(root, target(entry.entry).file)]

/** The entry that describes what the clients send: it covers no interface of its own. */
export const contractOf = (item: Package): Entry | undefined => item.entries.find((entry) => entry.adapter === 'json-schema' && !entry.interface)

/** Whether the functions of an entry are linked to the ones of the first. */
export const isLinked = (item: Package, entry: Entry): boolean => Boolean(entry.client) && entry !== item.entries[0]

/** An entry, and the others that it is built with. */
export function needs(item: Package, entry: Entry): Entry[] {
  const contract = entry.client ? contractOf(item) : undefined
  return [...new Set([...(isLinked(item, entry) ? [item.entries[0]] : []), ...(contract ? [contract] : []), entry])]
}
