/**
 * Writes the reference of a line where the website reads it: a page for each
 * function in the folder of the line, and its data and its cards beside the
 * snapshot of the line. All of it is ignored by git.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import type { GeneratedReference } from '../../src/lib/generated-reference'
import type { ReferenceView, ViewLink } from '../../src/lib/reference-view'
import type { Reference } from './build'
import type { Link, PageDoc } from './doc'
import { catalogueText, listsOf } from './indexes'
import { LANGUAGES } from './languages'
import { CONSTANTS, ERRORS, MODELS, TYPES } from './places'
import { listView, viewOf } from './view'

/** The folder of the reference in a line, which is also its address. */
export const FOLDER = 'api'
/** Where the data and the cards are, in the snapshot of a line. */
export const DATA = '.reference'

interface Target {
  /** The folder of the line under `content/docs`. */
  pages: string
  /** The snapshot of the line. */
  snapshot: string
  website: string
  /** The name of the page type in the contract. */
  pageType: string
}

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** From the address of a card to the one of its page. */
function pageLinks(reference: Reference): (link: Link) => ViewLink {
  const pages = new Map<string, string>([...reference.pages.map(({ slug }) => slug), ...listsOf(reference).map(({ slug }) => slug)].map((slug) => [slug, `${reference.base}/${slug}`]))
  const methods = new Map<string, { page: PageDoc; call: string }>()
  for (const page of reference.pages) for (const method of page.methods ?? []) methods.set(method.slug, { page, call: method.entry.callables[0].call })
  const slugs = new Map(reference.clients.map((client) => [LANGUAGES[client].slug, client]))
  return ({ name, href, description }) => {
    const parts = href.slice(reference.base.length + 1).replace(/\.md$/, '').split('/')
    const language = reference.clients.length > 1 && slugs.has(parts.at(-1) ?? '') ? parts.pop() : undefined
    // A page has all the types, and each card has one.
    const slug = parts[0] === TYPES ? TYPES : parts.join('/')
    const method = methods.get(slug)
    const anchor = (own: string) => `#${language ? `${language}-` : ''}${own}`
    const own = method ? `${reference.base}/${method.page.slug}${anchor(method.call)}` : `${pages.get(slug) ?? `${reference.base}/${slug}`}${slug === TYPES ? anchor(name) : ''}`
    return { name, href: own, ...(description && { description }) }
  }
}

export function publish(reference: Reference, target: Target): { pages: number; cards: number } {
  const dir = path.join(target.pages, FOLDER)
  const data = path.join(target.snapshot, DATA)
  for (const old of [dir, data]) rmSync(old, { recursive: true, force: true })
  const links = pageLinks(reference)
  const label = (client: string) => LANGUAGES[client].label
  let pages = 0

  const page = (slug: string, front: Record<string, unknown>, view: ReferenceView) => {
    const file = path.join(data, 'pages', `${slug}.json`)
    write(file, JSON.stringify(view))
    const fields = { ...front, pageType: target.pageType, reference: path.relative(target.website, path.join(data, 'cards', `${slug}.md`)) }
    // A value of JSON is a value of YAML.
    write(
      path.join(dir, `${slug}.mdx`),
      `---\n${Object.entries(fields).filter(([, value]) => value !== undefined).map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join('\n')}\n---\n\n<Reference data=${JSON.stringify(path.relative(target.website, file))} />\n`,
    )
    pages++
  }

  for (const item of reference.pages) {
    const row = reference.index.find(({ slug }) => slug === item.slug)
    const names = [...new Set(Object.values(row?.names ?? {}).flat())].filter((name) => name !== item.title)
    page(
      item.slug,
      {
        title: item.title,
        titleStyle: 'code',
        ...(item.kind === 'part' && { sidebarTitle: item.title.split(': ').pop() }),
        description: row?.description?.replaceAll('`', '') ?? (item.from ? `Options of ${item.from.name}.` : undefined),
        ...(names.length > 0 && { names }),
      },
      viewOf(item, reference, links),
    )
  }

  const { catalogue, sentence } = reference
  const text = catalogueText(reference)
  for (const { slug, title, description } of listsOf(reference)) {
    const own: Record<string, () => { view: ReferenceView; names: string[] }> = {
      [MODELS]: () => ({ view: { kind: 'names', sentence, text, groups: catalogue.groups }, names: [] }),
      [CONSTANTS]: () => ({ view: { kind: 'values', sentence, text, rows: catalogue.constants }, names: catalogue.constants.map(({ name }) => name) }),
      [TYPES]: () => ({ view: listView(reference, TYPES, links), names: [] }),
      [ERRORS]: () => ({ view: listView(reference, ERRORS, links), names: [] }),
    }
    const { view, names } = own[slug]()
    page(slug, { title, description, ...(names.length > 0 && { names }) }, view)
  }

  const rows = (kind: 'function' | 'object') =>
    reference.index
      .filter((row) => row.kind === kind)
      .map((row) => ({
        id: row.name.toLowerCase(),
        name: row.name,
        href: `${reference.base}/${row.slug}`,
        languages: Object.keys(row.names).map(label),
        ...(row.description && { description: row.description }),
        ...(row.deprecated !== undefined && { deprecated: row.deprecated }),
      }))
  const several = reference.clients.length > 1
  const about: GeneratedReference = {
    base: reference.base,
    sentence,
    cards: several ? reference.clients.map((client) => ({ name: label(client), href: `${reference.base}/${LANGUAGES[client].slug}.md` })) : [{ name: label(reference.clients[0]), href: `${reference.base}.md` }],
  }
  page(
    'index',
    { title: 'API reference', sidebarTitle: 'API', icon: 'BookA', description: `Every public function, object, type and error of ${reference.package}.` },
    {
      kind: 'index',
      sentence,
      lists: listsOf(reference).map(({ slug, title, description }) => ({ name: title, href: `${reference.base}/${slug}`, description })),
      groups: [{ title: 'Functions', rows: rows('function') }, { title: 'Objects', rows: rows('object') }].filter(({ rows: own }) => own.length > 0),
      cards: about.cards,
    },
  )

  // One closed entry in the sidebar. Its name leads to the index.
  const lists = listsOf(reference).map(({ slug }) => slug)
  const title = (slug: string) => (reference.pages.find((item) => item.slug === slug)?.title ?? slug).toLowerCase()
  const entries = [...new Set(reference.pages.map(({ slug }) => slug.split('/')[0]))].sort((a, b) => (title(a) < title(b) ? -1 : 1))
  write(path.join(dir, 'meta.json'), `${JSON.stringify({ title: 'API', icon: 'BookA', defaultOpen: false, pages: [...lists, ...entries] }, null, 2)}\n`)
  for (const folder of new Set(reference.pages.filter(({ kind }) => kind === 'part').map(({ slug }) => path.dirname(slug)))) {
    const own = reference.pages.find(({ slug }) => path.dirname(slug) === folder)
    write(path.join(dir, folder, 'meta.json'), `${JSON.stringify({ title: own?.title.split(': ')[0], defaultOpen: false }, null, 2)}\n`)
  }

  for (const [file, content] of reference.cards) write(path.join(data, 'cards', `${file}.md`), content)
  write(path.join(data, 'reference.json'), `${JSON.stringify(about, null, 2)}\n`)
  return { pages, cards: reference.cards.size }
}
