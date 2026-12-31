#!/usr/bin/env bun
/**
 * Compares the documentation of every package with the docs contract
 * (`docs/website/contract/`). Reads only the working tree.
 *
 * Usage:
 *   npm run docs:contract
 *   npm run docs:contract -- [--collection <name>] [--json | --github]
 *
 * `--collection` checks one collection, by the name of its file of values.
 * `--json` writes the problems as JSON. `--github` writes annotations, and the
 * complete list to the job summary.
 *
 * Exits with 0 when no problem is an error, 1 when at least one is, and 2 when
 * the contract, the values of a collection or the arguments are not valid.
 */
import { appendFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { MONOREPO, readCollections } from './contract/collections'
import { toGithubAnnotations, toGithubSummary, toJson, toText } from './contract/diagnostics'
import { loadContract } from './contract/load'
import { checkCollections } from './contract/rules'

export interface Output {
  code: 0 | 1 | 2
  stdout: string
  stderr: string
  /** For the job summary of GitHub. */
  summary: string
}

export function run(argv: readonly string[], contractDir?: string, monorepo: string = MONOREPO): Output {
  try {
    const { values: args } = parseArgs({
      args: [...argv],
      options: {
        collection: { type: 'string' },
        json: { type: 'boolean', default: false },
        github: { type: 'boolean', default: false },
      },
    })
    if (args.json && args.github) throw new Error('--json and --github cannot be used together')
    const contract = loadContract(contractDir)
    const all = readCollections(contract, monorepo)
    const collections = args.collection === undefined ? all : all.filter(({ name }) => name === args.collection)
    if (args.collection !== undefined && collections.length === 0) {
      throw new Error(`no collection "${args.collection}". There are: ${all.map(({ name }) => name).join(', ')}`)
    }
    const diagnostics = checkCollections(contract, collections, monorepo)
    return {
      code: diagnostics.some(({ level }) => level === 'error') ? 1 : 0,
      stdout: args.json ? toJson(diagnostics) : args.github ? toGithubAnnotations(diagnostics) : toText(diagnostics),
      stderr: '',
      summary: args.github ? toGithubSummary('Docs contract', diagnostics) : '',
    }
  } catch (error) {
    return { code: 2, stdout: '', stderr: (error as Error).message, summary: '' }
  }
}

if (import.meta.main) {
  const { code, stdout, stderr, summary } = run(process.argv.slice(2))
  if (stdout) console.log(stdout)
  if (stderr) console.error(stderr)
  if (summary && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
  process.exitCode = code
}
