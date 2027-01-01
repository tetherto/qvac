# versioned-search Specification

## Purpose
How a reader finds a page. The static index built with the site, what it holds and how large it may grow, and the scoping that keeps a reader inside one documentation line from being shown another.
## Requirements
### Requirement: Every indexed page publishes retrieval attributes

Each page SHALL be indexed with the attributes its search scope is computed from: its collection, its documentation line, and whether that line is current. Because the current line's URLs carry no version segment, the line MUST be taken from the page's metadata, the same source the page's Markdown front matter states, and MUST NOT be inferred from the URL.

#### Scenario: A versioned page is indexed with its line

- **WHEN** an SDK page is indexed
- **THEN** its scope is computed from its collection, its documentation line, and whether the line is current

#### Scenario: The current line is not inferred from the URL

- **WHEN** a current-line page is indexed
- **THEN** its line comes from its metadata, even though its URL has no version segment

#### Scenario: Unversioned pages carry no line

- **WHEN** an Ecosystem or Resources page is indexed
- **THEN** it is indexed with its collection and no documentation line, and is found from every scope

### Requirement: Unscoped queries favour the current line

A query issued outside any line — from an unversioned page or a site-wide entry point — SHALL favour the current line. Older lines MUST NOT be returned above it, and any result from an older line MUST be labelled with its line.

#### Scenario: Site-wide search prefers the current line

- **WHEN** a query is issued from an unversioned page
- **THEN** current-line and unversioned pages rank above older-line pages

#### Scenario: Older results are labelled

- **WHEN** a result from an older line is returned
- **THEN** it is labelled with its documentation line

### Requirement: Search is served from a static index built with the site

Search SHALL run entirely from an index built with the site and published as a static file, queried in the reader's browser. It MUST NOT depend on a third-party service, an API key, or a server-side runtime.

#### Scenario: The index is published with the build

- **WHEN** the site is built
- **THEN** the build output contains the search index as a static file

#### Scenario: Searching makes no third-party request

- **WHEN** the reader types a query in the search dialog
- **THEN** results are returned without a request to any host other than the site's own

#### Scenario: A query finds the page that names it

- **WHEN** the reader searches for a term that appears in a page's title, description, or headings
- **THEN** that page is among the results

### Requirement: Search is scoped to the reader's line

While a reader is inside a documentation line, Search SHALL restrict results to that line, the unversioned collections, and the current line of every other versioned collection. No other line of the reader's own collection may be returned. The restriction MUST be enforced by the index's retrieval rather than by ranking or by filtering results after retrieval: every indexed page records the scopes from which it may be found, and every query names the reader's scope.

A reader on a preview line SHALL be scoped as a reader on that collection's current line, because a preview is never indexed.

#### Scenario: Search is restricted to the active line

- **WHEN** the reader searches from an SDK `v0.18` page
- **THEN** the query names the SDK `v0.18` scope
- **AND** results from other SDK lines are not returned

#### Scenario: Unversioned content stays reachable

- **WHEN** a scoped query matches an Ecosystem or Resources page
- **THEN** the page is returned

#### Scenario: Another versioned collection is reachable at its current line

- **WHEN** a reader on an SDK `v0.18` page searches for something the CLI documents
- **THEN** the CLI's current line is returned, and no older CLI line is

#### Scenario: The model provider is found where it is documented

- **WHEN** a reader searches for the model provider or the OpenAI-compatible server
- **THEN** the CLI collection's HTTP-server pages are returned

#### Scenario: An older line is not reached from outside any line

- **WHEN** a query is issued from an unversioned page
- **THEN** no page of an older line of any versioned collection is returned

### Requirement: The search index is held to a size budget

The search index SHALL index each page's title, description, and headings, and MUST NOT index page body text. A build check SHALL fail when the exported index exceeds its declared byte budget, and MUST report the measured size and the budget.

#### Scenario: Body text is not indexed

- **WHEN** the exported index is inspected
- **THEN** its entries hold page titles, descriptions, and headings, and no paragraph text

#### Scenario: An oversized index fails the build

- **WHEN** the exported index exceeds the declared budget
- **THEN** the check fails and states the measured size and the budget
