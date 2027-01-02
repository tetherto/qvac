# docs-surface Specification

## Purpose
The public surface of the packages: the facts about their public code that the generated reference shows, read from the code of one commit. It covers what a surface holds, how types and the reader's choices are described, which interfaces and languages are covered, how the same function is linked across languages, and how two surfaces are compared. It does not cover how the facts become pages.

## Requirements
### Requirement: The surface holds every fact that the reference shows

The surface of a package SHALL hold each public symbol with its kind, its description, its signatures, its parameters, its returned value, its declared errors, its deprecation with the replacement when the code names one, and the way in which a reader calls it. Each parameter and each field MUST have its name, its type, whether it is optional, and its default and its description when the code has them. A symbol marked as internal MUST NOT be in the surface. An example in a comment of the source MUST NOT be in the surface.

#### Scenario: A function with nested options

- **WHEN** a public function receives an object that holds other objects
- **THEN** the surface holds every field at every depth, with its type, default and description

#### Scenario: An object with methods

- **WHEN** a public function returns an object with methods, as `createRag` does
- **THEN** each method is a symbol with its own signature, and with the form in which it is called, as `rag.search`
- **AND** a method that is already a public function of the package is a reference to that function

#### Scenario: A function that the reader waits for

- **WHEN** the language has a word to wait for a function or to say that it can fail, as `await`, `suspend` and `try`
- **THEN** the signature says so
- **AND** a parameter that the language accepts only by its name, or only without it, says which

#### Scenario: A typed value in Kotlin and in Swift

- **WHEN** a reader writes the typed request of `loadModel`
- **THEN** the surface holds the name of each class and of each case around it, as the client generates them

#### Scenario: A constant that names a model

- **WHEN** the surface of the SDK is built
- **THEN** each constant of a model holds its name and its type of model, so that a list can group the constants by it

#### Scenario: The code declares no error

- **WHEN** the source of a function declares no error
- **THEN** the surface says that no error is declared, and does not say that the function has none

### Requirement: Types are resolved

Types SHALL be resolved down to primitive types, literals, objects, lists, unions and functions. A combined type MUST be read as one object. An alias of a library MUST be opened, and a class or an interface of a library MUST only be named. A named type of the package MUST be defined once and referenced. What cannot be resolved MUST be marked, counted and reported, and MUST NOT be replaced by a guess.

#### Scenario: A type inferred from a schema

- **WHEN** the type of a parameter is inferred from a Zod schema
- **THEN** the surface holds its fields, and not the name of the schema
- **AND** it holds the descriptions and the defaults of the schema

#### Scenario: A type that refers to itself

- **WHEN** a type contains itself
- **THEN** the build ends, and the second occurrence is a reference

#### Scenario: A type that cannot be resolved

- **WHEN** a type is `any`, or comes from a module that is missing
- **THEN** the symbol stays in the surface with that node marked as unresolved
- **AND** the report lists the node with its id and its place in the source

### Requirement: The reader's choices are marked

A union in a parameter whose parts are told apart by the value of one field SHALL carry the name of that field and the values of each part. A union in a returned value MUST NOT be marked as a choice.

#### Scenario: The configuration depends on the type of model

- **WHEN** the surface of the SDK is built
- **THEN** the options of `loadModel` are marked as a choice by `modelType`, with one part for each type of model
- **AND** no script names `loadModel`, `modelType` or `modelConfig`

#### Scenario: A returned status

- **WHEN** a function returns an object whose fields depend on a field `status`
- **THEN** the union is in the surface, and it is not marked as a choice

#### Scenario: An option whose text depends on a choice

- **WHEN** the parts of a choice describe the same option with different texts, and the function takes the option once
- **THEN** the option has no description, and never the one of a single part

### Requirement: A package declares where its code is

A collection SHALL declare its code in the field `surface`, as a list of entries. Each entry MUST have an id that does not change, an adapter and a file, and MUST say which interface or which language it covers, unless it only supports other entries. No script SHALL name a package. Adding a package MUST need only data.

#### Scenario: A package of another kind

- **WHEN** an entry points to an addon or to an internal library that has no published documentation
- **THEN** the same command builds its surface, with no change of code

#### Scenario: A name of a package enters a script

- **WHEN** a script of the surface contains the name of a documented package
- **THEN** a test fails

### Requirement: The surface covers every interface and every language

The surface SHALL cover the TypeScript, Python, Kotlin and Swift functions of the SDK, the commands of `sdk-tools`, the endpoints of both of its HTTP APIs, and the functions of RAG. In Kotlin and in Swift, the form written by hand MUST be preferred, and the generated form MUST be used only when there is no other.

#### Scenario: A hidden command

- **WHEN** a command or an option of the CLI is hidden from its help
- **THEN** it is not in the surface

#### Scenario: The endpoints of QVAC

- **WHEN** the surface of `sdk-tools` is built
- **THEN** it holds the endpoints under `/qvac/v1/` and the OpenAI-compatible ones
- **AND** the report names the endpoints that OpenAPI cannot describe in full, as the WebSockets

### Requirement: The same function is linked across languages

Each public function of a client SHALL be linked to the function of the main language that does the same, when there is one. The link MUST come from the contract method that both use, and then from the name. A link that the code does not prove MUST be declared by a person in the values of the collection, or reported. It MUST NOT be guessed.

#### Scenario: Different names

- **WHEN** the surface of the SDK is built
- **THEN** `load_model` in Python and `client.models.load` in Kotlin and in Swift are linked to `loadModel`

#### Scenario: The method and the name disagree

- **WHEN** the code of a function calls a contract method, and its name matches another function
- **THEN** the function is not linked, and the report lists it with both candidates

#### Scenario: A function of one language only

- **WHEN** a function has no equal in the main language
- **THEN** it stays in the surface with no link, and the report lists it

#### Scenario: An open type in a client

- **WHEN** a parameter of a client accepts any dictionary, and the linked contract method describes it
- **THEN** the surface holds the type of the contract, with the names that the client uses
- **AND** a parameter that accepts any value, and whose author describes what it accepts, keeps that text and is not narrowed to what is sent
- **AND** `load_model` in Python, its equals in Kotlin and in Swift, and OCR in the three languages have no unresolved parameter

### Requirement: Every node has a stable id and a hash

Each symbol, parameter and part of a choice SHALL have an id that depends only on its name and on its entry. Each node MUST have a hash of its public facts, and a hash that also covers the named types that it reaches. The place in the source MUST NOT be part of a hash.

#### Scenario: A public fact changes

- **WHEN** a parameter, a type, a default or a description changes
- **THEN** the hash of the symbol changes

#### Scenario: A shared type changes

- **WHEN** a field of a named type changes
- **THEN** the hash of every symbol that reaches that type changes

#### Scenario: The inside of a function changes

- **WHEN** only the body of a function changes, or its file moves
- **THEN** no hash changes

### Requirement: The surface is built on demand and never committed

`docs:surface` SHALL build the surface of every declared package, of one package, or of one entry. The same commit MUST give the same bytes. The output MUST be in a folder that git ignores. The command MUST stop with exit code `2` when an entry cannot be built, and MUST NOT leave a partial output that looks complete.

#### Scenario: Two builds of one commit

- **WHEN** the same commit is built twice, in two folders
- **THEN** the outputs are equal, byte by byte

#### Scenario: An old dependency

- **WHEN** a package of the repository is resolved outside the checkout, or to another version
- **THEN** the build stops with exit code `2` and names the package

#### Scenario: Unresolved types

- **WHEN** the surface is built and some types are not resolved
- **THEN** the exit code is `0`, and the report counts them

#### Scenario: A declaration that is not read

- **WHEN** the source of a client has a declaration that the reader does not know
- **THEN** the report names it, with its file and line

### Requirement: Two surfaces can be compared

The comparison of two surfaces SHALL list the symbols that were added, removed or changed, and MUST classify each change as breaking, additive, of a default, or only of documentation.

#### Scenario: An optional parameter is added

- **WHEN** a function gains an optional parameter
- **THEN** the change is additive

#### Scenario: A description changes

- **WHEN** only a description changes
- **THEN** the change is only of documentation

### Requirement: CI reports the surface of what changed

A pull request that changes the code of a declared entry SHALL build that entry and report it in the summary of the job: how many symbols it has, how many types are unresolved, how many symbols have no description, and which functions are not linked. CI MUST take the entries and their folders from the values of the collections. The report MUST NOT block the pull request.

#### Scenario: A pull request on one package

- **WHEN** a pull request changes only the code of RAG
- **THEN** only the entries of RAG are built

#### Scenario: A pull request with no declared code

- **WHEN** a pull request changes no folder of an entry
- **THEN** the check ends with success, and builds nothing

#### Scenario: A folder is missing in the values

- **WHEN** an entry reads a file of the repository that is outside its declared folders
- **THEN** the report names the file

### Requirement: CI reports new and changed symbols with no description

A pull request that adds or changes a public symbol SHALL be told which of them have no description, and which of their parameters and fields have none. A symbol that the pull request does not change MUST NOT be in this list. The report MUST NOT block the pull request.

#### Scenario: A new function with no description

- **WHEN** a pull request adds a public function with no description
- **THEN** the report names the function and its file

#### Scenario: An old gap

- **WHEN** a pull request changes one function, and another one has had no description since before
- **THEN** the report of the pull request does not name the other one

### Requirement: The comment of a field is its description

When a type is inferred from a Zod schema, the comment written above a field in the source SHALL be the description of that field. A description that the schema itself declares MUST come first. This MUST work at every depth, and in the schemas that another schema uses. A comment inside the code of a schema that is not above a field MUST NOT be a description.

#### Scenario: An option with a comment

- **WHEN** the surface of the SDK is built
- **THEN** each of the 19 options of `QvacConfig` has the text of its comment

#### Scenario: A field with both

- **WHEN** a field has a comment and a description declared in the schema
- **THEN** the surface has the one of the schema

#### Scenario: An example in the comment

- **WHEN** the comment of a field has an example
- **THEN** the surface has the text with no example

### Requirement: A list returned by a function can be read

The surface SHALL accept an entry that names a function of the package that returns a list of objects. It MUST hold every item, and the fields of an item with their types and descriptions. The function MUST be called with no argument. The build MUST stop with exit code `2` when the function does not exist, fails, or does not return a list of objects.

#### Scenario: The built-in plugins

- **WHEN** the surface of the SDK is built
- **THEN** it holds the 19 built-in plugins, each one with the text to write in `plugins`, its type of model, its short names, its addon and its capabilities

#### Scenario: The function fails

- **WHEN** the function of an entry throws an error
- **THEN** the build stops, and names the entry and the error

#### Scenario: The list changes

- **WHEN** an item is added, removed or changed
- **THEN** the comparison of two surfaces lists it
