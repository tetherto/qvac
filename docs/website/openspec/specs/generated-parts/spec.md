# generated-parts Specification

## Purpose
The parts of a page written by hand that come from the source code, as the options of a configuration file or a list of plugins. It covers how a page asks for them, what they show, and what happens when they cannot be built. It does not cover whole generated pages: see `generated-reference`. It does not cover how the facts are read from the code: see `docs-surface`.

## Requirements
### Requirement: A page asks for facts with a tag

A page written by hand SHALL get facts from the code with the tag `<FromSource entry="…" />`, where `entry` is the id of an entry of `surface` in the values of its collection. When a version is built, the tag MUST be replaced by the facts of the code of that version. The prose around the tag MUST NOT change. The result MUST NOT be committed.

#### Scenario: The options of the SDK

- **WHEN** the page `/sdk/configuration` has `<FromSource entry="config" />`
- **THEN** the published page has the options of `qvac.config` in that place, between the paragraphs of its author

#### Scenario: The code gains an option

- **WHEN** an option is added to the code, and the version is built
- **THEN** the page has the option, with no change in the documentation

#### Scenario: Another version

- **WHEN** two versions of a package have different options
- **THEN** the page of each version has the options of its own code

### Requirement: People and agents read the same facts

The facts SHALL be the same in the HTML page, in its Markdown file and in the full corpus of its version.

#### Scenario: An agent reads the Markdown

- **WHEN** an agent reads `/sdk/configuration.md`
- **THEN** it finds every option with its type and its full description, and no tag

### Requirement: Options are shown in full

For a type with fields, the part SHALL have a table with the name, the type and the first sentence of each field, and then one heading for each field with its type, whether it is required, its default when the code declares one, and its full description. A description MUST NOT be cut. An object inside a field MUST be described, unless another generated page of the collection documents it. Then the part MUST have a link to that page. The part MUST NOT have an example that comes from a comment.

#### Scenario: A link to one option

- **WHEN** a reader opens `/sdk/configuration#deadlines`
- **THEN** the reader arrives at the description of `deadlines`

#### Scenario: A heading with the same name

- **WHEN** the page has a heading written by hand below the tag, with the name of an option
- **THEN** that heading keeps its anchor, and the option gets another one

#### Scenario: A long description

- **WHEN** the description of an option has paragraphs and a list
- **THEN** all of them are under the heading of the option

#### Scenario: The default is only in the text

- **WHEN** the comment says the default, and the code does not declare it
- **THEN** the description says it, and no default is shown as a value

#### Scenario: The configuration of a model

- **WHEN** the part shows `deviceDefaults`
- **THEN** it links to the page of each type of model, and does not repeat its options

### Requirement: A list is shown as a table

For a list, the part SHALL have a table with one row for each item and one column for each field of an item. Every item that the code returns MUST be there, once, and no other.

#### Scenario: The built-in plugins

- **WHEN** the page of the plugins is built
- **THEN** each built-in plugin is in one row, with the text that the reader writes in `plugins`

### Requirement: A fact that the code does not have is not written by hand

What the code cannot give SHALL be added to the source, or left out of the page. A page MUST NOT have a table written by hand for the options or the list that a tag shows.

#### Scenario: A field with no description

- **WHEN** an option has no description in the code
- **THEN** the page shows the option with its type, and the report names it

### Requirement: The options are in the collection of the package that reads them

The options of a configuration file SHALL be documented in the collection of the package that reads them, also when several packages read the same file.

#### Scenario: The options of the server

- **WHEN** a reader looks for the options of `serve`
- **THEN** they are in the documentation of `@qvac/sdk-tools`, for its version
- **AND** the page of the SDK has a link to them, at the old anchor

### Requirement: A published version never has a missing part

A published version SHALL NOT be built when one of its tags names an entry that does not exist, or whose surface was not built. A preview of the working tree with no surface MUST show a notice with the command that builds it. A version that has no tag MUST NOT need a surface for this. A missing description MUST NOT stop the build.

#### Scenario: The surface is missing in a release

- **WHEN** a version is published, and the surface of a tag was not built
- **THEN** the build stops, and names the page, the entry and the command

#### Scenario: A person previews the site

- **WHEN** a person runs the website with no surface built
- **THEN** the page opens, with a notice in the place of the tag

#### Scenario: An old version

- **WHEN** the website builds a version from before this change
- **THEN** its pages are the ones that were published

### Requirement: The parts work for any package

A package SHALL get generated parts with an entry in its values and a tag in its page. No script MUST name a package, a page or an option.

#### Scenario: Another package

- **WHEN** a package that is not in this project declares an entry and uses it in a page, as a test
- **THEN** the part is built with no change in a script
