## MODIFIED Requirements

### Requirement: Each line publishes an isolated full corpus

Each documentation line SHALL publish its own `llms-full.txt` containing the full text of that line's pages, excluding release notes, and no page of any other line. Every line's corpus MUST be served at its versioned path, the latest line included. The collection's version-less corpus path SHALL redirect to the latest line's corpus. Each unversioned collection SHALL publish its own `llms-full.txt` at its collection path. No corpus SHALL span more than one collection.

Release notes are withheld from every corpus. They are historical changelogs whose bulk inflates the token count without adding context needed to use the release. They remain listed in the line's index and fetchable one page at a time, so nothing a corpus withholds is unreachable.

#### Scenario: The latest line's corpus is at its versioned path

- **WHEN** `/sdk/v0.25/llms-full.txt` is fetched and `v0.25` is the latest line
- **THEN** it contains the full text of every `v0.25` SDK page and no page of another line

#### Scenario: The version-less corpus path reaches the latest line

- **WHEN** `/sdk/llms-full.txt` is requested
- **THEN** it redirects to `/sdk/v0.25/llms-full.txt`

#### Scenario: Another line's corpus is at its versioned path

- **WHEN** `/sdk/v0.18/llms-full.txt` is fetched
- **THEN** it contains only `v0.18` pages

#### Scenario: An unversioned collection has its own corpus

- **WHEN** `/ecosystem/llms-full.txt` is fetched
- **THEN** it contains every Ecosystem page and no page of another collection

#### Scenario: There is no site-wide corpus

- **WHEN** `/llms-full.txt` is requested
- **THEN** it redirects permanently to `/llms.txt`

#### Scenario: Release notes are withheld from a corpus

- **WHEN** a corpus is fetched
- **THEN** it carries no release-notes page, and that page remains listed in the line's index and fetchable on its own

### Requirement: Agent artifacts are gated against cross-line leakage

Cross-line leakage SHALL fail the build. A line-scoped artifact MUST NOT reference a URL belonging to another line of a versioned collection. It MAY reference unversioned pages of any collection. It MAY reference another versioned collection at the line its package depends on, or through that collection's `latest` alias. Every URL it lists MUST resolve.

#### Scenario: A URL from another line fails the build

- **WHEN** a line's artifact lists a URL belonging to another line of a versioned collection
- **THEN** the build fails and names the artifact and the URL

#### Scenario: Unversioned URLs are allowed

- **WHEN** a line's artifact lists an Ecosystem or Resources URL
- **THEN** the check passes

#### Scenario: Another versioned collection is referenced through its alias

- **WHEN** an SDK line's artifact references the CLI, which the SDK does not depend on
- **THEN** it uses the CLI's `latest` alias, and the check passes

#### Scenario: A dependency is referenced at its compatible line

- **WHEN** a CLI line's artifact references the SDK line its package depends on
- **THEN** the check passes

#### Scenario: Artifacts have no dead links

- **WHEN** the artifacts are read to detect leakage
- **THEN** the same pass resolves every URL they list against the published page inventories, with a `latest` alias resolved against the latest line's inventory, because the HTML broken-link step never opens them
