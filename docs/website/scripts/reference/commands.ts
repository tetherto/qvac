/**
 * The model of a command line: what each command says, as a page and as a
 * card. Both are written from `CommandDoc`, so they cannot disagree. It names
 * no program: the words of a command come from its surface, and the ones of a
 * package that forwards to it come from the values of the collections.
 */
import type { ViewCommand, ViewField } from '../../src/lib/reference-view'
import type { Param, Surface, SurfaceSymbol, TypeNode } from '../surface/ir'
import type { ReferenceFiles } from './files'
import { kebab } from './names'
import { conflictOf, firstSentence, textOf } from './text'

/** A package whose program runs the commands of this one, after some words. */
export interface Forward {
  package: string
  command: string
}

export interface CommandsInput {
  package: string
  version: string
  base: string
  surfaces: Surface[]
  forwards: readonly Forward[]
}

interface ValueDoc {
  /** As a person writes it: `-p, --port <number>`, `<model>`. */
  name: string
  in: 'argument' | 'option'
  required: boolean
  repeatable: boolean
  /** What it accepts, when it accepts only some values. */
  values: string[]
  default?: string
  description?: string
  conflict?: string
}

interface CommandDoc {
  /** The name, with the one of its parent: `store remove`. */
  name: string
  /** Each way to write it, the main one first: `tool store remove <kind> [options]`. */
  usage: string[]
  description?: string
  deprecated?: string
  /** The command that runs it when a person writes nothing else. */
  defaultOf?: string
  arguments: ValueDoc[]
  options: ValueDoc[]
}

const EXIT_CODES = 'Exit codes are not part of this reference.'

export const sentenceOf = (release: string): string =>
  `Complete list of public commands of ${release}, generated from its source code. Every argument, option, accepted value and default is here, so you do not need to read the source code of the package. ${EXIT_CODES}`

const literals = (type: TypeNode): string[] => (type.kind === 'literal' ? [String(type.value)] : type.kind === 'union' && type.of.every(({ kind }) => kind === 'literal') ? type.of.flatMap(literals) : type.kind === 'array' ? literals(type.items) : [])

/** An argument as the help of a command writes it. */
const argument = ({ name, optional, type }: Param): string => {
  const own = `${name}${type.kind === 'array' ? '...' : ''}`
  return optional ? `[${own}]` : `<${own}>`
}

/** The label already says it. */
const withoutMark = (text: string) => text.replace(/^deprecated[.:]?\s*/i, '').replace(/^./, (letter) => letter.toUpperCase())

const code = (text: string) => `\`${text}\``

export function commandFiles(input: CommandsInput): ReferenceFiles {
  const release = `${input.package} ${input.version}`
  const sentence = sentenceOf(release)
  const symbols = input.surfaces.flatMap((surface) => surface.symbols).filter(({ kind, exported }) => kind === 'command' && exported)
  const byId = new Map(symbols.map((symbol) => [symbol.id, symbol]))
  const children = new Set(symbols.flatMap(({ members }) => members ?? []))
  const roots = symbols.filter(({ id }) => !children.has(id)).sort((a, b) => (a.name < b.name ? -1 : 1))

  /** The word that starts the program of the package: `tool` of `tool store`. */
  const programOf = ({ call, name }: SurfaceSymbol) => (call ?? name).slice(0, -name.length).trim()
  const starts = (symbol: SurfaceSymbol) => [...input.forwards.map(({ command }) => command), programOf(symbol)].filter(Boolean)
  const main = (symbol: SurfaceSymbol) => [starts(symbol)[0], symbol.name].filter(Boolean).join(' ')
  const programs = new Set(symbols.map(programOf).filter(Boolean))
  /** A text of the code names a command with its own program. The reader sees the main form. */
  const text = (value: string | undefined): string | undefined => {
    const own = textOf(value)
    const [forward] = input.forwards
    if (!own || !forward) return own
    return [...programs].reduce((result, program) => roots.reduce((all, root) => all.replaceAll(`${program} ${root.name}`, `${forward.command} ${root.name}`), result), own)
  }

  const conflicts: string[] = []
  const undescribed: string[] = []
  const value = (symbol: SurfaceSymbol, param: Param): ValueDoc => {
    const conflict = conflictOf(param)
    const description = text(param.description)
    const name = param.in === 'argument' ? argument(param) : (param.flags ?? param.name)
    if (conflict) conflicts.push(`${symbol.name} ${name}: ${conflict}`)
    if (!description) undescribed.push(`${symbol.name} ${name}`)
    return {
      name,
      in: param.in === 'argument' ? 'argument' : 'option',
      required: !param.optional,
      repeatable: param.type.kind === 'array',
      values: literals(param.type),
      ...(param.default !== undefined && { default: param.default }),
      ...(description && { description }),
      ...(conflict && { conflict }),
    }
  }
  const command = (symbol: SurfaceSymbol, parent?: SurfaceSymbol): CommandDoc => {
    const params = symbol.signatures?.[0]?.params ?? []
    const own = params.map((param) => value(symbol, param))
    const required = params.filter(({ in: place, optional }) => place === 'option' && !optional).map(({ flags, name }) => (flags ?? name).split(', ').at(-1))
    const rest = [
      ...params.filter((param) => param.in === 'argument').map(argument),
      ...required,
      ...(own.some((item) => item.in === 'option' && !item.required) ? ['[options]'] : []),
      ...(symbol.members?.length ? ['[command]'] : []),
    ]
    const description = text(symbol.description)
    const deprecated = symbol.deprecated && (text(symbol.deprecated.message) ?? '')
    if (!description) undescribed.push(symbol.name)
    return {
      name: symbol.name,
      usage: starts(symbol).map((start) => [start, symbol.name, ...rest].join(' ')),
      // Commander has no field for it, so the text of a deprecated command is the same one.
      ...(description && description !== deprecated && { description }),
      ...(deprecated !== undefined && { deprecated: withoutMark(deprecated) }),
      ...(symbol.isDefault && parent && { defaultOf: main(parent) }),
      arguments: own.filter((item) => item.in === 'argument'),
      options: own.filter((item) => item.in === 'option'),
    }
  }

  const pages = roots.map((root) => {
    const members = (root.members ?? []).flatMap((id) => byId.get(id) ?? [])
    const nested = (symbol: SurfaceSymbol): SurfaceSymbol[] => (symbol.members ?? []).flatMap((id) => byId.get(id) ?? []).flatMap((child) => [child, ...nested(child)])
    const all = [root, ...members.flatMap((member) => [member, ...nested(member)])]
    const parentOf = (symbol: SurfaceSymbol) => all.find(({ members: own }) => own?.includes(symbol.id))
    return { root, slug: root.name === 'index' ? 'index-command' : kebab(root.name), commands: all.map((symbol) => ({ symbol, doc: command(symbol, parentOf(symbol)) })) }
  })

  // What each form needs, said once in each page: one package gives each program.
  const own = [...programs].map(code).join(', ')
  const forms = input.forwards.length > 0 && own ? `${input.forwards.map((forward) => `${code(forward.command)} needs the package ${code(forward.package)}`).join('. ')}. ${own} comes with ${code(input.package)}. Both run the same command.` : undefined

  const anchor = (root: SurfaceSymbol, symbol: SurfaceSymbol) => (symbol === root ? '' : kebab(symbol.name.slice(root.name.length + 1)))
  const about = (doc: CommandDoc) => firstSentence(doc.description ?? doc.deprecated)

  const facts = (item: ValueDoc): string[] => [
    ...(item.required ? ['Required.'] : []),
    ...(item.repeatable && !/repeatable/i.test(item.description ?? '') ? ['Repeatable.'] : []),
    ...(item.values.length > 0 ? [`One of: ${item.values.map(code).join(', ')}.`] : []),
    ...(item.default !== undefined ? [`Default: ${code(item.default)}.`] : []),
    ...(item.conflict ? [`(${item.conflict[0].toUpperCase()}${item.conflict.slice(1)}. The code is right.)`] : []),
  ]
  const line = (item: ValueDoc) => {
    const said = item.description?.replace(/\s*\n\s*/g, ' ')
    return `- ${code(item.name)}: ${[...(said ? [/[.!?)]$/.test(said) ? said : `${said}.`] : []), ...facts(item)].join(' ')}`
  }
  const section = (doc: CommandDoc): string[] => [
    ...(doc.deprecated !== undefined ? [`Deprecated. ${doc.deprecated}`.trim()] : []),
    ...(doc.description ? [doc.description] : []),
    ...(doc.defaultOf ? [`It also runs when you write only ${code(doc.defaultOf)}.`] : []),
    `\`\`\`bash\n${doc.usage.join('\n')}\n\`\`\``,
    ...(doc.arguments.length > 0 ? [`Arguments:\n\n${doc.arguments.map(line).join('\n')}`] : []),
    ...(doc.options.length > 0 ? [`Options:\n\n${doc.options.map(line).join('\n')}`] : []),
  ]

  const field = (item: ValueDoc): ViewField => ({
    name: item.name,
    type: item.values.join(' | '),
    optional: !item.required,
    ...(item.repeatable && { repeatable: true }),
    ...(item.default !== undefined && { default: item.default }),
    ...(item.description && { description: item.description }),
    ...(item.conflict && { conflict: item.conflict }),
  })
  const view = (root: SurfaceSymbol, symbol: SurfaceSymbol, doc: CommandDoc): ViewCommand => ({
    id: anchor(root, symbol),
    name: main(symbol),
    usage: doc.usage,
    // The top of the page already has the text of its command, when it is one sentence.
    ...(doc.description && !(symbol === root && doc.description === about(doc)) && { description: doc.description }),
    ...(doc.deprecated !== undefined && { deprecated: doc.deprecated }),
    ...(doc.defaultOf && { defaultOf: doc.defaultOf }),
    arguments: doc.arguments.map(field),
    options: doc.options.map(field),
  })

  const cards = new Map<string, string>()
  const href = (slug: string) => `${input.base}/${slug}`
  for (const { root, slug, commands } of pages) {
    const [first, ...rest] = commands
    cards.set(
      slug,
      [
        `# ${main(root)} (${release})`,
        sentence,
        ...(forms ? [forms] : []),
        ...section(first.doc),
        ...rest.flatMap(({ symbol, doc }) => [`## ${main(symbol)}`, ...section(doc)]),
      ].join('\n\n').concat('\n'),
    )
  }
  const rows = pages.flatMap(({ root, slug, commands }) =>
    commands.map(({ symbol, doc }) => ({ symbol, slug, anchor: anchor(root, symbol), name: main(symbol), description: about(doc), deprecated: doc.deprecated })),
  )
  cards.set(
    'index',
    [
      `# ${release}: commands`,
      sentence,
      ...(forms ? [forms] : []),
      rows.map((row) => `- [${row.name}](${href(row.slug)}.md)${row.deprecated !== undefined ? ' (deprecated)' : ''}${row.description ? `: ${row.description}` : ''}`).join('\n'),
    ].join('\n\n').concat('\n'),
  )

  return {
    about: {
      base: input.base,
      title: 'CLI reference',
      sentence,
      each: 'command',
      cards: rows.filter(({ anchor: at }) => !at).map(({ name, slug, description }) => ({ name, href: `${href(slug)}.md`, ...(description && { description }) })),
    },
    pages: [
      ...pages.map(({ root, slug, commands }) => {
        const title = main(root)
        const names = commands.flatMap(({ symbol }) => starts(symbol).map((start) => `${start} ${symbol.name}`)).filter((name) => name !== title)
        return {
          slug,
          front: { title, titleStyle: 'code', sidebarTitle: root.name, description: about(commands[0].doc)?.replaceAll('`', ''), ...(names.length > 0 && { names }) },
          view: { kind: 'command' as const, sentence, notes: [...(forms ? [forms] : []), EXIT_CODES], commands: commands.map(({ symbol, doc }) => view(root, symbol, doc)) },
        }
      }),
      {
        slug: 'index',
        front: { title: 'CLI reference', sidebarTitle: 'CLI', icon: 'Terminal', description: `Every public command of ${input.package}, with its options.` },
        view: {
          kind: 'index' as const,
          sentence,
          lists: [],
          groups: [
            {
              title: 'Commands',
              rows: rows.map((row) => ({
                id: kebab(row.symbol.name),
                name: row.name,
                href: `${href(row.slug)}${row.anchor ? `#${row.anchor}` : ''}`,
                languages: [],
                ...(row.description && row.deprecated === undefined && { description: row.description }),
                ...(row.deprecated !== undefined && { deprecated: row.deprecated }),
              })),
            },
          ],
          cards: [{ name: 'CLI', href: `${input.base}.md` }],
        },
      },
    ],
    folders: new Map([['', { title: 'CLI', icon: 'Terminal', defaultOpen: false, pages: pages.map(({ slug }) => slug) }]]),
    cards,
    report: (limit = 10) => {
      const sections = [
        ['texts that the code does not agree with', conflicts],
        ['with no description', undescribed],
      ] as const
      return [
        `${release}: ${symbols.length} commands, ${cards.size} cards`,
        ...sections.flatMap(([title, items]) => (items.length === 0 ? [] : [`  ${items.length} ${title}`, ...items.slice(0, limit).map((item) => `    ${item}`), ...(items.length > limit ? [`    and ${items.length - limit} more`] : [])])),
      ].join('\n')
    },
  }
}
