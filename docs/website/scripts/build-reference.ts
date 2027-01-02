#!/usr/bin/env bun
/**
 * Builds the references of a package from its surfaces, to read or to check it:
 *
 *   npm run docs:surface -- --package <name>
 *   npm run docs:reference -- --package <name>
 *
 * `--built` takes every reference whose surface is there. `--github` also writes
 * the report in the summary of the job.
 *
 * It writes the cards and a report in `.reference/<name>/<interface>/`.
 * The website builds the same thing when it materializes its lines.
 */
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import { modelsOf, referencePackages } from './reference/interfaces'
import { forwardsTo, missingSurfaces, readCollections, WEBSITE } from './reference/load'

export interface Result {
  code: number
  stdout: string
  stderr: string
}

export function run(argv: readonly string[]): Result {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        package: { type: 'string', multiple: true },
        built: { type: 'boolean', default: false },
        github: { type: 'boolean', default: false },
        versions: { type: 'string', default: path.join(WEBSITE, 'versions') },
        surfaces: { type: 'string', default: path.join(WEBSITE, '.surface') },
        out: { type: 'string', default: path.join(WEBSITE, '.reference') },
        version: { type: 'string', default: 'preview' },
      },
    })
    const packages = referencePackages(values.versions)
    const unknown = (values.package ?? []).filter((name) => !packages.some((item) => item.name === name))
    if (unknown.length > 0) return { code: 2, stdout: '', stderr: `no package with a reference has this name: ${unknown.join(', ')}. There are: ${packages.map(({ name }) => name).join(', ')}` }
    const texts: string[] = []
    const asked = packages.filter(({ name }) => !values.package || values.package.includes(name)).flatMap((item) => modelsOf(item).map((model) => ({ item, model })))
    for (const { item, model } of asked.filter((one) => !(values.built && missingSurfaces(one.item, values.surfaces, one.model.interface).length > 0))) {
      const forwards = forwardsTo(item.package, readCollections(values.versions))
      const reference = model.build(item, { surfaces: values.surfaces, version: values.version, base: `/${item.name}/${model.interface}`, forwards })
      const dir = path.join(values.out, item.name, model.interface)
      // Only what this command wrote before.
      rmSync(path.join(dir, 'cards'), { recursive: true, force: true })
      for (const [file, text] of reference.cards) {
        const target = path.join(dir, 'cards', `${file}.md`)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, text)
      }
      writeFileSync(path.join(dir, 'report.txt'), `${reference.report(Infinity)}\n`)
      texts.push(reference.report())
    }
    const stdout = texts.join('\n\n')
    if (values.github && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Generated reference\n\n\`\`\`text\n${stdout}\n\`\`\`\n`)
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return { code: 1, stdout: '', stderr: (error as Error).message }
  }
}

if (import.meta.main) {
  const { code, stdout, stderr } = run(process.argv.slice(2))
  if (stdout) console.log(stdout)
  if (stderr) console.error(stderr)
  process.exit(code)
}
