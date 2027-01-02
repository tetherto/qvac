# docs-contract Specification

## Purpose
The docs contract: the entities of the documentation (collection, page, section), the fields and the rules of each one, and the check that compares the documentation of the packages with them. It covers which pages a collection has, which sections each type of page has and in which order, what a collection and a page declare about themselves, and how a problem is reported. It does not cover how the website publishes the pages.

## Requirements
### Requirement: Each entity is defined in one file

The contract SHALL live in `docs/website/contract/` as YAML files, together with the writing guidelines. Each entity MUST have one file, named in the singular: `collection.yaml`, `page.yaml`, `section.yaml`. A rule MUST be complete in the file of its entity: its description, its value when it has one, and its level. Everything about one page type MUST be in one file of `page-types/`, including when a collection needs it. No other file SHALL repeat a list of fields, of required pages, or of sections.

#### Scenario: A reader looks for what a collection can declare

- **WHEN** a person or an agent opens `contract/collection.yaml`
- **THEN** it lists every field, with its description, its accepted values, whether it is required, and when it applies
- **AND** it states where the values are

#### Scenario: A reader looks for the rules of a page type

- **WHEN** a person or an agent opens `contract/page-types/index.yaml`
- **THEN** it states the sections, their order, and when a collection needs the page
- **AND** no second file is needed to know them

#### Scenario: A rule changes

- **WHEN** the owner of the documentation changes the limit of words of a section, or the level of that rule
- **THEN** the only file that changes is `contract/section.yaml`

#### Scenario: The contract is malformed

- **WHEN** a contract file has an unknown key, a condition on a field that does not exist, or a duplicated section
- **THEN** the check stops with exit code `2`
- **AND** the message names the file and the key

### Requirement: Only fields of the contract exist

A collection and a page MUST NOT declare a field that the contract does not define. A field with a condition MUST NOT be declared when the condition does not hold. The fields of the contract and the ones that the website accepts MUST be the same.

#### Scenario: A collection declares an unknown field

- **WHEN** the values of a collection have a field that is not in `contract/collection.yaml`
- **THEN** the check stops with exit code `2` and names the file and the field

#### Scenario: A page declares an unknown field

- **WHEN** the frontmatter of a page has a field that is not in `contract/page.yaml`
- **THEN** the check reports it under the rule `page-fields`

#### Scenario: The website accepts a field that the contract does not define

- **WHEN** a field is added to the schema of the website and not to the contract
- **THEN** a test fails and names the field

### Requirement: Rules are extended without changing code

Adding a page type, a required section, a value of a field, or a condition SHALL need only a change of data. A script MUST NOT name a package, a page type, or a section.

#### Scenario: A page type is added

- **WHEN** a new file is added to `contract/page-types/` with a required section
- **AND** a page declares that type and lacks the section
- **THEN** the check reports the missing section, with no change to any script

#### Scenario: A collection of kind `platform` is checked

- **WHEN** the values of a collection declare the kind `platform`
- **THEN** its pages are checked by the same command and the same rules, with no change to any script

### Requirement: Only requirements the pages meet are active

A requirement that current pages do not meet, and that no planned work resolves, SHALL be written in the contract as a comment marked `later:`, next to the value it replaces. It MUST NOT produce a diagnostic.

#### Scenario: A requirement waits

- **WHEN** the contract states `required: false` with the comment `# later: required: true`
- **AND** a page does not have that section
- **THEN** the check reports nothing about it

#### Scenario: A requirement is activated

- **WHEN** the value is replaced by the one in its comment
- **THEN** the check reports every page that does not meet it, with no change to any script

### Requirement: A collection is a group of pages

A collection SHALL be a group of pages published together. It has pages, and it can have subcollections. A subcollection is a collection, with the same fields and rules, whose `path` is inside the `path` of another. A page SHALL belong to one collection, the innermost that holds it. A collection that documents a package SHALL declare `package`. The check SHALL cover the collections that document a package, and no other.

#### Scenario: A platform package is a subcollection

- **WHEN** a collection has the path `/ecosystem/packages/llm-llamacpp`
- **THEN** it is a subcollection of the one at `/ecosystem`
- **AND** its pages belong to it, and not to the outer one

#### Scenario: A collection documents no package

- **WHEN** a page belongs to `ecosystem` or `resources`
- **THEN** the check reports nothing about it

### Requirement: The collection of a package declares what the package is

The collection of a package SHALL declare `interfaces`, a list with one or more of `api`, `cli`, and `http-api`. When `interfaces` has `api`, it SHALL also declare `clients`, a list with one or more of the clients of the contract, even when there is only one. It MAY declare `inference`: whether the user chooses an AI model to run; without the field, the value is `false`. It MAY declare `forwards`, when the commands of the package only run the ones of another package: the name of that package, and the words that a person types before the command. It MAY declare `former`: an address that the collection had before, and the versions that it had there. A collection MUST NOT declare the consequences of these facts.

#### Scenario: A package has two interfaces

- **WHEN** a collection declares `interfaces` with `cli` and `http-api`
- **THEN** the rules of both apply to it

#### Scenario: A required field is missing

- **WHEN** the collection of a package does not declare `interfaces`, or has the interface `api` and does not declare `clients`
- **THEN** the check stops with exit code `2` and names the file and the field

#### Scenario: A package forwards to another one

- **WHEN** the collection of `@qvac/cli` declares that it forwards to `@qvac/sdk-tools` with the words `qvac sdk`
- **THEN** the check accepts it, and the reference of `@qvac/sdk-tools` uses these words

#### Scenario: A package forwards to one that is not documented

- **WHEN** `forwards` names a package with no collection, or one whose collection does not have the interface `cli`
- **THEN** the check stops with exit code `2` and names the file and the package

#### Scenario: A value is unknown

- **WHEN** a collection declares an interface that is not in `contract/collection.yaml`
- **THEN** the check stops with exit code `2` and names the file and the value

#### Scenario: A field does not apply

- **WHEN** a collection without the interface `api` declares `clients`
- **THEN** the check stops with exit code `2` and names the file and the field

### Requirement: A page declares its type

Each page of a package SHALL declare `pageType` in its frontmatter, one of the files of `contract/page-types/`: `index`, `client`, `topic-index`, `use-case`, `reference`, `api-reference`, `cli-reference`, `http-api-reference`, `troubleshooting`, or `explanation`. A page of type `client` MUST also declare `client`, one of the `clients` of its collection. The website MUST accept a page without `pageType`, because published versions do not have it.

#### Scenario: A page has no type

- **WHEN** a page of the working tree has no `pageType`
- **THEN** the check reports it under the rule `page-type`

#### Scenario: A published version has pages without a type

- **WHEN** the website builds a published version whose pages have no `pageType`
- **THEN** the build succeeds

### Requirement: Every package has an entry page and the reference of each interface

The collection of a package SHALL have an `index`, and one reference for each of its `interfaces`: `api-reference` for `api`, `cli-reference` for `cli`, `http-api-reference` for `http-api`. The reference of an interface that the package does not have is not allowed. A package that declares `forwards` has no `cli-reference`, because the other package has it. When the contract says that a page type is generated, the collection has that reference if an entry of `surface` covers the interface, and the check MUST NOT look for its file.

#### Scenario: A package has commands and endpoints

- **WHEN** a collection declares the interfaces `cli` and `http-api`, and has neither reference
- **THEN** the check reports both missing pages under the rule `page-required`

#### Scenario: A CLI has no API reference

- **WHEN** a collection declares only the interface `cli` and has no page of type `api-reference`
- **THEN** the check reports nothing about it

#### Scenario: A package that forwards has no CLI reference

- **WHEN** a collection has the interface `cli`, declares `forwards`, and has no reference and no entry of `surface`
- **THEN** the check reports nothing about it

#### Scenario: A page type does not fit the package

- **WHEN** a collection with only the interface `api` has a page of type `cli-reference`
- **THEN** the check reports it under the rule `page-allowed`

#### Scenario: A generated reference

- **WHEN** a collection has the interface `api`, an entry of `surface` covers it, and no file of that type exists
- **THEN** the check reports nothing about it

#### Scenario: A generated reference with no code declared

- **WHEN** a collection has the interface `api`, and no entry of `surface` covers it
- **THEN** the check reports the missing page under the rule `page-required`

### Requirement: Installation and Quickstart live in the entry page

The collection of a package with two or more clients SHALL have one `client` page for each, with Overview, Requirements, Installation, and Quickstart, and its `index` MUST NOT have Installation or Quickstart. Any other package SHALL keep both sections in its `index`.

#### Scenario: A declared client has no page

- **WHEN** a collection declares several clients, `swift` among them, and no page declares `client: swift`
- **THEN** the check reports the missing page under the rule `page-required`

#### Scenario: The index of a package with several clients has a Quickstart

- **WHEN** a collection declares two clients and its `index` has a Quickstart
- **THEN** the check reports the section under the rule `section-allowed`

#### Scenario: A package has one client, or none

- **WHEN** a collection declares one client, or has no interface `api`, and its `index` has Installation and Quickstart
- **THEN** the check reports nothing about them

### Requirement: Page types state their required sections

The contract SHALL require these sections:

- `index`: Overview; and Models when the collection declares `inference: true`.
- `client`: Overview, Requirements, Installation, Quickstart.
- `topic-index`, `reference`, and `explanation`: Overview.
- `troubleshooting`: Situation, Cause, and Solution in each entry.

Models MUST NOT be in the `index` of a collection without `inference`. Benchmarks MUST NOT be in the `index` of a collection without the interface `api`. A heading SHALL match by its exact text, ignoring case, and a section can accept more than one heading.

#### Scenario: A client page has no Requirements

- **WHEN** a `client` page has no section Requirements
- **THEN** the check reports it under the rule `section-required` and names the section

#### Scenario: A troubleshooting entry has no solution

- **WHEN** an entry of a `troubleshooting` page has Situation and Cause, and no Solution
- **THEN** the check reports the missing section and names the entry

#### Scenario: A section has a second accepted heading

- **WHEN** the contract accepts `Installation` and `Install`, and a page has `Install`
- **THEN** the check treats the section as present

### Requirement: Listed sections follow one order

Each page type SHALL list every section it can have, once, in one order. A condition on the collection decides whether a listed section applies. The sections SHALL appear in the page in the order of the list. For the `index`: Overview, Clients, Requirements, Installation, Quickstart, Models, Limitations, Benchmarks. Sections that the page type does not list MUST NOT affect the comparison.

#### Scenario: Two listed sections are out of order

- **WHEN** an `index` has Models before Requirements
- **THEN** the check reports it under the rule `section-order`

#### Scenario: A free section sits between two listed ones

- **WHEN** an `index` has a section that is not listed between Quickstart and Models
- **THEN** the check reports nothing about the order

### Requirement: Sections have a stable id and a limit of size

A section SHALL be a heading of level 2 to 4 with the text under it, up to the next heading. Its id SHALL be `<page>#<anchor>`, with the anchor that the website publishes. A section MUST NOT have more words than the limit in `contract/section.yaml`, which is 250. Code blocks, MDX comments, and JSX tags SHALL NOT count as words.

#### Scenario: A page repeats a heading

- **WHEN** a page has two headings "Chatterbox"
- **THEN** their ids end in `#chatterbox` and `#chatterbox-1`, as in the published page

#### Scenario: A section is long only because of its code

- **WHEN** a section has 100 words of text and a code block of 300 lines
- **THEN** the check reports nothing about its size

#### Scenario: A section has too much text

- **WHEN** a section has 251 words of text
- **THEN** the check reports it under the rule `section-max-words`, with the number of words and the limit

### Requirement: Folders are named by topic

A folder SHALL be named by its topic. It MUST NOT be named by a type of page: `guides`, `concepts`, `reference`, or `migration`. A `topic-index` SHALL exist only as the entry of a folder that has at least one other page.

#### Scenario: A folder is named by a type of page

- **WHEN** a documentation root has the folder `reference/`
- **THEN** the check reports it under the rule `page-folder-name`

#### Scenario: A topic index is alone

- **WHEN** a folder has only a `topic-index`
- **THEN** the check reports it under the rule `page-folder-entry`

### Requirement: Every page has a title and a description

Each page of a package SHALL have `title` and `description` in its frontmatter.

#### Scenario: A page has no description

- **WHEN** a page has a `title` and no `description`
- **THEN** the check reports it under the rule `page-fields`

### Requirement: A diagnostic names the place and the rule

Each problem SHALL be reported with its rule, its level, the collection, the file, the line, the section when there is one, and a message that states the problem and the rule behind it. The same list SHALL be available as text grouped by page, as JSON, and as annotations with a job summary for GitHub.

#### Scenario: An agent reads a diagnostic

- **WHEN** a `client` page has no Installation and the check runs with `--json`
- **THEN** the diagnostic names the file and the rule `section-required`
- **AND** its message states which section is missing and which page type requires it

#### Scenario: There are more diagnostics than GitHub shows

- **WHEN** the check runs in CI and finds more problems than GitHub annotates
- **THEN** the job summary lists all of them

### Requirement: The check gives the same result everywhere

`npm run docs:contract` SHALL read only the working tree. It MUST NOT need the network, a build of the website, or the published versions. It SHALL check the collection of every package, or one of them when the command names it.

#### Scenario: The same commit is checked twice

- **WHEN** the check runs in CI and on a developer's machine over the same commit
- **THEN** both report the same diagnostics

#### Scenario: A published version does not meet the rules

- **WHEN** a page of a published version does not meet a rule
- **THEN** the check reports nothing about it

### Requirement: The level of a rule decides whether it blocks

The level of each rule SHALL be in the file of its entity, `warning` or `error`. The exit code MUST be `0` when no diagnostic is an `error`, `1` when at least one is, and `2` when the contract, the values of a collection, or the arguments are invalid, or when a page cannot be parsed. A rule in the contract that no script checks makes the contract invalid. In the first version every rule is a `warning`.

#### Scenario: A pull request adds a page with a problem

- **WHEN** a pull request adds a page that breaks a rule of level `warning`
- **THEN** the CI job shows the problem and passes

#### Scenario: A rule becomes blocking

- **WHEN** the level of a rule changes to `error` and a page breaks it
- **THEN** the command exits with `1`, with no change to any script

#### Scenario: A rule has no script

- **WHEN** an entity file has a rule that no script checks
- **THEN** the check stops with exit code `2` and names the file and the rule

### Requirement: The contract describes lists of objects

A field of an entity SHALL be able to be a list of objects. The contract MUST then describe each field of the object in the same way as the other fields: description, type, accepted values, and whether it is required.

#### Scenario: A reader looks for what an entry of the surface can declare

- **WHEN** a person or an agent opens `contract/collection.yaml`
- **THEN** the field `surface` lists the fields of an entry and the accepted adapters, each one with its description

#### Scenario: An entry has an unknown field

- **WHEN** an entry of `surface` has a field or an adapter that the contract does not define
- **THEN** the check stops with exit code `2` and names the file and the field

### Requirement: Every interface and every language declares its code

Each interface of a collection, and each language in `clients`, SHALL have an entry of `surface` that covers it, except the interface `cli` of a package that declares `forwards`. The level of this rule is `warning`.

#### Scenario: A language is added with no code declared

- **WHEN** a collection adds a language to `clients` and no entry of `surface` covers it
- **THEN** the check reports the collection and the language

#### Scenario: The published collections

- **WHEN** the check runs on the SDK, the SDK tools, the CLI and RAG
- **THEN** it reports no interface and no language without code

### Requirement: The contract holds the limits of a card

The page type of a generated reference SHALL declare the size from which a card is split, in tokens, and the number of symbols from which a shared type becomes a link. Each one MUST have a description.

#### Scenario: A reader looks for the limits

- **WHEN** a person opens the page type `api-reference` in the contract
- **THEN** both numbers are there: 3,000 tokens and 5 symbols

### Requirement: A configuration file is an interface

The contract SHALL accept `configuration` in `interfaces`, for a package that reads options from a file that the developer writes. An entry of `surface` MUST cover it, as for any interface. This interface has no page type, because its facts are part of a page with prose.

#### Scenario: The SDK

- **WHEN** the SDK declares the interfaces `api` and `configuration`
- **THEN** the check requires the API reference, and requires no other page for the configuration

#### Scenario: No code is declared

- **WHEN** a collection declares `configuration`, and no entry of `surface` covers it
- **THEN** the check reports it, with the level of the rule about the code of an interface

### Requirement: Tags and entries agree

Each tag `FromSource` in a page SHALL name an entry of `surface` of the collection of the page. Each entry that covers the interface `configuration`, and each entry that reads a list, MUST be used by at least one page. The check MUST find both problems without building a surface. The level of this rule is `warning`.

#### Scenario: A tag with a wrong name

- **WHEN** a page has a tag whose entry is not in the values of its collection
- **THEN** the check reports the page, its line and the name

#### Scenario: Options that no page shows

- **WHEN** a collection declares an entry for its configuration, and no page has its tag
- **THEN** the check reports the entry

#### Scenario: A published version

- **WHEN** a published version has no tag
- **THEN** the check reports nothing about it
