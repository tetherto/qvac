import type { ReferenceView, ViewCallable, ViewCommand, ViewEntry, ViewField, ViewType } from './reference-view';

/**
 * The sections of a generated page. Its text is not in its MDX file, so the
 * website cannot find them there. The components take the ids from here too:
 * an item always leads to a heading.
 */
export interface Section {
  title: string;
  url: string;
  depth: number;
}

/** The id of a section, inside the function, the form of call or the language that it is of. */
export const idIn = (base: string, name: string): string => {
  const own = name.toLowerCase().replaceAll(' ', '-');
  return base ? `${base}-${own}` : own;
};

/** With several forms of call, each one is a section with its own parameters. */
export const formsOf = ({ signatures }: ViewCallable, base: string): { title?: string; base: string }[] =>
  signatures.map((_, at) => (signatures.length > 1 ? { title: `Overload ${at + 1}`, base: idIn(base, `Overload ${at + 1}`) } : { base }));

const section = (title: string, id: string, depth: number): Section => ({ title, url: `#${id}`, depth });

function ofCallable(item: ViewCallable, base: string, depth: number): Section[] {
  return [
    ...formsOf(item, base).flatMap((form, at) => {
      const inside = form.title ? depth + 1 : depth;
      return [
        ...(form.title ? [section(form.title, form.base, depth)] : []),
        ...(item.signatures[at].params.length > 0 ? [section('Parameters', idIn(form.base, 'Parameters'), inside)] : []),
        section('Returns', idIn(form.base, 'Returns'), inside),
      ];
    }),
    ...(item.throws?.length ? [section('Errors', idIn(base, 'Errors'), depth)] : []),
  ];
}

/** An object can have many methods: the name of each one is enough. */
const methodsOf = (type: ViewType): Section[] => type.methods.flatMap(({ id, name }) => (id ? [section(name, id, 2)] : []));

/** Whether the types of a page explain something else, or are what it is about. */
export const explains = ({ callables, object, value }: ViewEntry): boolean => callables.length > 0 || object !== undefined || value !== undefined;

function ofEntry(entry: ViewEntry, base: string): Section[] {
  const inside = explains(entry);
  return [
    ...entry.callables.flatMap((item) => (item.id ? [section(item.name, item.id, 2), ...ofCallable(item, item.id, 3)] : ofCallable(item, base, 2))),
    ...(entry.object ? methodsOf(entry.object) : []),
    ...entry.choices.map(({ name }) => section(name, idIn(base, `choice ${name}`), 2)),
    ...(inside && entry.types.length > 0 ? [section('Types', idIn(base, 'Types'), 2)] : []),
    ...entry.types.map(({ id, name }) => section(name, id, inside ? 3 : 2)),
  ];
}

/** What a command receives: each part that it has is a section. */
export const groupsOf = (item: ViewCommand): { title: string; fields: ViewField[] }[] =>
  [
    { title: 'Arguments', fields: item.arguments },
    { title: 'Options', fields: item.options },
  ].filter(({ fields }) => fields.length > 0);

const ofCommand = (item: ViewCommand): Section[] => [
  ...(item.id ? [section(item.name, item.id, 2)] : []),
  ...groupsOf(item).map(({ title }) => section(title, idIn(item.id, title), item.id ? 3 : 2)),
];

/** What the ids of an entry start with: nothing, when the page has no selector. */
export const baseOf = (view: Extract<ReferenceView, { kind: 'symbol' }>, entry: ViewEntry): string =>
  view.entries.length > 1 || view.missing.length > 0 ? entry.slug : '';

/** The sections of a page, by language. The key is empty when they are of no language. */
export function sectionsOf(view: ReferenceView): Record<string, Section[]> {
  switch (view.kind) {
    case 'symbol':
      return Object.fromEntries(view.entries.map((entry) => [entry.slug, ofEntry(entry, baseOf(view, entry))]));
    case 'command':
      return { '': view.commands.flatMap(ofCommand) };
    case 'index':
      return { '': view.groups.map(({ title }) => section(title, idIn('', title), 2)) };
    case 'names':
      return { '': view.groups.map(({ name }) => section(name, name, 2)) };
    case 'values':
      return { '': [] };
  }
}
