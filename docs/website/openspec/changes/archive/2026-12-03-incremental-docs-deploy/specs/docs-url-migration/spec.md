## MODIFIED Requirements

### Requirement: Internal links follow moved pages

Every internal link between documentation pages SHALL point at the target's new URL. Relying on a redirect from within the site's own content is not acceptable, so no internal link may target a pre-move URL. There is one exception: a link into another versioned collection's `latest` alias, used when no compatible line is known. Inside a documentation line, a link to a page of the same versioned collection MUST resolve within that line, so a reader following links never leaves the line they are reading. A link to an unversioned page resolves wherever that page lives. A link to a different versioned collection SHALL target the line of that collection the page's own package depends on, when its package declares that dependency and a published line satisfies it. Otherwise it SHALL target that collection's `latest` alias. Compatibility is read from the package's own manifest at the line's commit, never from a hand-maintained list.

#### Scenario: No internal link targets a pre-move URL

- **WHEN** all internal links across the content are extracted
- **THEN** none of them targets a URL that only resolves through a redirect, other than another collection's `latest` alias

#### Scenario: Links inside a line stay in that line

- **WHEN** the internal links of a page in documentation line `<line>` are extracted
- **THEN** every link to the same versioned collection resolves inside `<line>`

#### Scenario: A link to an unversioned page is left alone

- **WHEN** a page in any line links to an Ecosystem page
- **THEN** the link resolves to that page as published, unprefixed by the reader's line

#### Scenario: A link to a dependency lands on the compatible line

- **WHEN** a page of CLI `v0.21`, whose package depends on `@qvac/sdk` `^0.25.0`, links to the SDK
- **THEN** the link targets `/sdk/v0.25/...`

#### Scenario: A link to a non-dependency uses its alias

- **WHEN** an SDK page links to the CLI, and the SDK package does not depend on the CLI
- **THEN** the link targets `/cli/latest/...`, which redirects to the CLI's latest line when followed

#### Scenario: No link survives the rename pointing at the old collection

- **WHEN** all internal links across the content and the site source are extracted
- **THEN** none of them targets `/provider`, `/sdk/cli`, or `/platform`

### Requirement: Internal links are authored version-less and resolved per line

Authors SHALL keep writing internal links as version-less absolute paths — `/sdk/configuration/` — in every line. The build SHALL resolve each link in three ways:

- a same-collection link gets the line segment of the page that carries it, whether or not that line is the latest;
- a link into another versioned collection gets the line of that collection the page's package depends on. That line is the highest published one satisfying the declared range. With no dependency, or no satisfying line, the link becomes that collection's `latest` alias;
- a link to an unversioned page is left as written.

Resolution MUST happen before the page is rendered and before its Markdown twin is emitted, so HTML and Markdown carry the same resolved URL. Link source text MUST NOT be rewritten when a line is published: two lines of the same page differ only where their content differs.

#### Scenario: An older line's link is prefixed at build

- **WHEN** a page in `v0.18` links to `/sdk/configuration/`
- **THEN** the built page links to `/sdk/v0.18/configuration/`

#### Scenario: The latest line's link is prefixed too

- **WHEN** a page in the latest line `v0.25` links to `/sdk/configuration/`
- **THEN** the built page links to `/sdk/v0.25/configuration/`

#### Scenario: A cross-collection link follows the dependency

- **WHEN** a page in CLI `v0.21` links to `/sdk/configuration/`, and `@qvac/sdk` `^0.25.0` is its dependency
- **THEN** the built page links to `/sdk/v0.25/configuration/`

#### Scenario: A cross-collection link without a dependency becomes the alias

- **WHEN** a page in SDK `v0.18` links to `/cli/configuration/`, and the SDK does not depend on the CLI
- **THEN** the built page links to `/cli/latest/configuration/`

#### Scenario: A range no published line satisfies falls back to the alias

- **WHEN** a preview page depends on an SDK version not yet published and links to the SDK
- **THEN** the built page links to `/sdk/latest/...`

#### Scenario: Releasing a package rewrites no other collection's link

- **WHEN** a new CLI line is published
- **THEN** no page of any other collection, on `main` or in a published object, needs an edit

#### Scenario: The Markdown twin carries the resolved link

- **WHEN** the Markdown of a page in `v0.18` is fetched
- **THEN** its links are the same resolved URLs the HTML carries

#### Scenario: Publishing rewrites no link

- **WHEN** a line is published and its source is compared with the development line it came from
- **THEN** no difference between them is a link rewrite
