/** Reads what the reference of a package is built from: its values, its surfaces and the limits. */
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { loadContract } from '../contract/load'
import { readPackages } from '../surface/build'
import type { Surface } from '../surface/ir'
import type { Input, Limits } from './build'

export type PackageSurface = ReturnType<typeof readPackages>[number]

export const WEBSITE = path.resolve(import.meta.dirname, '..', '..')
/** The interface that this reference is of. */
const INTERFACE = 'api'

export const hasReference = (item: PackageSurface): boolean => item.entries.some((entry) => entry.interface === INTERFACE && entry.client)

/** The packages that have the interface, by their name. */
export const referencePackages = (versions = path.join(WEBSITE, 'versions')): PackageSurface[] =>
  readPackages(versions).filter(hasReference)

/** The page type of the contract that is generated from the interface, and its limits. */
export function generatedType(): { name: string; limits: Limits } {
  const found = [...loadContract().pageTypes].find(([, type]) => type.generated && type.when?.interfaces === INTERFACE)
  const limit = (name: string): number => {
    const value = found?.[1].limits?.[name]?.value
    if (value === undefined) throw new Error(`the contract has no limit "${name}" in the page type of the ${INTERFACE} reference`)
    return value
  }
  if (!found) throw new Error(`the contract has no generated page type for the interface ${INTERFACE}`)
  return { name: found[0], limits: { card: limit('card-tokens'), shared: limit('shared-type-symbols') } }
}

/** The surfaces that a package needs and that were not built. */
export const missingSurfaces = (item: PackageSurface, surfaces: string): string[] =>
  item.entries.filter((entry) => entry.interface === INTERFACE && entry.client).map(({ id }) => path.join(surfaces, item.name, `${id}.json`)).filter((file) => !existsSync(file))

export function readInput(item: PackageSurface, options: { surfaces: string; version: string; base: string; limits?: Limits }): Input {
  const missing = missingSurfaces(item, options.surfaces)
  if (missing.length > 0) throw new Error(`the surface of ${item.package} is not built: ${missing.join(', ')}. Run: npm run docs:surface -- --package ${item.name}`)
  const entries = item.entries
    .filter((entry) => entry.interface === INTERFACE && entry.client)
    .map(({ id, entry }) => ({ entry, surface: JSON.parse(readFileSync(path.join(options.surfaces, item.name, `${id}.json`), 'utf-8')) as Surface }))
  return { package: item.package, version: options.version, base: options.base, entries, limits: options.limits ?? generatedType().limits }
}
