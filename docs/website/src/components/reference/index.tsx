import Link from 'next/link';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { Fragment } from 'react';
import { baseOf, explains, idIn } from '@/lib/reference-toc';
import type { ReferenceView, ViewEntry } from '@/lib/reference-view';
import { LanguagePanels } from './language';
import { Callable, Code, Command, Deprecated, Fields, Section, Text, TypeBlock, TypeText } from './parts';

function Entry({ entry, base }: { entry: ViewEntry; base: string }) {
  const { fence, names } = entry;
  return (
    <>
      {entry.imports.length > 0 ? <Code lang={fence} code={entry.imports.join('\n')} /> : null}
      {entry.callables.map((item, at) => (
        <Callable key={`${item.name}-${at}`} item={item} lang={fence} names={names} base={base} depth={2} />
      ))}
      {entry.object ? <TypeBlock type={entry.object} lang={fence} names={names} /> : null}
      {entry.value ? (
        <p>
          The value of <code>{entry.value.name}</code> when <code>{entry.value.by}</code> is <code>{entry.value.values.join(' or ')}</code>:{' '}
          <TypeText text={entry.value.type} names={names} />
        </p>
      ) : null}
      {entry.notes.map((note) => (
        <p key={note} className="text-sm text-fd-muted-foreground">
          {note}
        </p>
      ))}
      {entry.choices.map((choice) => (
        <div key={choice.name}>
          <Section id={idIn(base, `choice ${choice.name}`)} depth={2}>
            <code>{choice.name}</code>
          </Section>
          {choice.by ? (
            <p>
              It depends on <code>{choice.by}</code>:
            </p>
          ) : null}
          <ul>
            {choice.links.map((link) => (
              <li key={link.href}>
                <Link href={link.href}>
                  <code>{link.values.join(' or ')}</code>
                </Link>
              </li>
            ))}
            {choice.other ? (
              <li>
                Any other value: <code>{choice.other}</code>
              </li>
            ) : null}
          </ul>
        </div>
      ))}
      {entry.types.length > 0 && explains(entry) ? (
        <Section id={idIn(base, 'Types')} depth={2}>
          Types
        </Section>
      ) : null}
      {entry.types.map((type) => (
        <TypeBlock key={type.id} type={type} lang={fence} names={names} depth={explains(entry) ? 3 : 2} />
      ))}
    </>
  );
}

function View({ view }: { view: ReferenceView }) {
  switch (view.kind) {
    case 'symbol':
      return (
        <>
          {view.entries.length === 1 && view.missing.length === 0 ? (
            <Entry entry={view.entries[0]} base={baseOf(view, view.entries[0])} />
          ) : (
            <LanguagePanels panels={view.entries.map((entry) => ({ slug: entry.slug, label: entry.label, content: <Entry entry={entry} base={baseOf(view, entry)} /> }))} />
          )}
          {view.missing.length > 0 ? <p className="text-sm text-fd-muted-foreground">Not available in {view.missing.join(', ')}.</p> : null}
          {view.from ? (
            <p>
              Part of <Link href={view.from.href}>{view.from.name}</Link>.
            </p>
          ) : null}
        </>
      );
    case 'command':
      return (
        <>
          {view.commands.map((item) => (
            <Command key={item.name} item={item} />
          ))}
          <div className="mt-8 text-sm text-fd-muted-foreground">
            {view.notes.map((note) => (
              <Text key={note}>{note}</Text>
            ))}
          </div>
        </>
      );
    case 'index':
      return (
        <>
          <p>{view.sentence}</p>
          {view.lists.length > 0 ? (
            <ul>
              {view.lists.map(({ name, href, description }) => (
                <li key={href}>
                  <Link href={href}>{name}</Link>: {description}
                </li>
              ))}
            </ul>
          ) : null}
          <p>
            For AI agents, the same reference in Markdown:{' '}
            {view.cards.map(({ href }, at) => (
              <Fragment key={href}>
                {at > 0 ? ', ' : ''}
                <code>{href}</code>
              </Fragment>
            ))}
            .
          </p>
          {view.groups.map(({ title, rows }) => (
            <div key={title}>
              <Section id={idIn('', title)} depth={2}>
                {title}
              </Section>
              <div className="divide-y divide-fd-border border-y border-fd-border">
                {rows.map((row) => (
                  <div key={row.href} id={row.id} className="scroll-mt-28 py-2 [&>p]:my-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                      <Link href={row.href}>
                        <code>{row.name}</code>
                      </Link>
                      {view.cards.length > 1 ? <span className="text-xs text-fd-muted-foreground">{row.languages.join(' · ')}</span> : null}
                    </div>
                    <Deprecated>{row.deprecated}</Deprecated>
                    <Text>{row.description}</Text>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      );
    case 'names':
      return (
        <>
          {view.text ? <p>{view.text}</p> : null}
          {view.groups.map(({ name, names }) => (
            <div key={name}>
              <Section id={name} depth={2}>
                {name}
              </Section>
              <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-fd-border p-4 text-xs">{names.join('\n')}</pre>
            </div>
          ))}
        </>
      );
    case 'values':
      return (
        <>
          {view.text ? <p>{view.text}</p> : null}
          <Fields fields={view.rows.map(({ name, value, description }) => ({ name, type: value, optional: true, ...(description && { description }) }))} names={{}} />
        </>
      );
  }
}

/**
 * A page of a generated reference. Its data is a file that the generator
 * writes, so the page is small to compile, and its text needs no escape.
 */
export async function Reference({ data }: { data: string }) {
  const view = JSON.parse(await readFile(path.join(process.cwd(), data), 'utf-8')) as ReferenceView;
  return <View view={view} />;
}
