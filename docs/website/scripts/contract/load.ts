/**
 * Reads the docs contract and validates it. Every error names the file and the
 * key, because a person edits these files by hand.
 */
import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import type { z } from 'zod'
import {
  entitySchema,
  pageTypeSchema,
  PRESENT,
  SEVERAL,
  type Condition,
  type Entity,
  type PageType,
} from './schema'

const CONTRACT_DIR = path.resolve(import.meta.dirname, '..', '..', 'contract')
const PAGE_TYPES = 'page-types'

/** The contract, or the values of a collection, cannot be used as written. */
export class ContractError extends Error {
  constructor(file: string, problems: readonly string[]) {
    super(`${file} is not valid:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`)
    this.name = 'ContractError'
  }
}

export interface Entities {
  collection: Entity
  page: Entity
  section: Entity
}

export interface Contract extends Entities {
  pageTypes: ReadonlyMap<string, PageType>
}

function readYaml<T extends z.ZodType>(dir: string, name: string, schema: T): z.infer<T> {
  const file = `contract/${name}`
  let raw: unknown
  try {
    raw = parse(readFileSync(path.join(dir, name), 'utf-8'))
  } catch (error) {
    throw new ContractError(file, [(error as Error).message])
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    throw new ContractError(
      file,
      result.error.issues.map((issue) => `${issue.path.join('.') || '(file)'}: ${issue.message}`),
    )
  }
  return result.data
}

/** What is wrong with a condition on the fields of an entity, or `null`. */
function conditionProblem(condition: Condition, entity: Pick<Entity, 'fields'>): string | null {
  const [[name, expected]] = Object.entries(condition)
  const field = entity.fields[name]
  if (!field) return `the condition names "${name}", which is not a field`
  if (expected === PRESENT) return null
  if (expected === SEVERAL) return field.type === 'list' ? null : `"${name}" is not a list, so it cannot have several`
  if (field.type === 'boolean') {
    return typeof expected === 'boolean' ? null : `"${name}" is true or false, not "${expected}"`
  }
  if (field.values && !(String(expected) in field.values)) return `"${expected}" is not a value of "${name}"`
  return null
}

/** The conditions of the fields, at any depth. A condition compares fields of the same object. */
function fieldProblems(entity: Pick<Entity, 'fields'>, at = 'fields'): string[] {
  return Object.entries(entity.fields).flatMap(([key, field]) => {
    const problem = field.when && conditionProblem(field.when, entity)
    return [
      ...(problem ? [`${at}.${key}.when: ${problem}`] : []),
      ...(field.fields ? fieldProblems({ fields: field.fields }, `${at}.${key}.fields`) : []),
    ]
  })
}

function readEntity(dir: string, name: string): Entity {
  const file = `${name}.yaml`
  const entity = readYaml(dir, file, entitySchema)
  const problems = fieldProblems(entity)
  if (problems.length > 0) throw new ContractError(`contract/${file}`, problems)
  return entity
}

export function loadEntities(dir: string = CONTRACT_DIR): Entities {
  return {
    collection: readEntity(dir, 'collection'),
    page: readEntity(dir, 'page'),
    section: readEntity(dir, 'section'),
  }
}

/** Every page type, by the name of its file. Its conditions are on the collection. */
export function loadPageTypes(collection: Entity, dir: string = CONTRACT_DIR): ReadonlyMap<string, PageType> {
  const names = readdirSync(path.join(dir, PAGE_TYPES)).filter((name) => name.endsWith('.yaml')).sort()
  return new Map(
    names.map((name) => {
      const file = `${PAGE_TYPES}/${name}`
      const pageType = readYaml(dir, file, pageTypeSchema)
      const problems: string[] = []
      const check = (key: string, condition: Condition | undefined) => {
        const problem = condition && conditionProblem(condition, collection)
        if (problem) problems.push(`${key}: ${problem}`)
      }
      check('when', pageType.when)
      check('unless', pageType.unless)
      pageType.sections.forEach((section) => {
        check(`${section.heading}.when`, section.when)
        check(`${section.heading}.unless`, section.unless)
      })
      const onePer = pageType['one-per']
      if (onePer && collection.fields[onePer]?.type !== 'list') {
        problems.push(`one-per: "${onePer}" is not a list of the collection`)
      }
      if (problems.length > 0) throw new ContractError(`contract/${file}`, problems)
      return [path.basename(name, '.yaml'), pageType]
    }),
  )
}

export function loadContract(dir: string = CONTRACT_DIR): Contract {
  const entities = loadEntities(dir)
  return { ...entities, pageTypes: loadPageTypes(entities.collection, dir) }
}
