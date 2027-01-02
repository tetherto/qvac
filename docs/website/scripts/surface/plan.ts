#!/usr/bin/env bun
/**
 * Says which entries CI builds for a change, as the rows of a matrix: the ones
 * of each package that reads a file of it. They go together, because the
 * reference of a package shows its languages in one page. Everything is built
 * when the reader or the generator of the reference changes.
 *
 * Usage: git diff --name-only HEAD^1 | bun scripts/surface/plan.ts [--all]
 *
 * It runs before anything is installed, so it imports no dependency. The values
 * are validated by the build.
 */
import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { needs, sourcesOf, type Package } from './entries'

const WEBSITE = path.resolve(import.meta.dirname, '../..')
const ROOT = path.resolve(WEBSITE, '../..')

/** A change in one of these can change every surface. */
const READER = ['docs/website/scripts/surface/', 'docs/website/scripts/build-surface.ts', 'docs/website/package.json', '.github/workflows/docs-surface.yml']

/** A change in one of these can change every reference, and no surface. */
const GENERATOR = ['docs/website/scripts/reference/', 'docs/website/scripts/parts/', 'docs/website/scripts/build-reference.ts', 'docs/website/src/components/reference/', 'docs/website/contract/page-types/']

export interface Row {
  /** The arguments of the command: `--package` and `--entry`. */
  package: string
  entry: string
  /** The package to install, with what it depends on. */
  npm: string
}

export interface Plan {
  rows: Row[]
  /** The reader changed: its tests run on the packages of this checkout. */
  reader: boolean
}

export function plan(root: string, changed: readonly string[] | 'all'): Plan {
  const versions = path.join(root, path.relative(ROOT, WEBSITE), 'versions')
  const packages = readdirSync(versions)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .flatMap((file): Package[] => {
      const { package: own, surface } = JSON.parse(readFileSync(path.join(versions, file), 'utf-8')) as { package: string; surface?: Package['entries'] }
      return surface ? [{ name: path.basename(file, '.json'), package: own, entries: surface }] : []
    })
  const reader = changed === 'all' || changed.some((file) => READER.some((place) => file.startsWith(place)))
  const everything = reader || (changed as readonly string[]).some((file) => GENERATOR.some((place) => file.startsWith(place)))
  const values = (name: string) => `${path.relative(root, versions).split(path.sep).join('/')}/${name}.json`
  const touched = (item: Package, folders: readonly string[]) =>
    // A page of documentation is not read.
    everything || (changed as readonly string[]).some((file) => file === values(item.name) || (!/\.mdx?$/.test(file) && folders.some((folder) => file === folder || file.startsWith(`${folder}/`))))
  return {
    reader,
    rows: packages
      .filter((item) => item.entries.some((entry) => touched(item, needs(item, entry).flatMap((needed) => sourcesOf(root, needed)))))
      .flatMap((item) => item.entries.map((entry) => ({ package: item.name, entry: entry.id, npm: item.package }))),
  }
}

if (import.meta.main) {
  const all = process.argv.includes('--all')
  const { rows, reader } = plan(ROOT, all ? 'all' : readFileSync(0, 'utf-8').split('\n').filter(Boolean))
  console.log(`matrix=${JSON.stringify({ include: rows })}`)
  console.log(`any=${rows.length > 0}`)
  console.log(`reader=${reader}`)
}
