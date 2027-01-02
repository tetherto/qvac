/**
 * The pieces of a generated reference. They receive texts, and know nothing of
 * what the reference is of: an API, a command or a file of configuration.
 */
import { ServerCodeBlock } from 'fumadocs-ui/components/codeblock.rsc';
import Link from 'next/link';
import Markdown from 'react-markdown';
import { Fragment, type ReactNode } from 'react';
import type { ViewCallable, ViewCommand, ViewField, ViewType } from '@/lib/reference-view';

/** A text of the source code, which is Markdown. */
export function Text({ children }: { children?: string }) {
  return children ? <Markdown>{children}</Markdown> : null;
}

export function Code({ lang, code }: { lang: string; code: string }) {
  return (
    <div className="fd-code-wrap">
      <ServerCodeBlock lang={lang} code={code} />
    </div>
  );
}

export function Heading({ children }: { children: ReactNode }) {
  return <p className="mb-2 mt-8 text-lg font-semibold">{children}</p>;
}

/** A type in one line, where each name that is described leads to its description. */
export function TypeText({ text, names }: { text: string; names: Record<string, string> }) {
  const parts = text.split(/([A-Za-z_$][\w$]*)/);
  return (
    <code className="ref-type">
      {parts.map((part, at) =>
        at % 2 === 1 && Object.hasOwn(names, part) ? (
          <Link key={at} href={names[part]}>
            {part}
          </Link>
        ) : (
          <Fragment key={at}>{part}</Fragment>
        ),
      )}
    </code>
  );
}

export function Deprecated({ children }: { children?: string }) {
  return children === undefined ? null : (
    <div className="my-2 border-l-2 border-orange-500 pl-3">
      <strong>Deprecated.</strong> <Text>{children}</Text>
    </div>
  );
}

export function Fields({ fields, names }: { fields: ViewField[]; names: Record<string, string> }) {
  return (
    <div className="ref-fields">
      {fields.map((field) => (
        <div key={field.name}>
          <div className="ref-field">
            <b>{field.name}</b>
            {field.type ? <TypeText text={field.type} names={names} /> : null}
            {field.optional ? null : <i>required</i>}
            {field.repeatable ? <i>repeatable</i> : null}
            {field.default === undefined ? null : (
              <i>
                default: <code>{field.default}</code>
              </i>
            )}
          </div>
          <Deprecated>{field.deprecated}</Deprecated>
          <Text>{field.description}</Text>
          {field.conflict ? <p className="text-sm text-fd-muted-foreground">The code is right: {field.conflict}.</p> : null}
        </div>
      ))}
    </div>
  );
}

export function Callable({ item, lang, names, titled }: { item: ViewCallable; lang: string; names: Record<string, string>; titled: boolean }) {
  return (
    <section id={item.id} className="scroll-mt-28">
      {titled ? (
        <Heading>
          <code>{item.name}</code>
        </Heading>
      ) : null}
      <Deprecated>{item.deprecated}</Deprecated>
      <Text>{item.description}</Text>
      {item.signatures.map((signature, at) => (
        <div key={at}>
          <Deprecated>{signature.deprecated}</Deprecated>
          <Text>{signature.description}</Text>
          <Code lang={lang} code={signature.code} />
          {signature.params.length > 0 ? (
            <>
              <p className="font-medium">Parameters</p>
              <Fields fields={signature.params} names={names} />
            </>
          ) : null}
          <div className="[&>p]:my-1">
            <span className="font-medium">Returns</span> <TypeText text={signature.returns.type} names={names} />
            <Text>{signature.returns.description}</Text>
          </div>
        </div>
      ))}
      {item.notes.map((note) => (
        <Text key={note}>{note}</Text>
      ))}
      {item.throws?.length ? (
        <>
          <p className="font-medium">Errors</p>
          <ul>
            {item.throws.map((error, at) => (
              <li key={at}>
                {error.type ? <code>{error.type}</code> : null}
                <Text>{error.description}</Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export function Command({ item }: { item: ViewCommand }) {
  const groups = [
    { title: 'Arguments', fields: item.arguments },
    { title: 'Options', fields: item.options },
  ].filter(({ fields }) => fields.length > 0);
  return (
    <section id={item.id || undefined} className="scroll-mt-28">
      {item.id ? (
        <Heading>
          <code>{item.name}</code>
        </Heading>
      ) : null}
      <Deprecated>{item.deprecated}</Deprecated>
      <Text>{item.description}</Text>
      {item.defaultOf ? (
        <p>
          It also runs when you write only <code>{item.defaultOf}</code>.
        </p>
      ) : null}
      <Code lang="bash" code={item.usage.join('\n')} />
      {groups.map(({ title, fields }) => (
        <div key={title}>
          <p className="font-medium">{title}</p>
          <Fields fields={fields} names={{}} />
        </div>
      ))}
    </section>
  );
}

export function TypeBlock({ type, lang, names, titled = true }: { type: ViewType; lang: string; names: Record<string, string>; titled?: boolean }) {
  return (
    <section id={type.id} className="scroll-mt-28">
      {titled ? (
        <p className="mb-1 mt-6 font-medium">
          <code>{type.name}</code>
        </p>
      ) : null}
      <Deprecated>{type.deprecated}</Deprecated>
      <Text>{type.description}</Text>
      {type.code ? <Code lang={lang} code={type.code} /> : null}
      {type.fields.length > 0 ? <Fields fields={type.fields} names={names} /> : null}
      {type.notes.map((note) => (
        <Text key={note}>{note}</Text>
      ))}
      {type.constructors.map((code) => (
        <Code key={code} lang={lang} code={code} />
      ))}
      {type.links.length > 0 ? (
        <ul>
          {type.links.map(({ name, href }) => (
            <li key={href}>
              <Link href={href}>
                <code>{name}</code>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {type.methods.map((method, at) => (
        <Callable key={`${method.name}-${at}`} item={method} lang={lang} names={names} titled />
      ))}
    </section>
  );
}
