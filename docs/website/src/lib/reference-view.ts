/**
 * What a page of a generated reference shows. The generator writes it
 * (`scripts/reference/view.ts`), and the components read it. Every type and
 * signature is a text in the syntax of its language, so that a component knows
 * nothing of a language, nor of what the reference is of.
 */

export interface ViewLink {
  name: string;
  href: string;
  description?: string;
}

/** A value: a parameter, a field, an option or a flag. */
export interface ViewField {
  name: string;
  type: string;
  optional: boolean;
  /** A person can write it more than once. */
  repeatable?: boolean;
  default?: string;
  description?: string;
  deprecated?: string;
  /** What its text says and the code does not. */
  conflict?: string;
}

export interface ViewSignature {
  code: string;
  description?: string;
  deprecated?: string;
  params: ViewField[];
  returns: { type: string; description?: string };
}

export interface ViewCallable {
  /** The anchor of the function, when it is one of several in a page. */
  id?: string;
  name: string;
  description?: string;
  deprecated?: string;
  signatures: ViewSignature[];
  notes: string[];
  /** `null`: the code declares none. */
  throws: { type?: string; description?: string }[] | null;
}

export interface ViewType {
  id: string;
  name: string;
  description?: string;
  deprecated?: string;
  /** The declaration, for a type that is not a list of fields. */
  code?: string;
  fields: ViewField[];
  /** What it is too, and what it is the same as. */
  notes: string[];
  constructors: string[];
  methods: ViewCallable[];
  /** The methods with a page of their own. */
  links: ViewLink[];
}

/** What a reader chooses from, each choice in its own page. */
export interface ViewChoice {
  name: string;
  by?: string;
  links: (ViewLink & { values: string[] })[];
  other?: string;
}

/** A page in one language. */
export interface ViewEntry {
  /** The name of the language in an address. */
  slug: string;
  label: string;
  /** The name of the language in a block of code. */
  fence: string;
  imports: string[];
  callables: ViewCallable[];
  object?: ViewType;
  value?: { name: string; by: string; values: string[]; type: string };
  types: ViewType[];
  choices: ViewChoice[];
  shared: ViewLink[];
  notes: string[];
  /** Where each name of a type is described. */
  names: Record<string, string>;
}

/** A command, or a subcommand of it. */
export interface ViewCommand {
  /** The anchor, for a subcommand. */
  id: string;
  name: string;
  /** Each way to write it, the main one first. */
  usage: string[];
  description?: string;
  deprecated?: string;
  /** The command that runs it when a person writes nothing else. */
  defaultOf?: string;
  arguments: ViewField[];
  options: ViewField[];
}

export type ReferenceView =
  | {
      kind: 'command';
      sentence: string;
      notes: string[];
      commands: ViewCommand[];
    }
  | {
      kind: 'symbol';
      sentence: string;
      entries: ViewEntry[];
      /** The languages that do not have it. */
      missing: string[];
      from?: ViewLink;
    }
  | {
      kind: 'index';
      sentence: string;
      lists: ViewLink[];
      groups: { title: string; rows: (ViewLink & { id: string; languages: string[]; deprecated?: string })[] }[];
      /** One link for each language, to what an agent reads. */
      cards: ViewLink[];
    }
  | {
      kind: 'names';
      sentence: string;
      text: string;
      groups: { name: string; names: string[] }[];
    }
  | {
      kind: 'values';
      sentence: string;
      text: string;
      rows: { name: string; value: string; description?: string }[];
    };
