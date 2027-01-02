/**
 * The interfaces that have a generated reference, each one with its model. A
 * new interface is a new model in this list: the rest reads the list.
 */
import * as path from 'node:path'
import { readPackages } from '../surface/build'
import { buildReference } from './build'
import { commandFiles, type Forward } from './commands'
import type { ReferenceFiles } from './files'
import { entriesOf, readInput, readSurfaces, WEBSITE, type PackageSurface } from './load'
import { apiFiles } from './publish'

export interface BuildOptions {
  surfaces: string
  version: string
  /** The address of the reference: `/sdk/v0.33/api`. */
  base: string
  forwards: readonly Forward[]
}

export interface ReferenceModel {
  /** Its name in the contract. It is also the folder of the reference, and its address in a line. */
  interface: string
  title: string
  sidebarTitle: string
  icon: string
  build: (item: PackageSurface, options: BuildOptions) => ReferenceFiles
}

export const MODELS: readonly ReferenceModel[] = [
  {
    interface: 'api',
    title: 'API reference',
    sidebarTitle: 'API',
    icon: 'BookA',
    build: (item, options) => apiFiles(buildReference(readInput(item, options))),
  },
  {
    interface: 'cli',
    title: 'CLI reference',
    sidebarTitle: 'CLI',
    icon: 'Terminal',
    build: (item, { surfaces, ...options }) => commandFiles({ ...options, package: item.package, surfaces: readSurfaces(item, surfaces, 'cli').map(({ surface }) => surface) }),
  },
]

/** The references that a package has. */
export const modelsOf = (item: PackageSurface): ReferenceModel[] => MODELS.filter((model) => entriesOf(item, model.interface).length > 0)

/** The packages that have a reference, by their name. */
export const referencePackages = (versions = path.join(WEBSITE, 'versions')): PackageSurface[] => readPackages(versions).filter((item) => modelsOf(item).length > 0)
