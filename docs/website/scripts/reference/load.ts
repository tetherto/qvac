/** Reads what the references of a package are built from: its values, its surfaces and the contract. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { loadContract } from '../contract/load'
import { readPackages } from '../surface/build'
import type { Surface } from '../surface/ir'
import type { Input, Limits } from './build'
import type { Forward } from './commands'

export type PackageSurface = ReturnType<typeof readPackages>[number]

export const WEBSITE = path.resolve(import.meta.dirname, '..', '..')

/** The entries of a package that the reference of an interface reads. */
export const entriesOf = (item: PackageSurface, of: string): PackageSurface['entries'] =>
  // An API without a language is the contract that the languages come from.
  item.entries.filter((entry) => entry.interface === of && (of !== 'api' || entry.client))

/** The page type of the contract that is generated from an interface, and its limits. */
export function generatedType(of: string): { name: string; limit: (name: string) => number } {
  const found = [...loadContract().pageTypes].find(([, type]) => type.generated && type.when?.interfaces === of)
  if (!found) throw new Error(`the contract has no generated page type for the interface ${of}`)
  const limit = (name: string): number => {
    const value = found[1].limits?.[name]?.value
    if (value === undefined) throw new Error(`the contract has no limit "${name}" in the page type of the ${of} reference`)
    return value
  }
  return { name: found[0], limit }
}

export const apiLimits = (): Limits => {
  const { limit } = generatedType('api')
  return { card: limit('card-tokens'), shared: limit('shared-type-symbols') }
}

const fileOf = (item: PackageSurface, surfaces: string, id: string) => path.join(surfaces, item.name, `${id}.json`)

/** The surfaces that a reference needs and that were not built. */
export const missingSurfaces = (item: PackageSurface, surfaces: string, of: string): string[] =>
  entriesOf(item, of).map(({ id }) => fileOf(item, surfaces, id)).filter((file) => !existsSync(file))

export function readSurfaces(item: PackageSurface, surfaces: string, of: string): { entry: string; surface: Surface }[] {
  const missing = missingSurfaces(item, surfaces, of)
  if (missing.length > 0) throw new Error(`the surface of ${item.package} is not built: ${missing.join(', ')}. Run: npm run docs:surface -- --package ${item.name}`)
  return entriesOf(item, of).map(({ id, entry }) => ({ entry, surface: JSON.parse(readFileSync(fileOf(item, surfaces, id), 'utf-8')) as Surface }))
}

/** Every surface of the package that was built, of any interface. */
export const readBuilt = (item: PackageSurface, surfaces: string): Surface[] =>
  item.entries.map(({ id }) => fileOf(item, surfaces, id)).filter((file) => existsSync(file)).map((file) => JSON.parse(readFileSync(file, 'utf-8')) as Surface)

export function readInput(item: PackageSurface, options: { surfaces: string; version: string; base: string; limits?: Limits }): Input {
  return { package: item.package, version: options.version, base: options.base, entries: readSurfaces(item, options.surfaces, 'api'), limits: options.limits ?? apiLimits() }
}

/** The packages whose program runs the commands of another one, from the values of the collections. */
export function forwardsTo(name: string, collections: readonly { package: string; forwards?: readonly Forward[] }[]): Forward[] {
  return collections.flatMap((collection) => (collection.forwards ?? []).filter((own) => own.package === name).map(({ command }) => ({ package: collection.package, command })))
}

/** The values of every collection, from a folder of them. */
export const readCollections = (versions: string): { package: string; forwards?: Forward[] }[] =>
  readdirSync(versions).filter((file) => file.endsWith('.json')).sort().map((file) => JSON.parse(readFileSync(path.join(versions, file), 'utf-8')) as { package: string; forwards?: Forward[] })
