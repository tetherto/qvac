/** The Markdown files that are not of one function: the lists, and the choice of a language. */
import type { Reference } from './build'
import { card } from './card'
import { LANGUAGES } from './languages'
import { CONSTANTS, ERRORS, MODELS, TYPES } from './places'

/** Where a file is, and its address, for something in one language. */
type Place = (slug: string, client: string) => string

/** The lists that a package has, each one with what it is. */
export function listsOf(reference: Reference): { slug: string; title: string; description: string }[] {
  const { groups, constants } = reference.catalogue
  return [
    ...(groups.length > 0 ? [{ slug: MODELS, title: 'Models', description: `The ${groups.reduce((count, { names }) => count + names.length, 0)} constants of the models, by type of model.` }] : []),
    ...(constants.length > 0 ? [{ slug: CONSTANTS, title: 'Constants', description: 'The other constants, with their values.' }] : []),
    ...(reference.types.length > 0 ? [{ slug: TYPES, title: 'Types', description: 'The types that many functions use, and the ones that none uses.' }] : []),
    ...(reference.errors.length > 0 ? [{ slug: ERRORS, title: 'Errors', description: 'The errors that the package exports.' }] : []),
  ]
}

/** The lists of constants are of the main language: the surface of the others does not have them. */
const inEach = (slug: string) => slug === TYPES || slug === ERRORS

export function catalogueText(reference: Reference): string {
  const main = LANGUAGES[reference.clients[0]]
  return reference.clients.length > 1 ? `These are the names in ${main.label}.` : ''
}

export function listCards(reference: Reference, pathOf: Place, hrefOf: Place): Map<string, string> {
  const files = new Map<string, string>()
  const { release, sentence, clients, catalogue } = reference
  const several = clients.length > 1
  const lists = listsOf(reference)

  for (const { client, entry } of reference.errors) files.set(pathOf(ERRORS, client), card(entry, LANGUAGES[client], { title: 'Errors', release, imports: [] }))
  // All the types together are too long to read for one of them: each one has its card.
  for (const { client } of reference.types) {
    const items = (reference.typeCards.get(client) ?? []).map(({ name, slug, description }) => `- [${name}](${hrefOf(slug, client)})${description ? `: ${description}` : ''}`)
    files.set(pathOf(TYPES, client), [`# Types (${release}, ${LANGUAGES[client].label})`, sentence, items.join('\n')].join('\n\n').concat('\n'))
  }
  const note = catalogueText(reference)
  const names = (title: string, body: string) => [`# ${title} (${release})`, sentence, ...(note ? [note] : []), body].join('\n\n').concat('\n')
  if (catalogue.groups.length > 0) files.set(MODELS, names('Models', catalogue.groups.map(({ name, names: own }) => `## ${name}\n\n${own.join('\n')}`).join('\n\n')))
  if (catalogue.constants.length > 0) {
    files.set(CONSTANTS, names('Constants', catalogue.constants.map(({ name, value, description }) => `- \`${name}\` = \`${value}\`${description ? `: ${description.replace(/\s*\n\s*/g, ' ')}` : ''}`).join('\n')))
  }

  for (const client of clients) {
    const language = LANGUAGES[client]
    const rows = reference.index.filter(({ names: own }) => own[client])
    const own = lists.filter(({ slug }) => !inEach(slug) || files.has(pathOf(slug, client)))
    const list = (title: string, kind: 'function' | 'object') => {
      const items = rows.filter((row) => row.kind === kind)
      return items.length > 0 ? [`## ${title}`, items.map((row) => `- [${row.names[client].join(', ')}](${hrefOf(row.slug, client)})${row.deprecated !== undefined ? ' (deprecated)' : ''}${row.description ? `: ${row.description}` : ''}`).join('\n')] : []
    }
    files.set(
      // With one language, it is the file of the index.
      pathOf('', client) || 'index',
      [
        `# ${release}: API${several ? ` in ${language.label}` : ''}`,
        sentence,
        ...list('Functions', 'function'),
        ...list('Objects', 'object'),
        ...(own.length > 0 ? ['## Lists', own.map(({ slug, title, description }) => `- [${title}](${inEach(slug) ? hrefOf(slug, client) : `${reference.base}/${slug}.md`}): ${description}`).join('\n')] : []),
      ].join('\n\n').concat('\n'),
    )
  }

  if (several) {
    const choose = (title: string, slug: string, own: readonly string[]) =>
      [`# ${title} (${release})`, sentence, 'Open the one of your language:', own.map((client) => `- [${LANGUAGES[client].label}](${hrefOf(slug, client)})`).join('\n')].join('\n\n').concat('\n')
    for (const page of reference.pages) files.set(page.slug, choose(page.title, page.slug, page.entries.map(({ client }) => client)))
    for (const [slug, title, all] of [[TYPES, 'Types', reference.types], [ERRORS, 'Errors', reference.errors]] as const) {
      if (all.length > 0) files.set(slug, choose(title, slug, all.map(({ client }) => client)))
    }
    files.set('index', choose('API', '', clients))
  }
  return files
}
