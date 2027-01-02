## Purpose

How the site publishes documentation at more than one version. What a documentation line is, how the current one is distinguished from the rest, the manifest that declares every line, the rule that a line stays published once it has been cut, and the checks that keep the declaration and the content tree in agreement.
## Requirements
### Requirement: Each versioned collection tracks one package

Versioning SHALL be a property of a collection, not of the site. The collections of packages MUST be versioned: the SDK, the SDK tools, the CLI and RAG; Ecosystem and Resources MUST NOT. A versioned collection MUST track exactly one package, and its line numbers MUST be that package's major and minor: the SDK tracks `@qvac/sdk`, the SDK tools track `@qvac/sdk-tools`, the CLI tracks `@qvac/cli`, and RAG tracks `@qvac/rag`. A versioned collection MUST be named after the package it tracks, so that the thing being versioned and the thing being named are the same.

#### Scenario: Versioned collections carry a line, unversioned ones do not

- **WHEN** the published site is enumerated
- **THEN** every page of a package belongs to a documentation line
- **AND** no Ecosystem or Resources page belongs to a documentation line

#### Scenario: A line number matches its package release

- **WHEN** a documentation line of the SDK is published
- **THEN** its number is the major and minor of an `@qvac/sdk` release

#### Scenario: A collection is named after the package it tracks

- **WHEN** a versioned collection is enumerated
- **THEN** its name identifies the package its lines follow, not a feature of that package

#### Scenario: The SDK tools are one collection across their functions

- **WHEN** the SDK tools collection is enumerated
- **THEN** the model provider, SDK bundling, configuration, and the requirements check are documented inside the same collection and the same documentation line
- **AND** no function of the tool creates a collection or a line of its own

#### Scenario: The SDK is one collection across language interfaces

- **WHEN** the SDK collection is enumerated
- **THEN** the JavaScript, Python, Kotlin, and Swift interfaces are documented inside the same collection and the same documentation line
- **AND** no language interface creates a collection or a line of its own

### Requirement: A documentation line is one folder holding a complete page tree

A documentation line SHALL be represented by exactly one folder directly under its collection, and that folder MUST hold every page the collection publishes for that line.

#### Scenario: A line owns a complete page tree

- **WHEN** a documentation line folder is enumerated
- **THEN** it contains every page the collection publishes for that line
- **AND** no page of that line resolves outside the folder

#### Scenario: A versioned collection has no pages outside a line

- **WHEN** a versioned collection folder is enumerated
- **THEN** every `.mdx` file under it sits inside a line folder

### Requirement: The current line is a folder group and the others are version folders

The current line's folder SHALL be named as a Fumadocs folder group, `(v<major>.<minor>)`, so it is excluded from the slug and its pages keep the collection's version-less paths. Every other line's folder MUST be named `v<major>.<minor>`, without parentheses, so its pages carry the version segment. Exactly one folder group MUST exist per versioned collection, and it MUST be what identifies the current line.

#### Scenario: The current line is served at version-less paths

- **WHEN** the SDK's current line is `v0.19` and its folder is `(v0.19)`
- **THEN** `content/docs/sdk/(v0.19)/js-ts-sdk.mdx` resolves at `/sdk/js-ts-sdk/`

#### Scenario: An older line carries its version segment

- **WHEN** the SDK also publishes `v0.18`
- **THEN** `content/docs/sdk/v0.18/js-ts-sdk.mdx` resolves at `/sdk/v0.18/js-ts-sdk/`

#### Scenario: Exactly one current line per collection

- **WHEN** a versioned collection contains zero or more than one folder group
- **THEN** the line structure check fails and names the collection

### Requirement: A version manifest declares every documented software and its lines

The site SHALL carry one manifest declaring every piece of software it documents at more than one version — the versioned collections and the inventory packages alike — naming for each the package it is, where it is documented, and the versions published. An entry SHALL record its version and the folder that holds it, and nothing else: whether a versioned collection's line is current MUST be read from the folder it names, never stated separately. An inventory package declares no current version, because every one of its versions is addressed explicitly. The manifest SHALL be the single source every version-shaped surface reads.

#### Scenario: The manifest names each software and its lines

- **WHEN** the manifest is read
- **THEN** it names each documented software, its package, where it is documented, and every line published for it
- **AND** each line entry carries its version and its folder

#### Scenario: Currency is read from the folder

- **WHEN** the current line of a versioned collection is resolved
- **THEN** it is the entry whose folder is the folder group
- **AND** no entry declares currency by any other means

#### Scenario: An inventory package has no current version

- **WHEN** an inventory package's entries are read
- **THEN** none of their folders is a folder group, and no version is marked current

#### Scenario: Derived surfaces read the manifest

- **WHEN** the switcher, the canonical URLs, `versions.json`, the page metadata, or the retrieval filters are produced
- **THEN** each is computed from the manifest rather than by scanning the content tree

### Requirement: The manifest and the line folders must agree

Publishing a line SHALL require both a line folder and a manifest entry naming it, each created by hand. The build SHALL enforce a one-to-one correspondence between them: a line folder with no entry, an entry naming a folder that does not exist, or an entry whose folder name differs from the folder on disk MUST fail the build and name the offending line. A folder MUST NOT publish itself by existing, and an entry MUST NOT publish a line that has no content.

#### Scenario: Adding a line takes both edits

- **WHEN** a line folder is created and the manifest declares it
- **THEN** its pages resolve, it appears in the switcher, and it appears in the generated surfaces

#### Scenario: An undeclared folder fails the build

- **WHEN** a line folder exists under a versioned collection with no manifest entry
- **THEN** the build fails and names the folder

#### Scenario: An entry without content fails the build

- **WHEN** the manifest declares a line whose folder is absent
- **THEN** the build fails and names the entry

#### Scenario: A rename without a manifest edit fails the build

- **WHEN** a folder group is renamed to its plain versioned form and the manifest still names the old folder
- **THEN** the build fails, rather than serving the renamed line as current

### Requirement: The newest published line is the version last released

The folder group SHALL be the version most recently released, and the version being written SHALL live in a development line that the site does not publish. A reader is therefore never served a line for a version that does not exist, and a reader following a version-less path always reaches the newest released documentation.

The development line SHALL be published by the cut at the release cutoff, which copies it into the collection as the new folder group and leaves it in place as the next version's. The development line itself is never moved, renamed, or reclassified, so the path a change writes to it is the same before and after a cutoff. The outgoing folder group is renamed by the cut, so a change written into the group across a cutoff is not placed by the merge alone — see "A cutoff reads the work in flight, and the checks flag what it strands" in the documentation release workflow.

#### Scenario: The group is the version last released

- **WHEN** `@qvac/sdk` `0.18` is the most recent release
- **THEN** the folder group is `(v0.18)` and the version-less paths serve it

#### Scenario: The coming release's edits land outside the site

- **WHEN** a page is written for the version being prepared
- **THEN** it is written in the development line, which no URL resolves to

#### Scenario: The cutoff publishes the development line

- **WHEN** `0.19` reaches its release cutoff
- **THEN** `(v0.18)` becomes `v0.18`, a copy of the development line becomes `(v0.19)`, and the development line stays in place

#### Scenario: The current line is the highest number

- **WHEN** a versioned collection's lines are enumerated
- **THEN** the folder group is the highest-numbered line

#### Scenario: A collection whose package is not released is not cut

- **WHEN** a release moves no version of a tracked package
- **THEN** that collection keeps the lines it has, and its group stays the version it already documents

### Requirement: Documentation lines do not carry patch versions

A documentation line SHALL represent every patch release in its major-minor range. A line folder MUST NOT be created for a patch release, and a line name MUST NOT carry a patch component.

#### Scenario: One line covers a whole patch range

- **WHEN** the SDK line `v0.18` is published
- **THEN** it documents `@qvac/sdk` `>=0.16.0 <0.17.0`
- **AND** no separate line exists for `0.16.0`, `0.16.1`, or any later patch in that range

#### Scenario: Patch-shaped line names are rejected

- **WHEN** the content tree is validated
- **THEN** a line folder named `v0.18.0`, `v0.18.x`, `(v0.18.0)`, or `(v0.18.x)` fails the check

### Requirement: Resources declare compatibility per entry

Because the Resources collection is not versioned, each entry SHALL declare its own compatibility rather than inheriting one from a line. An entry MUST be able to state the SDK range it supports, the versions it was tested with, when it was last verified, and its maintenance status.

#### Scenario: A resource states its own compatibility

- **WHEN** a Resources entry is published
- **THEN** its compatibility metadata is read from the entry itself
- **AND** no documentation line applies to it

### Requirement: A versioned collection publishes every line it has cut

A versioned collection SHALL publish the current line and every line a previous cut produced, with no upper bound. A line that has been published MUST NOT be removed, unpublished, or collapsed into another because a newer one was cut. Only a person MAY retire a line, by moving it to the retired ones in the values of the collection, and its addresses MUST then redirect to the current line. A documentation line is the only record of how a released version behaved, and the readers who need it are the ones pinned to that version, so age is not a reason to withdraw it.

The cost is accepted rather than avoided: every cut adds that collection's whole page tree to the published set, to the search index, to the line's isolated agent corpus, and to the per-page Markdown twins. Nothing in the build is sized by the number of lines, so the cost grows in proportion and not in steps.

#### Scenario: The SDK publishes three lines

- **WHEN** the content tree is enumerated after this change ships with `@qvac/sdk` `0.20`
- **THEN** the SDK publishes `(v0.20)`, `v0.19`, and `v0.18`
- **AND** `v0.19` is what the collection's version-less paths served before the cut

#### Scenario: A person retires a line

- **WHEN** the values of the SDK tools have v0.23 and v0.22 as retired
- **THEN** neither is published, and their addresses redirect to the current line

#### Scenario: A cut pushes no line out

- **WHEN** a cut is made on a collection that already publishes its maximum-so-far number of lines
- **THEN** it proceeds, and the collection publishes one more line than before
- **AND** no existing line is retired, redirected away, or otherwise stops resolving

#### Scenario: A collection can publish one line

- **WHEN** a versioned collection has published only one release
- **THEN** it publishes one line, and everything except switching still works

#### Scenario: Adding a line requires no routing change

- **WHEN** a line folder is added and declared
- **THEN** it is published and offered by the switcher without any change to route definitions

#### Scenario: The switcher offers every published line

- **WHEN** a collection publishing more than two lines renders its switcher
- **THEN** every declared line is offered, in the order the manifest lists them
