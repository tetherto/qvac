/** The packages of the repository, and whether a dependency resolves to them. */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { SurfaceError } from './adapters/adapter'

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

type Importers = Record<string, Record<'dependencies' | 'devDependencies' | 'optionalDependencies', Record<string, { version: string }> | undefined>>

/** What the lockfile of the repository installs in each package. */
function importers(root: string): Importers {
  const file = path.join(root, 'pnpm-lock.yaml')
  if (!existsSync(file)) return {}
  // Only this section: the rest of the file is long, and not needed.
  const section = /^importers:\n[\s\S]*?(?=^\S)/m.exec(readFileSync(file, 'utf-8'))
  return section ? (parse(section[0]) as { importers: Importers }).importers : {}
}

/**
 * Stops when a dependency that is also a package of this repository is not the
 * one of the lockfile: it is missing, it is another version, or it comes from a
 * registry and not from the repository. The types would be of other code.
 */
export function checkDependencies(root: string, folder: string): void {
  const locked = importers(root)
  const base = realpathSync(root)
  // The packages of the repository share the scope of the one that is read.
  const own = (JSON.parse(readFileSync(path.join(base, folder, 'package.json'), 'utf-8')) as { name: string }).name
  const scope = own.startsWith('@') ? own.slice(0, own.indexOf('/') + 1) : own
  const problems: string[] = []
  const seen = new Set<string>()
  const visit = (dir: string): void => {
    if (seen.has(dir)) return
    seen.add(dir)
    const { dependencies, devDependencies, optionalDependencies } = locked[dir] ?? {}
    for (const [name, { version }] of Object.entries({ ...optionalDependencies, ...devDependencies, ...dependencies })) {
      const inside = version.startsWith('link:')
      if (!inside && !name.startsWith(scope)) continue
      const installed = path.join(base, dir, 'node_modules', name)
      if (!existsSync(installed)) {
        // A build for another platform is optional, and is not installed.
        if (!optionalDependencies?.[name]) problems.push(`${name} is not installed in ${dir}`)
        continue
      }
      const real = realpathSync(installed)
      const wanted = inside ? path.join(base, dir, version.slice('link:'.length)) : version.replace(/\(.*$/s, '')
      const found = (JSON.parse(readFileSync(path.join(real, 'package.json'), 'utf-8')) as { version: string }).version
      if (inside && real !== wanted) problems.push(`${name} resolves to ${found} outside the repository`)
      else if (!inside && found !== wanted) problems.push(`${name} is ${found}, and the lockfile has ${wanted}`)
      else if (inside) visit(path.relative(base, wanted).split(path.sep).join('/'))
    }
  }
  visit(folder)
  if (problems.length > 0) {
    throw new SurfaceError(
      `the dependencies of ${folder} are not the ones of the repository. Run \`pnpm install\`:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`,
    )
  }
}
