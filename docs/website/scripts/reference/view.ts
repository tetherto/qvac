/** From what the reference says to what its pages show. */
import type { ReferenceView, ViewCallable, ViewEntry, ViewField, ViewLink, ViewType } from '../../src/lib/reference-view'
import type { Reference } from './build'
import type { CallableDoc, EntryDoc, FieldDoc, Link, PageDoc, TypeDoc } from './doc'
import type { Language } from './language'
import { LANGUAGES } from './languages'
import { ERRORS, TYPES } from './places'

export type Links = (link: Link) => ViewLink

const fieldOf = (field: FieldDoc, language: Language): ViewField => ({
  name: field.name,
  type: language.type(field.type),
  optional: field.optional,
  ...(field.default !== undefined && { default: field.default }),
  ...(field.description && { description: field.description }),
  ...(field.deprecated && { deprecated: field.deprecated.message }),
  ...(field.conflict && { conflict: field.conflict }),
})

const callableOf = (item: CallableDoc, language: Language, id?: string): ViewCallable => ({
  ...(id && { id }),
  name: item.call,
  ...(item.description && { description: item.description }),
  ...(item.deprecated && { deprecated: item.deprecated.message }),
  signatures: item.signatures.map((signature) => ({
    code: language.signature(item, signature),
    ...(signature.description && { description: signature.description }),
    ...(signature.deprecated && { deprecated: signature.deprecated.message }),
    params: signature.params.map((param) => fieldOf(param, language)),
    returns: { type: language.type(signature.returns), ...(signature.returnsDescription && { description: signature.returnsDescription }) },
  })),
  notes: item.generated.map((name) => `Also takes \`${name}\`, the generated type of the contract with the same options.`),
  throws: item.throws,
})

/** In an anchor: the same name can be in several languages of a page. */
const anchorOf = (name: string, prefix: string) => (prefix ? `${prefix}-${name}` : name)

function typeOf(item: TypeDoc, language: Language, prefix: string, links: Links): ViewType {
  const code = item.like || item.fields ? undefined : language.declaration(item, () => []).join('\n')
  return {
    id: anchorOf(item.name, prefix),
    name: item.name,
    ...(item.description && { description: item.description }),
    ...(item.deprecated && { deprecated: item.deprecated.message }),
    ...(code && { code }),
    fields: (item.fields ?? []).map((field) => fieldOf(field, language)),
    notes: [
      ...(item.like ? [`The same as \`${item.like}\`${item.mirrors ? ', and the types inside it are named after it' : ''}.`] : []),
      ...(item.fields && item.also?.length ? [`It also has what \`${item.also.map((type) => language.type(type)).join('`, `')}\` has.`] : []),
      ...(item.fields?.length === 0 && !item.also && !item.like && !item.links && !item.methods && !item.constructors ? ['It has no fields.'] : []),
    ],
    links: (item.links ?? []).map(links),
    constructors: (item.constructors ?? []).map((signature) => language.signature({ call: item.name }, signature)),
    methods: (item.methods ?? []).map((method) => callableOf(method, language, anchorOf(method.call, prefix))),
  }
}

function entryOf(entry: EntryDoc, imports: string[], prefix: string, links: Links): ViewEntry {
  const language = LANGUAGES[entry.client]
  const types = entry.types.map((type) => typeOf(type, language, prefix, links))
  const object = entry.object && typeOf(entry.object, language, prefix, links)
  const called = [...entry.callables, ...(entry.object?.methods ?? [])]
  return {
    slug: language.slug,
    label: language.label,
    fence: language.fence,
    imports,
    callables: entry.callables.map((item) => callableOf(item, language, entry.callables.length > 1 ? anchorOf(item.call, prefix) : undefined)),
    ...(object && { object }),
    ...(entry.value && { value: { name: entry.value.name, by: entry.value.by, values: entry.value.values.map((value) => JSON.stringify(value)), type: language.type(entry.value.type) } }),
    types,
    choices: entry.parts.map((part) => ({
      name: part.name,
      ...(part.by && { by: part.by }),
      links: part.links.map((link) => ({ ...links(link), values: link.values.map((value) => JSON.stringify(value)) })),
      ...(part.other && { other: language.type(part.other) }),
    })),
    shared: entry.shared.map(links),
    notes: called.length > 0 && called.every(({ throws }) => throws === null) ? ['The code declares no error. It can still fail with one.'] : [],
    names: Object.fromEntries([...entry.shared.map((link) => [link.name, links(link).href]), ...types.map(({ name, id }) => [name, `#${id}`])]),
  }
}

export function viewOf(page: PageDoc, reference: Reference, links: Links): ReferenceView {
  const several = reference.clients.length > 1
  return {
    kind: 'symbol',
    sentence: reference.sentence,
    entries: page.entries.map((entry) => entryOf(entry, entry.imports ?? [], several ? LANGUAGES[entry.client].slug : '', links)),
    missing: reference.clients.filter((client) => !page.entries.some((entry) => entry.client === client)).map((client) => LANGUAGES[client].label),
    ...(page.from && { from: { name: page.from.name, href: `${reference.base}/${page.from.href}` } }),
  }
}

/** The page of the types, or of the errors: each one described once. */
export function listView(reference: Reference, list: typeof TYPES | typeof ERRORS, links: Links): ReferenceView {
  const lists = list === TYPES ? reference.types : reference.errors
  const several = reference.clients.length > 1
  return {
    kind: 'symbol',
    sentence: reference.sentence,
    entries: lists.map(({ client, entry }) => entryOf(entry, [], several ? LANGUAGES[client].slug : '', links)).map((entry) => ({ ...entry, notes: [] })),
    missing: reference.clients.filter((client) => !lists.some((item) => item.client === client)).map((client) => LANGUAGES[client].label),
  }
}
