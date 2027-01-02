/**
 * The rules of the docs contract. Each one compares the pages of a collection
 * with the contract and returns what is wrong.
 *
 * The page types, the sections and the packages are data: nothing here names
 * one. The level and the value of a rule are in the file of its entity.
 */
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { compareValues, MONOREPO, type PackageCollection } from './collections'
import type { Diagnostic } from './diagnostics'
import { ContractError, type Contract } from './load'
import { holds, type Condition, type PageType, type Rule } from './schema'
import { parsePage, type Page, type Section } from './sections'

/** The component that puts in a page what an entry of `surface` reads. */
export const SOURCE_TAG = 'FromSource'

/** The field in which a page declares its type. */
const TYPE_FIELD = 'pageType'

interface ContractPage extends Page {
  file: string
  /** Its path in the documentation root, without the extension. */
  name: string
  /** The line of each field of the frontmatter. */
  lineOf: (field: string) => number
  /** Its type, when it declares one that exists. */
  typeName: string | null
  type: PageType | null
}

interface Found {
  file: string
  line: number
  section?: string
  message: string
}

interface Input {
  contract: Contract
  collection: PackageCollection
  pages: readonly ContractPage[]
  /** The value of the rule, from the contract. */
  value: Rule['value']
}

const quote = (text: string) => `"${text}"`

function describe(condition: Condition): string {
  const [[field, expected]] = Object.entries(condition)
  return `${field}: ${expected}`
}

function applies(item: { when?: Condition; unless?: Condition }, collection: PackageCollection): boolean {
  return (
    (!item.when || holds(item.when, collection.values)) && (!item.unless || !holds(item.unless, collection.values))
  )
}

/** Pages of a known type that the collection can have. */
function typed(pages: readonly ContractPage[], collection: PackageCollection) {
  return pages.filter(
    (page): page is ContractPage & { typeName: string; type: PageType } =>
      page.type !== null && applies(page.type, collection),
  )
}

/** The problems of the frontmatter, in the type of the page or in any other field. */
function frontmatterProblems({ contract, collection, pages }: Input, wanted: (field: string) => boolean): Found[] {
  const valuesFrom = (source: string): readonly string[] => {
    if (source === 'page-types') return [...contract.pageTypes.keys()]
    const list = collection.values[source.replace(/^collection\./, '')]
    return Array.isArray(list) ? list.map(String) : []
  }
  return pages.flatMap((page) =>
    compareValues(contract.page, page.frontmatter, valuesFrom)
      .filter(({ field }) => wanted(field))
      .map(({ field, problem }) => ({
        file: page.file,
        line: page.lineOf(field),
        message: `The field ${quote(field)} ${problem}.`,
      })),
  )
}

/** The field of a page that takes its value from a list of the collection. */
function fieldFrom(contract: Contract, list: string): string {
  const found = Object.entries(contract.page.fields).find(([, field]) => field['values-from'] === `collection.${list}`)
  if (!found) {
    throw new ContractError('contract/page.yaml', [`no field has values-from: collection.${list}, and a page type needs it`])
  }
  return found[0]
}

/**
 * Whether the collection declares the code that a generated page needs: an entry
 * of `surface` for the value that the page type asks for, as `interfaces: api`.
 */
function hasCode(contract: Contract, collection: PackageCollection, type: PageType): boolean {
  const entries = (collection.values.surface ?? []) as Record<string, unknown>[]
  const [list, expected] = Object.entries(type.when ?? {})[0] ?? []
  const field = Object.entries(contract.collection.fields.surface.fields ?? {}).find(([, { 'values-from': from }]) => from === `collection.${list}`)?.[0]
  return field === undefined ? entries.length > 0 : entries.some((entry) => entry[field] === expected)
}

function requiredPages({ contract, collection, pages }: Input): Found[] {
  const missing: Found[] = []
  for (const [name, type] of contract.pageTypes) {
    if (!type.required || !applies(type, collection)) continue
    const ofType = pages.filter((page) => page.typeName === name)
    if (type.generated && hasCode(contract, collection, type)) continue
    const why = type.when ? `A collection with ${describe(type.when)} needs` : 'Every collection of a package needs'
    const report = (what: string) => missing.push({ file: collection.file, line: 1, message: `Missing page: ${what}` })
    const onePer = type['one-per']
    if (!onePer) {
      if (ofType.length === 0) report(`no page has ${TYPE_FIELD}: ${name}. ${why} one.`)
      continue
    }
    const field = fieldFrom(contract, onePer)
    for (const value of (collection.values[onePer] ?? []) as unknown[]) {
      if (ofType.some((page) => page.frontmatter[field] === value)) continue
      report(`no page has ${TYPE_FIELD}: ${name} and ${field}: ${value}. ${why} one for each of its ${onePer}.`)
    }
  }
  return missing
}

function allowedPages({ collection, pages }: Input): Found[] {
  return pages.flatMap((page) => {
    if (!page.type || applies(page.type, collection)) return []
    const { when, unless } = page.type
    const reason = when && !holds(when, collection.values) ? `only for a collection with ${describe(when)}` : `not for a collection with ${describe(unless ?? {})}`
    return {
      file: page.file,
      line: page.lineOf(TYPE_FIELD),
      message: `A page of type ${quote(page.typeName ?? '')} is ${reason}.`,
    }
  })
}

function folderEntries({ collection, pages }: Input): Found[] {
  return typed(pages, collection).flatMap((page) => {
    if (!page.type['folder-entry']) return []
    const folder = path.posix.dirname(page.file)
    const isEntry = path.posix.basename(page.file) === 'index.mdx' && folder !== collection.root
    const others = pages.filter(({ file }) => file !== page.file && file.startsWith(`${folder}/`))
    if (isEntry && others.length > 0) return []
    return {
      file: page.file,
      line: page.lineOf(TYPE_FIELD),
      message: isEntry
        ? `This folder has no other page. A page of type ${quote(page.typeName)} is the entry of a folder with other pages.`
        : `A page of type ${quote(page.typeName)} must be the index.mdx of a folder with other pages.`,
    }
  })
}

function folderNames({ collection, pages, value }: Input): Found[] {
  const names = Array.isArray(value) ? value : []
  const reported = new Set<string>()
  return pages.flatMap((page) => {
    const folders = path.posix.relative(collection.root, page.file).split('/').slice(0, -1)
    return folders.flatMap((folder, index) => {
      const full = folders.slice(0, index + 1).join('/')
      if (!names.includes(folder) || reported.has(full)) return []
      reported.add(full)
      return {
        file: page.file,
        line: 1,
        message: `The folder ${quote(`${full}/`)} is named by a type of page. Name it by its topic.`,
      }
    })
  })
}

/** Headings that a page type compares: the page has one group, or one for each entry. */
interface Group {
  /** The heading of the entry, when the sections repeat inside each one. */
  entry: Section | null
  sections: readonly Section[]
}

/** Listed sections are at the first level, or right under the heading of an entry. */
function groupsOf(page: ContractPage & { type: PageType }): Group[] {
  const top = page.sections.filter(({ depth }) => depth === 2)
  if (!page.type['per-entry']) return [{ entry: null, sections: top }]
  return top.map((entry, index) => {
    const from = page.sections.indexOf(entry) + 1
    const next = top[index + 1]
    const to = next ? page.sections.indexOf(next) : page.sections.length
    return { entry, sections: page.sections.slice(from, to).filter(({ depth }) => depth === 3) }
  })
}

type ListedSection = PageType['sections'][number]

function listedAs(type: PageType, section: Section): ListedSection | undefined {
  const heading = section.heading.toLowerCase()
  return type.sections.find((listed) =>
    [listed.heading, ...(listed.accepts ?? [])].some((accepted) => accepted.toLowerCase() === heading),
  )
}

const sectionId = (page: ContractPage, section: Section) => `${page.name}#${section.anchor}`

function requiredSections({ collection, pages }: Input): Found[] {
  return typed(pages, collection).flatMap((page) =>
    groupsOf(page).flatMap(({ entry, sections }) =>
      page.type.sections
        .filter((listed) => listed.required && applies(listed, collection))
        .filter((listed) => !sections.some((section) => listedAs(page.type, section) === listed))
        .map((listed) => ({
          file: page.file,
          line: entry?.line ?? 1,
          ...(entry ? { section: sectionId(page, entry) } : {}),
          message:
            `Missing section ${quote(listed.heading)}${entry ? ` in the entry ${quote(entry.heading)}` : ''}. ` +
            `${entry ? 'Each entry of a page' : 'A page'} of type ${quote(page.typeName)} requires it` +
            `${listed.when ? ` in a collection with ${describe(listed.when)}` : ''}.`,
        })),
    ),
  )
}

function allowedSections({ collection, pages }: Input): Found[] {
  return typed(pages, collection).flatMap((page) =>
    groupsOf(page).flatMap(({ sections }) =>
      sections.flatMap((section) => {
        const listed = listedAs(page.type, section)
        const found = { file: page.file, line: section.line, section: sectionId(page, section) }
        const where = `a page of type ${quote(page.typeName)}`
        if (!listed) {
          if (page.type['other-sections']) return []
          return { ...found, message: `The section ${quote(section.heading)} is not one of the sections of ${where}.` }
        }
        if (applies(listed, collection)) return []
        const reason =
          listed.when && !holds(listed.when, collection.values)
            ? `only in a collection with ${describe(listed.when)}`
            : `not in a collection with ${describe(listed.unless ?? {})}`
        return { ...found, message: `The section ${quote(section.heading)} does not apply here: ${where} has it ${reason}.` }
      }),
    ),
  )
}

function sectionOrder({ collection, pages }: Input): Found[] {
  return typed(pages, collection).flatMap((page) =>
    groupsOf(page).flatMap(({ sections }) => {
      let last: { section: Section; position: number } | null = null
      return sections.flatMap((section) => {
        const listed = listedAs(page.type, section)
        if (!listed || !applies(listed, collection)) return []
        const position = page.type.sections.indexOf(listed)
        if (!last || position >= last.position) {
          last = { section, position }
          return []
        }
        return {
          file: page.file,
          line: section.line,
          section: sectionId(page, section),
          message:
            `The section ${quote(section.heading)} comes after ${quote(last.section.heading)}. ` +
            `A page of type ${quote(page.typeName)} has it before.`,
        }
      })
    }),
  )
}

function sectionSizes({ pages, value }: Input): Found[] {
  const limit = Number(value)
  return pages.flatMap((page) =>
    page.sections
      .filter(({ words }) => words > limit)
      .map((section) => ({
        file: page.file,
        line: section.line,
        section: sectionId(page, section),
        message:
          `The section ${quote(section.heading)} has ${section.words} words. The limit is ${limit}, code excluded. ` +
          'Split it or shorten it.',
      })),
  )
}

/**
 * Every interface and every language has code to generate its reference from.
 * What an entry covers is each field that takes its value from a list of the
 * collection.
 */
function coveredInterfaces({ contract, collection }: Input): Found[] {
  const list = (field: string) => (collection.values[field] ?? []) as unknown[]
  const entries = list('surface') as Record<string, unknown>[]
  // The reference that the collection does not have needs no code.
  const excused = (name: string, value: unknown) =>
    [...contract.pageTypes.values()].some(({ when, unless }) => when?.[name] === value && unless && holds(unless, collection.values))
  return Object.entries(contract.collection.fields.surface.fields ?? {}).flatMap(([field, { 'values-from': from }]) =>
    from === undefined
      ? []
      : list(from.replace(/^collection\./, ''))
          .filter((value) => !entries.some((entry) => entry[field] === value) && !excused(from.replace(/^collection\./, ''), value))
          .map((value) => ({
            file: collection.file,
            line: 1,
            message: `No entry of "surface" has ${field}: ${value}, so its reference cannot be generated.`,
          })),
  )
}

/** The tags of the pages and the entries of `surface` name each other. */
function sourceTags({ collection, pages, value }: Input): Found[] {
  const entries = (collection.values.surface ?? []) as Record<string, unknown>[]
  const tags = pages.flatMap((page) => page.tags.filter(({ name }) => name === SOURCE_TAG).map((tag) => ({ ...tag, file: page.file })))
  const needPage = Array.isArray(value) ? value : []
  const ids = entries.map(({ id }) => String(id))
  return [
    ...tags.flatMap(({ file, line, block, attributes: { entry } }) => {
      const report = (message: string) => [{ file, line, message }]
      if (!block) return report(`The tag ${SOURCE_TAG} is inside a sentence. Put it alone in its line.`)
      if (entry === undefined) return report(`The tag ${SOURCE_TAG} has no entry. Write <${SOURCE_TAG} entry="..." />.`)
      if (ids.includes(entry)) return []
      return report(`The tag ${SOURCE_TAG} names the entry ${quote(entry)}, which "surface" does not have. It has: ${ids.join(', ') || 'none'}.`)
    }),
    ...entries
      .filter(({ id, interface: covers, adapter }) => [covers, adapter].some((item) => needPage.includes(String(item))) && !tags.some(({ attributes }) => attributes.entry === id))
      .map(({ id }) => ({ file: collection.file, line: 1, message: `No page shows the entry ${quote(String(id))} of "surface". Put <${SOURCE_TAG} entry="${id}" /> in one.` })),
  ]
}

type Check = (input: Input) => Found[]

/** By entity and name, as in the files of the contract. */
const CHECKS: Readonly<Record<'collection' | 'page' | 'section', Readonly<Record<string, Check>>>> = {
  collection: {
    surface: coveredInterfaces,
    'from-source': sourceTags,
  },
  page: {
    type: (input) => frontmatterProblems(input, (field) => field === TYPE_FIELD),
    required: requiredPages,
    allowed: allowedPages,
    fields: (input) => frontmatterProblems(input, (field) => field !== TYPE_FIELD),
    'folder-name': folderNames,
    'folder-entry': folderEntries,
  },
  section: {
    required: requiredSections,
    allowed: allowedSections,
    order: sectionOrder,
    'max-words': sectionSizes,
  },
}

/** What each rule needs in `value`. A rule that is not here has none. */
const VALUES: Readonly<Record<string, 'number' | 'list'>> = {
  'collection-from-source': 'list',
  'page-folder-name': 'list',
  'section-max-words': 'number',
}

interface ActiveRule extends Rule {
  id: string
  check: Check
}

/** The rules of the contract, each one with its check. One without the other is an error. */
function activeRules(contract: Contract): ActiveRule[] {
  return (['collection', 'page', 'section'] as const).flatMap((entity) => {
    const rules = contract[entity].rules
    const problems: string[] = []
    for (const name of new Set([...Object.keys(rules), ...Object.keys(CHECKS[entity])])) {
      if (!Object.hasOwn(CHECKS[entity], name)) problems.push(`rules.${name}: no script checks this rule`)
      else if (!Object.hasOwn(rules, name)) problems.push(`rules.${name}: is missing`)
      else {
        const value = rules[name].value
        const given = value === undefined ? undefined : Array.isArray(value) ? 'list' : 'number'
        const needed = VALUES[`${entity}-${name}`]
        if (given !== needed) problems.push(`rules.${name}.value: ${needed ? `must be a ${needed}` : 'is not used by this rule'}`)
      }
    }
    if (problems.length > 0) throw new ContractError(`contract/${entity}.yaml`, problems)
    return Object.entries(rules).map(([name, rule]) => ({ ...rule, id: `${entity}-${name}`, check: CHECKS[entity][name] }))
  })
}

function readPage(contract: Contract, collection: PackageCollection, file: string, monorepo: string): ContractPage {
  const source = readFileSync(path.join(monorepo, file), 'utf-8')
  let page: Page
  try {
    page = parsePage(source)
  } catch (error) {
    throw new ContractError(file, [`cannot be read: ${(error as Error).message}`])
  }
  const declared = page.frontmatter[TYPE_FIELD]
  const type = typeof declared === 'string' ? contract.pageTypes.get(declared) : undefined
  const lines = source.split('\n')
  return {
    ...page,
    file,
    name: path.posix.relative(collection.root, file).replace(/\.mdx$/, ''),
    lineOf: (field) => (Object.hasOwn(page.frontmatter, field) ? lines.findIndex((line) => line.startsWith(`${field}:`)) + 1 || 1 : 1),
    typeName: type ? String(declared) : null,
    type: type ?? null,
  }
}

/** Compares the pages of the collections with every rule of the contract. */
export function checkCollections(
  contract: Contract,
  collections: readonly PackageCollection[],
  monorepo: string = MONOREPO,
): Diagnostic[] {
  const rules = activeRules(contract)
  return collections.flatMap((collection) => {
    const pages = collection.pages.map((file) => readPage(contract, collection, file, monorepo))
    return rules.flatMap(({ id, level, value, check }) =>
      check({ contract, collection, pages, value }).map(({ file, line, section, message }) => ({
        rule: id,
        level,
        collection: collection.name,
        file,
        line,
        section: section ?? null,
        message,
      })),
    )
  })
}
