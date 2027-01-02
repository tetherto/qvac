# generated-reference Specification

## Purpose
The generated reference of an API or of the commands of a package: the pages that people read and the cards that agents read, built from its public surface. It covers what each one holds, how they are split, how a reader finds them, and where they are published. It does not cover how the facts are read from the code: see `docs-surface`.

## Requirements
### Requirement: Every public function and object has a page

The reference of a collection with the interface `api` SHALL have one page for each public function and for each public object with methods, in any of its languages. Functions that are linked across languages MUST share one page. Functions of the clients with no link MUST share a page only when they call the same contract method or have the same name. The address of a page MUST be the name in TypeScript, in lower case with hyphens, or its own name when TypeScript does not have the symbol.

#### Scenario: A function in four languages

- **WHEN** the reference of the SDK is built
- **THEN** `loadModel`, `load_model` and `client.models.load` are in one page, `/sdk/api/load-model`

#### Scenario: A function that only the clients have

- **WHEN** `vectorIndex` exists in Python, Kotlin and Swift, and not in TypeScript
- **THEN** it has one page, with these three languages

#### Scenario: A function that cannot be joined

- **WHEN** a function of a client has no link, and no function with the same contract method or name
- **THEN** it has a page of its own, and is in the report

### Requirement: A page shows one language at a time

A page of a function SHALL show the languages that have it, and only them, with a selector. The choice of the reader MUST be kept in the other pages. With a single language there MUST be no selector.

#### Scenario: The choice is kept

- **WHEN** a reader selects Python in one page, and opens another one that has Python
- **THEN** the other page shows Python

#### Scenario: A language does not have the function

- **WHEN** a function does not exist in Swift
- **THEN** the page says so, and the selector does not offer Swift

#### Scenario: A package with one language

- **WHEN** a reader opens a page of RAG
- **THEN** there is no selector

### Requirement: A page has a table of contents

A generated page SHALL have a table of contents with its sections: the parameters, what is returned, the errors, each form of call, each choice, each method of an object and each type. With several languages, it MUST hold only the sections of the language that the page shows. Each item MUST lead to one heading of the page.

#### Scenario: A reader changes the language

- **WHEN** a reader of the page of `loadModel` chooses Python
- **THEN** the table of contents has `load_model`, and no section of TypeScript

### Requirement: The reference lists and groups what has no page

The reference SHALL have an index with every function and object, each one with its link, one sentence and its languages. It SHALL have the pages `models`, `constants`, `types` and `errors` when the package has them. `models` MUST group the constants of the models by type of model. `types` MUST hold only the types that many symbols share, or that none uses. For agents, each type of that list MUST have a card of its own, and the list MUST have only their links.

#### Scenario: A reader looks for a function

- **WHEN** a reader opens `/sdk/api`
- **THEN** every public function is in the list, with the languages that have it

#### Scenario: A type used by one function

- **WHEN** a type is used by one function only
- **THEN** it is described in the page and in the card of that function, and not in `types`

### Requirement: Each function has a card in each language

The reference SHALL publish one Markdown file for each function or object and language, at the address of its page followed by the language, as `/sdk/api/load-model/python.md`. With a single language, the card MUST be at the address of the page. A card MUST hold the version, the import, the description, the signature, every parameter and field with its type, default and description, the returned value, and the declared errors. Nested types MUST be in the card, declared by name. A description MUST NOT be cut. The signature MUST be in the syntax of the language.

#### Scenario: An agent reads one card

- **WHEN** an agent reads the card of a function that was not split
- **THEN** it can call the function without another file, except for a shared type

#### Scenario: An agent needs a shared type

- **WHEN** an agent follows the link of a card to a shared type
- **THEN** it opens a file with that type, and not one with all of them

#### Scenario: The list of the languages

- **WHEN** an agent reads `/sdk/api/load-model.md`
- **THEN** it finds the links of the cards, one for each language, and not their content

#### Scenario: The code declares no error

- **WHEN** the surface says that no error is declared
- **THEN** the card says that the code declares none, and does not say that there is none

#### Scenario: The comment and the type disagree

- **WHEN** a description gives a default or a value that the type does not accept
- **THEN** the card shows what the type says, and the report names the conflict

### Requirement: A page and its cards come from the same data

The page of a function and its cards SHALL be written from the same data, which comes only from the public surface. No text MUST be written by hand, or by a language model, in a page or in a card. Neither MUST have an example.

#### Scenario: A description changes in the code

- **WHEN** the description of a parameter changes, and the reference is built again
- **THEN** the page and the card have the new text

#### Scenario: A description is missing

- **WHEN** a parameter has no description in the code
- **THEN** the page and the card show the parameter with no text, and the report names it

### Requirement: A long card is split by what the reader chooses

A card SHALL be split only when it passes the limit of the contract and the code declares parts of which the reader needs some: the variants that an input parameter selects, or the methods of an object. Each part MUST have its own card, linked from the first one. A card MUST NOT be split when one part would be almost as long as the whole. The rule MUST apply again to a part that passes the limit. A type used by as many symbols as the contract says MUST become a link. Both numbers MUST be in the contract, and no script MUST name a symbol or a package.

#### Scenario: The configuration of a model

- **WHEN** the card of `loadModel` passes the limit
- **THEN** each type of model has its own card and page, and the card of `loadModel` links to them

#### Scenario: Variants in a returned value

- **WHEN** only the returned value of a function has variants
- **THEN** the card is not split by them

#### Scenario: A long card with no parts

- **WHEN** a card passes the limit, and the code declares no part
- **THEN** the card stays whole, and the report names it

#### Scenario: A person changes a limit

- **WHEN** a number changes in the contract
- **THEN** the next build uses it, with no change in a script

### Requirement: Each reader finds the reference

The sidebar SHALL have one closed entry for the reference, whose link is the index. The search MUST find a page by the name of the function in any language, and by a command in each form in which a person can write it. Each card and each index MUST say that it is the complete public API, or the complete list of public commands, of its version, generated from the source code, so that the reader does not need to read that code. The README of a published package with several languages MUST lead to the `llms.txt` of the installed version.

#### Scenario: A search by the name in Python

- **WHEN** a reader searches for `load_model`
- **THEN** the page `load-model` is in the results

#### Scenario: A search for a command

- **WHEN** a reader searches for `qvac sdk storage remove-app`, or for `qvac-sdk storage remove-app`
- **THEN** the page `storage` is in the results

#### Scenario: An agent in a project

- **WHEN** an agent reads the README of `@qvac/sdk` in `node_modules`
- **THEN** it finds how to reach the `llms.txt` of the installed version

### Requirement: The old addresses keep working

The addresses of the API pages that the reference replaces SHALL redirect to the index. The index MUST have the anchors that the old page had for its functions. A link in a page of the working tree MUST point to the new address. A version that is already published MUST keep its page.

#### Scenario: An old link to a function

- **WHEN** a reader opens `/sdk/reference/api#loadmodel`
- **THEN** the reader arrives at the entry of `loadModel` in the index

#### Scenario: A published version

- **WHEN** a reader opens the API page of a version published before this reference
- **THEN** the page is the one published with that version

### Requirement: The reference is built and never committed

One command SHALL build the reference of a collection from its surfaces, for a pull request, for a release and on a developer machine. Its output MUST be ignored by git. Two builds of one commit MUST be equal. When the reference of a version cannot be built, that version MUST NOT be published. A missing description, a symbol that is not joined and a card over the limit MUST be reported, and MUST NOT stop the build.

#### Scenario: The generation fails in a release

- **WHEN** the surface of a package cannot be read in its release
- **THEN** the version is not published, and the job names the cause

#### Scenario: Gaps in the source

- **WHEN** the source has symbols with no description
- **THEN** the reference is built, and the report lists them

### Requirement: The reference grows without changing what exists

Adding a language SHALL need only an adapter of the surface and a writer of its signatures. Adding an interface SHALL need only a model of what it has: the place of the files, the sidebar, the search and the lists for agents are the same for all. Adding a package whose interfaces and languages are supported SHALL need only the values of its collection.

#### Scenario: A package with two references

- **WHEN** a package has the interfaces `api` and `cli`, and both are generated
- **THEN** each reference has its address, its entry in the sidebar and its index

#### Scenario: Another package

- **WHEN** the reference is built for a package that is not in this project, as a test
- **THEN** it is built with no change in a script

### Requirement: Every public command has a place in the reference

The reference of a collection with the interface `cli` SHALL have an index and one page for each top-level command, at the address of the interface followed by the name of the command, as `/sdk-tools/cli/serve`. The subcommands MUST be in the page of their command, each one with an anchor. A command that the help hides MUST NOT be in the reference. The index MUST list every command and subcommand, with its link and one sentence.

#### Scenario: A command with subcommands

- **WHEN** a reader opens `/sdk-tools/cli/storage`
- **THEN** the page has `storage` and its subcommands `remove-app`, `remove-model` and `remove-partials`

#### Scenario: A command is added in the code

- **WHEN** a version adds a top-level command
- **THEN** its reference has a page for it, with no change in a script or in the contract

#### Scenario: A hidden command

- **WHEN** the code hides a command or an option from the help
- **THEN** the reference does not have it

### Requirement: The page of a command says everything that the code declares

The page of a command and its card SHALL have, for the command and for each subcommand: how to write it, its description, whether it is deprecated, and every argument and option with its flags, accepted values, default and description. They MUST say when a value is required, and when an option can be repeated. They MUST come from the same data. They MUST say that exit codes are not part of the reference, and MUST NOT guess one.

#### Scenario: An agent reads the card of a command

- **WHEN** an agent reads `/sdk-tools/cli/serve.md`
- **THEN** it finds every public option of `serve`, and does not need another file to write the command

#### Scenario: An option with fixed values

- **WHEN** an option accepts only some values, as `--target` of `bundle`
- **THEN** the page and the card list all of them, and the default

#### Scenario: A deprecated command

- **WHEN** the code says that a command is deprecated
- **THEN** the page and the card say so, with the text that names what to use

### Requirement: A command is written as the reader types it

When another package forwards to the package of the reference, a command SHALL be written in the form of that package first, and in the form of its own program beside it. The words MUST come from the values of the collections, and no script MUST name a program.

#### Scenario: The two forms

- **WHEN** a reader opens the page of `serve`
- **THEN** the page shows `qvac sdk serve` as the main form, and `qvac-sdk serve` beside it

#### Scenario: No package forwards

- **WHEN** the reference is built for a package to which no other one forwards
- **THEN** each command has only the form of its own program

### Requirement: No page repeats the options by hand

A page of the working tree MUST NOT have a table of the commands or of the options of a package whose CLI reference is generated. It SHALL link to the generated page. A fact that only such a table has MUST go to the code of the command before the table is removed.

#### Scenario: The explanation of a command

- **WHEN** a reader opens the section of `serve` in a page written by hand
- **THEN** it has the explanations, the examples and the exit codes, and a link to the options

#### Scenario: A text that only the table has

- **WHEN** a table says that `--ios-engine v8` needs an entitlement, and the code does not say it
- **THEN** the description in the code says it, and the reference shows it
