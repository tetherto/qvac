/**
 * The pieces of a generated reference. They receive texts, and know nothing of
 * what the reference is of: an API, a command or a file of configuration.
 */
import { ServerCodeBlock } from 'fumadocs-ui/components/codeblock.rsc';
import { Heading } from 'fumadocs-ui/components/heading';
import Link from 'next/link';
import Markdown from 'react-markdown';
import { Fragment, type ReactNode } from 'react';
import { formsOf, groupsOf, idIn } from '@/lib/reference-toc';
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

const LEVELS = ['h2', 'h3', 'h4', 'h5'] as const;

/** A section of the page. `depth` is 2 for the ones of the page itself. */
export function Section({ id, depth, children }: { id?: string; depth: number; children: ReactNode }) {
  return (
    <Heading as={LEVELS[Math.min(depth, 5) - 2]} id={id}>
      {children}
    </Heading>
  );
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

/** `base` starts the ids of its sections, and `depth` is the one of its title, or of its sections when it has none. */
export function Callable({ item, lang, names, base = '', depth }: { item: ViewCallable; lang: string; names: Record<string, string>; base?: string; depth: number }) {
  const own = item.id ?? base;
  const inside = item.id ? depth + 1 : depth;
  const forms = formsOf(item, own);
  return (
    <section>
      {item.id ? (
        <Section id={item.id} depth={depth}>
          <code>{item.name}</code>
        </Section>
      ) : null}
      <Deprecated>{item.deprecated}</Deprecated>
      <Text>{item.description}</Text>
      {item.signatures.map((signature, at) => (
        <div key={at}>
          {forms[at].title ? (
            <Section id={forms[at].base} depth={inside}>
              {forms[at].title}
            </Section>
          ) : null}
          <Deprecated>{signature.deprecated}</Deprecated>
          <Text>{signature.description}</Text>
          <Code lang={lang} code={signature.code} />
          {signature.params.length > 0 ? (
            <>
              <Section id={idIn(forms[at].base, 'Parameters')} depth={forms[at].title ? inside + 1 : inside}>
                Parameters
              </Section>
              <Fields fields={signature.params} names={names} />
            </>
          ) : null}
          <Section id={idIn(forms[at].base, 'Returns')} depth={forms[at].title ? inside + 1 : inside}>
            Returns
          </Section>
          <TypeText text={signature.returns.type} names={names} />
          <Text>{signature.returns.description}</Text>
        </div>
      ))}
      {item.notes.map((note) => (
        <Text key={note}>{note}</Text>
      ))}
      {item.throws?.length ? (
        <>
          <Section id={idIn(own, 'Errors')} depth={inside}>
            Errors
          </Section>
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
  return (
    <section>
      {item.id ? (
        <Section id={item.id} depth={2}>
          <code>{item.name}</code>
        </Section>
      ) : null}
      <Deprecated>{item.deprecated}</Deprecated>
      <Text>{item.description}</Text>
      {item.defaultOf ? (
        <p>
          It also runs when you write only <code>{item.defaultOf}</code>.
        </p>
      ) : null}
      <Code lang="bash" code={item.usage.join('\n')} />
      {groupsOf(item).map(({ title, fields }) => (
        <div key={title}>
          <Section id={idIn(item.id, title)} depth={item.id ? 3 : 2}>
            {title}
          </Section>
          <Fields fields={fields} names={{}} />
        </div>
      ))}
    </section>
  );
}

export function TypeBlock({ type, lang, names, depth }: { type: ViewType; lang: string; names: Record<string, string>; depth?: number }) {
  return (
    <section id={depth ? undefined : type.id} className="scroll-mt-28">
      {depth ? (
        <Section id={type.id} depth={depth}>
          <code>{type.name}</code>
        </Section>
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
        <Callable key={`${method.name}-${at}`} item={method} lang={lang} names={names} depth={depth ? depth + 1 : 2} />
      ))}
    </section>
  );
}
