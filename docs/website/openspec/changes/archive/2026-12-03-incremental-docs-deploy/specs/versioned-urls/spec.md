## ADDED Requirements

### Requirement: Every line carries its version in the URL

Every page of a versioned collection SHALL be published at `/{collection}/v{major}.{minor}/{page}`, the latest line included. The version segment MUST use the `v` prefix and MUST carry only major and minor. A reader or an agent SHALL be able to tell from the address alone which release a page documents, and a URL MUST serve the same release for as long as that line is published.

#### Scenario: The latest line carries its segment

- **WHEN** the JS/TS SDK page of the latest line `v0.25` is requested
- **THEN** it resolves at `/sdk/v0.25/js-ts-sdk/`

#### Scenario: An older line carries its segment

- **WHEN** the JS/TS SDK page of line `v0.18` is requested
- **THEN** it resolves at `/sdk/v0.18/js-ts-sdk/`

#### Scenario: A URL keeps its release

- **WHEN** a newer line is published after `/sdk/v0.25/js-ts-sdk/` was shared
- **THEN** that URL still serves the `v0.25` page

#### Scenario: A segment without the `v` prefix is not a line

- **WHEN** `/sdk/0.18/js-ts-sdk/` is requested
- **THEN** it does not resolve to a page of the `v0.18` line

#### Scenario: A segment carrying a patch or a series suffix is not a line

- **WHEN** `/sdk/v0.18.2/js-ts-sdk/` or `/sdk/v0.18.x/js-ts-sdk/` is requested
- **THEN** neither resolves to a page of the `v0.18` line

### Requirement: Version-less and `latest` paths redirect to the latest line

The version-less paths and the `latest` paths of a versioned collection SHALL answer a temporary redirect to the same page in the latest line. A permanent redirect MUST NOT be used, because the target changes with every release. Every version-less URL the site published before this change MUST keep resolving through this redirect. Where the site itself must point at the newest release without knowing its number, it SHALL emit the `latest` form.

#### Scenario: A version-less URL reaches the latest line

- **WHEN** `/sdk/js-ts-sdk/` is requested and `v0.25` is the latest line
- **THEN** it answers `302` to `/sdk/v0.25/js-ts-sdk/`

#### Scenario: The `latest` form reaches the latest line

- **WHEN** `/sdk/latest/js-ts-sdk/` is requested
- **THEN** it answers `302` to `/sdk/v0.25/js-ts-sdk/`

#### Scenario: The collection root reaches the latest line's index

- **WHEN** `/sdk/` or `/sdk/latest/` is requested
- **THEN** it answers `302` to `/sdk/v0.25/`

#### Scenario: A release moves the aliases, not the pages

- **WHEN** `v0.26` is published
- **THEN** `/sdk/js-ts-sdk/` answers `302` to `/sdk/v0.26/js-ts-sdk/`
- **AND** `/sdk/v0.25/js-ts-sdk/` still answers `200`

#### Scenario: A release retires no URL

- **WHEN** the URL set published before a release is replayed after it
- **THEN** every URL resolves

## MODIFIED Requirements

### Requirement: Version segments are linked in the trailing-slash form the CDN serves

Every page URL is served in its trailing-slash form. The CDN normalizes slash-less paths to it, except when a segment contains a dot, which a version segment always does. The site MUST therefore supply for those paths what the CDN would otherwise do: serve the trailing-slash form, and redirect the slash-less line root to it. Every link and generated URL targeting a line SHALL be emitted in the trailing-slash form directly, rather than relying on a fix-up.

#### Scenario: Generated URLs carry the trailing slash

- **WHEN** the switcher, the sidebar, or a generated surface emits a URL for a line
- **THEN** the URL ends with a slash

#### Scenario: The trailing-slash form is served

- **WHEN** `/sdk/v0.18/` is requested
- **THEN** the line's index is served, without a redirect

#### Scenario: The slash-less form redirects to it

- **WHEN** `/sdk/v0.18` is requested
- **THEN** the site redirects to `/sdk/v0.18/`
- **AND** the request does not end on the slash-less form again

### Requirement: A page is canonical for its own line

The versioned URL a page is served at SHALL be its canonical location, whether or not its line is the latest. A page MUST NOT name a version-less or `latest` URL as canonical, and MUST NOT point at another line.

#### Scenario: The latest line is canonical at its versioned path

- **WHEN** a page of the latest line is rendered
- **THEN** its canonical URL carries that line's version segment

#### Scenario: Another line is canonical for itself

- **WHEN** a page of an older line is rendered
- **THEN** its canonical URL carries that line's version segment

## REMOVED Requirements

### Requirement: The current line is served at the collection's version-less paths

**Reason**: The version-less URL served a different release after every cut, and did not name the release it served. Every line, the latest included, is now served under its version segment.

**Migration**: Replaced by "Every line carries its version in the URL" and "Version-less and `latest` paths redirect to the latest line". Every version-less URL keeps resolving through a `302`.

### Requirement: Other lines carry their version in the URL

**Reason**: Generalized to every line, the latest included.

**Migration**: Replaced by "Every line carries its version in the URL", which keeps this requirement's segment format and scenarios.

### Requirement: A cut changes which line the version-less paths serve, not the paths themselves

**Reason**: The version-less paths no longer serve a line. They redirect to the latest one.

**Migration**: Replaced by "Version-less and `latest` paths redirect to the latest line", which keeps the guarantees that a release retires no URL and that version-less paths reach the newest release.
