#!/usr/bin/env node
/**
 * Flags LLMs whose tool-call format the SDK does not recognize, before they ship.
 *
 * Checks the completion models a diff adds to the registry (`models.prod.json`)
 * or the SDK constants (`models.ts`); a change to `@qvac/llm-llamacpp` or to the
 * dialect tables also checks every constant, and a warning the base revision
 * already has is reported as a notice. Reads GGUF headers over HTTP Range
 * requests. Exits 1 when any model has a warning.
 *
 * Usage:
 *   node .github/scripts/check-tool-dialects.mjs --base <sha>   # what a diff adds
 *   node .github/scripts/check-tool-dialects.mjs --all          # every registry LLM and constant
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  addedModels,
  annotation,
  checkModel,
  formatReport,
  httpRangeReader,
  llamacppVersions,
  modelsFromConstants,
  modelsFromRegistry,
  uniqueByFile,
  withoutBaseWarnings
} from './lib/tool-dialects.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

const REGISTRY = 'packages/registry-server/data/models.prod.json'
const CONSTANTS = 'packages/inference/src/models/registry/models.ts'
const MANIFESTS = ['packages/inference/package.json', 'packages/sdk/package.json']
const DIALECT_TABLES = 'packages/inference/src/utils/tools/dialect-match.ts'
const CONCURRENCY = 6

function parseArgs(argv) {
  const args = { base: '', all: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') {
      args.base = argv[++i] ?? ''
      if (!args.base) throw new Error('--base needs a git revision')
    } else if (argv[i] === '--all') {
      args.all = true
    } else {
      throw new Error(`unknown argument: ${argv[i]}`)
    }
  }
  if (!args.base && !args.all) throw new Error('pass --base <sha> or --all')
  return args
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

function showAt(revision, path) {
  try {
    return git(['show', `${revision}:${path}`])
  } catch {
    return undefined
  }
}

function registryAt(revision) {
  const text = revision ? showAt(revision, REGISTRY) : readFileSync(join(ROOT, REGISTRY), 'utf8')
  return text === undefined ? [] : modelsFromRegistry(JSON.parse(text))
}

// models.ts has only type imports, so Node runs it with the types stripped.
async function constantsAt(revision, scratch) {
  let file = join(ROOT, CONSTANTS)
  if (revision) {
    const text = showAt(revision, CONSTANTS)
    if (text === undefined) return []
    file = join(scratch, `models-${revision.slice(0, 12)}.ts`)
    writeFileSync(file, text)
  }
  const { models } = await import(pathToFileURL(file).href)
  return modelsFromConstants(models)
}

// The base revision's dialect tables, to tell its warnings from new ones.
async function classifyAt(revision, scratch) {
  const text = showAt(revision, DIALECT_TABLES)
  if (text === undefined) return undefined
  const file = join(scratch, `dialect-match-${revision.slice(0, 12)}.ts`)
  writeFileSync(file, text)
  return (await import(pathToFileURL(file).href)).classifyToolDialect
}

function manifestAt(revision, path) {
  const text = showAt(revision, path)
  return text === undefined ? undefined : JSON.parse(text)
}

// What to check: `models`, the keys of those the diff adds (`added`), and for a
// full check the base revision's constants and tables (`base`).
async function selectModels(args, scratch) {
  if (args.all) {
    const models = uniqueByFile([...(await constantsAt('', scratch)), ...registryAt('')])
    return { models, added: new Set(), scope: 'Every registry LLM and SDK constant' }
  }

  const changed = new Set(git(['diff', '--name-only', `${args.base}...HEAD`]).split('\n'))
  const bumped = MANIFESTS.filter(
    (path) =>
      changed.has(path) &&
      llamacppVersions(manifestAt(args.base, path)) !== llamacppVersions(manifestAt('HEAD', path))
  )
  // Registry entries can land before their constants exist, so they are checked in every mode.
  const addedToRegistry = changed.has(REGISTRY) ? addedModels(registryAt(''), registryAt(args.base)) : []
  const addedConstants = changed.has(CONSTANTS)
    ? addedModels(await constantsAt('', scratch), await constantsAt(args.base, scratch))
    : []
  const added = new Set([...addedToRegistry, ...addedConstants].map((model) => model.key))

  if (bumped.length > 0 || changed.has(DIALECT_TABLES)) {
    const why = bumped.length > 0 ? `@qvac/llm-llamacpp changed in ${bumped.join(', ')}` : `${DIALECT_TABLES} changed`
    const base = {
      keys: new Set((await constantsAt(args.base, scratch)).map((model) => model.key)),
      classify: await classifyAt(args.base, scratch)
    }
    const models = uniqueByFile([...(await constantsAt('', scratch)), ...addedToRegistry])
    return { models, added, base, scope: `Every SDK constant and new registry entry (${why})` }
  }

  return {
    models: uniqueByFile([...addedConstants, ...addedToRegistry]),
    added,
    scope: 'Models this pull request adds'
  }
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await fn(items[index])
      }
    })
  )
  return results
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const scratch = mkdtempSync(join(tmpdir(), 'tool-dialects-'))
  try {
    const { models, added, base, scope } = await selectModels(args, scratch)
    const readRangeFor = httpRangeReader()
    const results = await mapLimit(models, CONCURRENCY, async (model) => {
      const result = await checkModel(model, readRangeFor, { added: added.has(model.key) })
      if (result.level !== 'warning' || !base?.classify || !base.keys.has(model.key)) return result
      return withoutBaseWarnings(result, await checkModel(model, readRangeFor, { classify: base.classify }))
    })
    for (const line of results.map(annotation)) if (line) console.log(line)

    const report = formatReport(results, scope)
    console.log(report)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`)

    process.exitCode = results.some((result) => result.level === 'warning') ? 1 : 0
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 2
  })
}
