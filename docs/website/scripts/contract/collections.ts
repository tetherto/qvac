/**
 * The collections that document a package: what each one declares, compared
 * with `contract/collection.yaml`, and the pages of its documentation root.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { parseVersionsFile } from '../../src/lib/versions-file'
import { ContractError } from './load'
import { holds, type Entity, type Field, type Values } from './schema'

export const MONOREPO = path.resolve(import.meta.dirname, '..', '..', '..', '..')

/**
 * The folder of the values, from the root of the repository. The contract says
 * it, in `values-in`: `<folder>/<name>.json`.
 */
function valuesFolder(collection: Entity, monorepo: string): string {
  const pattern = collection['values-in']
  const folder = path.posix.dirname(pattern)
  if (path.posix.basename(pattern) !== '<name>.json') {
    throw new ContractError('contract/collection.yaml', [`values-in: "${pattern}" must end with /<name>.json`])
  }
  if (!existsSync(path.join(monorepo, folder))) {
    throw new ContractError('contract/collection.yaml', [`values-in: the folder ${folder} does not exist`])
  }
  return folder
}

export interface PackageCollection {
  /** The name of its file, without the extension: `sdk`. */
  name: string
  /** The file of its values, from the root of the repository. */
  file: string
  values: Values
  /** The folder of its pages, from the root of the repository. */
  root: string
  /** Its pages, from the root of the repository. */
  pages: readonly string[]
}

function typeProblem(field: Field, value: unknown): string | null {
  switch (field.type) {
    case 'text':
    case 'one-of':
      return typeof value === 'string' && value !== '' ? null : 'must be text'
    case 'number':
      return typeof value === 'number' ? null : 'must be a number'
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false'
    case 'list':
      return Array.isArray(value) ? null : 'must be a list'
    case 'objects':
      return Array.isArray(value) && value.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))
        ? null
        : 'must be a list of objects'
    case 'map':
      return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((item) => typeof item === 'string')
        ? null
        : 'must be names, each one with a text'
    case 'condition':
      return typeof value === 'object' ? null : 'must be a condition'
  }
}

/** What is wrong with a value that a field accepts only from its `values`. */
function acceptedProblems(accepted: readonly string[], value: unknown): string[] {
  const given = Array.isArray(value) ? value : [value]
  const options = accepted.join(', ')
  if (given.length === 0) return [`needs at least one of: ${options}`]
  return [
    ...given.filter((item) => !accepted.includes(String(item))).map((item) => `"${item}" is not one of: ${options}`),
    ...given.filter((item, index) => given.indexOf(item) !== index).map((item) => `"${item}" is declared twice`),
  ]
}

export interface ValueProblem {
  field: string
  problem: string
}

/** The accepted values of a field whose `values-from` points outside its file. */
export type ValuesFrom = (source: string) => readonly string[]

/** Compares declared values with the fields of an entity. */
export function compareValues(entity: Pick<Entity, 'fields'>, values: Values, valuesFrom?: ValuesFrom): ValueProblem[] {
  const problems: ValueProblem[] = []
  const report = (field: string, problem: string) => problems.push({ field, problem })
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(entity.fields, name)) report(name, 'is not a field of the contract')
  }
  for (const [name, field] of Object.entries(entity.fields)) {
    const value = values[name]
    const applies = !field.when || holds(field.when, values)
    if (value === undefined || value === null) {
      if (applies && field.required) report(name, 'is required')
      continue
    }
    if (!applies) {
      report(name, `does not apply, only when ${JSON.stringify(field.when)}`)
      continue
    }
    const source = field['values-from']
    const accepted = field.values ? Object.keys(field.values) : source && valuesFrom ? valuesFrom(source) : null
    const wrongType = typeProblem(field, value)
    if (wrongType) report(name, wrongType)
    else if (field.fields) {
      // An object can take its values from the collection that it is in.
      const inside: ValuesFrom = (from) => {
        const list = values[from.replace(/^collection\./, '')]
        return Array.isArray(list) ? list.map(String) : []
      }
      ;(value as Values[]).forEach((item, index) => {
        for (const found of compareValues({ fields: field.fields ?? {} }, item, inside)) {
          report(`${name}.${index}.${found.field}`, found.problem)
        }
      })
    }
    else if (accepted) for (const problem of acceptedProblems(accepted, value)) report(name, problem)
  }
  return problems
}

/** The same comparison: one line per problem. */
export function valueProblems(entity: Entity, values: Values): string[] {
  return compareValues(entity, values).map(({ field, problem }) => `${field}: ${problem}`)
}

function pagesOf(monorepo: string, root: string): string[] {
  const full = path.join(monorepo, root)
  return readdirSync(full, { recursive: true, encoding: 'utf-8' })
    .filter((name) => name.endsWith('.mdx'))
    .map((name) => path.posix.join(root, name.split(path.sep).join('/')))
    .sort()
}

/** What is wrong with the packages that a collection forwards to, by the file of its values. */
function forwardProblems(collection: Entity, all: readonly { file: string; values: Values }[]): void {
  const needed = collection.fields.forwards?.when
  for (const { file, values } of all) {
    const problems = ((values.forwards ?? []) as { package: string }[]).flatMap(({ package: name }, index) => {
      const at = `forwards.${index}.package`
      const target = all.find((item) => item.values.package === name)
      if (!target) return [`${at}: no collection documents "${name}"`]
      return needed && !holds(needed, target.values) ? [`${at}: the collection of "${name}" does not have ${JSON.stringify(needed)}`] : []
    })
    if (problems.length > 0) throw new ContractError(file, problems)
  }
}

/**
 * Every collection of a package in this repository. Reads the working tree and
 * never `lines`, so published versions are out.
 */
export function readCollections(contract: { collection: Entity }, monorepo: string = MONOREPO): PackageCollection[] {
  const folder = valuesFolder(contract.collection, monorepo)
  const dir = path.join(monorepo, folder)
  const all = readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => {
      const where = `${folder}/${file}`
      let values: Values
      try {
        values = JSON.parse(readFileSync(path.join(dir, file), 'utf-8')) as Values
      } catch (error) {
        throw new ContractError(where, [(error as Error).message])
      }
      const problems = valueProblems(contract.collection, values)
      if (problems.length > 0) throw new ContractError(where, problems)
      return { file: where, name: path.basename(file, '.json'), values, parsed: parseVersionsFile(file, values) }
    })
  forwardProblems(contract.collection, all)
  return all.flatMap(({ file, name, values, parsed: { paths, repo } }) => {
    // Its pages are not in this repository.
    if (repo) return []
    const root = paths[0]
    if (!existsSync(path.join(monorepo, root))) {
      throw new ContractError(file, [`paths: the folder ${root} does not exist`])
    }
    return [{ name, file, values, root, pages: pagesOf(monorepo, root) }]
  })
}
