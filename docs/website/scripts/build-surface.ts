#!/usr/bin/env bun
/**
 * Builds the public surface of the packages: the facts that the generated
 * reference shows, read from the code of this checkout. Each entry that a
 * versions file declares in `surface` becomes one file,
 * `.surface/<package>/<entry>.json`, which git ignores.
 *
 * Usage:
 *   npm run docs:surface
 *   npm run docs:surface -- [--package <name>] [--entry <id>] [--json | --github]
 *                           [--no-prepare] [--root <dir>] [--versions <dir>] [--out <dir>]
 *                           [--before <dir>]
 *
 * `--package` and `--entry` build one package or one of its entries. `--json`
 * prints the report as JSON, and `--github` also writes it in the job summary.
 * `--no-prepare` skips the builds that an entry asks for, when they are done.
 * `--root` reads another checkout, `--versions` other values. `--before` has
 * the surfaces of another commit: the report then lists what is new or changed
 * since it and has no description.
 *
 * Exits with 0 when every surface was built, even with unresolved types, and
 * with 2 when one cannot be built or the arguments are not valid.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import { MONOREPO } from './contract/collections'
import { build, clear, prepare, readPackages, write } from './surface/build'
import { isLinked, needs } from './surface/entries'
import type { Surface } from './surface/ir'
import { report, toSummary, toText, type Report } from './surface/report'

const WEBSITE = path.resolve(import.meta.dirname, '..')

export interface Output {
  code: 0 | 2
  stdout: string
  stderr: string
  summary: string
}

export async function run(argv: readonly string[]): Promise<Output> {
  try {
    const { values: args } = parseArgs({
      args: [...argv],
      options: {
        package: { type: 'string' },
        entry: { type: 'string' },
        json: { type: 'boolean', default: false },
        github: { type: 'boolean', default: false },
        'no-prepare': { type: 'boolean', default: false },
        root: { type: 'string', default: MONOREPO },
        versions: { type: 'string' },
        out: { type: 'string', default: path.join(WEBSITE, '.surface') },
        before: { type: 'string' },
      },
    })
    if (args.entry !== undefined && args.package === undefined) throw new Error('--entry needs --package')
    const root = path.resolve(args.root)
    const all = readPackages(path.resolve(args.versions ?? path.join(root, path.relative(MONOREPO, WEBSITE), 'versions')))
    const packages = args.package === undefined ? all : all.filter(({ name }) => name === args.package)
    if (packages.length === 0) throw new Error(`no package "${args.package}" declares a surface. There are: ${all.map(({ name }) => name).join(', ')}`)
    const reports: Report[] = []
    for (const item of packages) {
      const ids = item.entries.map(({ id }) => id).filter((id) => args.entry === undefined || id === args.entry)
      if (ids.length === 0) throw new Error(`"${item.name}" has no entry "${args.entry}". There are: ${item.entries.map(({ id }) => id).join(', ')}`)
      // An old file must not look like the result of this run.
      for (const id of ids) clear(args.out, item.name, id)
      if (!args['no-prepare']) prepare(root, item.entries.filter(({ id }) => ids.includes(id)).flatMap((entry) => needs(item, entry)))
      for (const surface of await build(root, item, ids)) {
        write(args.out, item.name, surface)
        // An entry that the other commit does not have is not compared: all of it would be new.
        const old = args.before && path.join(args.before, item.name, `${surface.entry}.json`)
        const before = old && existsSync(old) ? (JSON.parse(readFileSync(old, 'utf-8')) as Surface) : undefined
        reports.push(report(item.name, surface, item.entries.some((entry) => entry.id === surface.entry && isLinked(item, entry)), before))
      }
    }
    return {
      code: 0,
      stdout: args.json ? JSON.stringify(reports, null, 2) : toText(reports),
      stderr: '',
      summary: args.github ? toSummary(reports) : '',
    }
  } catch (error) {
    return { code: 2, stdout: '', stderr: (error as Error).message, summary: '' }
  }
}

if (import.meta.main) {
  const { code, stdout, stderr, summary } = await run(process.argv.slice(2))
  if (stdout) console.log(stdout)
  if (stderr) console.error(stderr)
  if (summary && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
  process.exitCode = code
}
