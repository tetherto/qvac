## ADDED Requirements

### Requirement: Switching lines loads the target line's own build

Switching lines SHALL navigate to a page served by the target line's own build. The navigation SHALL be an ordinary document load, made through a plain link rather than a client-side router link, so it never attempts and abandons a client-side navigation into another build. The switcher MUST read the line list from the collection's published line index at runtime, rather than embedding it at build time. A page built before a line was published therefore still offers that line.

#### Scenario: An old page offers a newer line

- **WHEN** a page of `v0.23` built before `v0.25` was published is viewed after `v0.25` is published
- **THEN** its switcher offers `v0.25`

#### Scenario: The page does not embed every line's inventory

- **WHEN** a versioned page is built
- **THEN** its output carries no page list of any other line

### Requirement: Navigation within a line stays a client-side navigation

Following a link between two pages of the same line SHALL be a client-side navigation. The document MUST NOT be reloaded. The navbar, the collection bar and the sidebar MUST persist across it, and the sidebar MUST keep its scroll position and expansion state. That MUST hold with the line served through the object store's proxy as it does from a local build.

#### Scenario: A sidebar click does not reload the document

- **WHEN** the reader activates a sidebar entry of the line they are reading
- **THEN** the browser performs a client-side navigation and no full document load occurs

#### Scenario: The sidebar does not move

- **WHEN** the reader activates a sidebar entry
- **THEN** the sidebar keeps its scroll position and expanded folders, and only the page content changes

#### Scenario: Proxied payloads support client-side navigation

- **WHEN** a page of a line served through the proxy prefetches or navigates to another page of that line
- **THEN** its route payloads answer `200` with the content type the router expects, and no fallback to a document load occurs

## MODIFIED Requirements

### Requirement: The equivalent page is resolved by path

Switching lines SHALL land on the page occupying the same path within the target line. Equivalence MUST be positional, so a page that keeps its path across lines is always reachable by switching.

#### Scenario: The same path resolves in the target line

- **WHEN** the reader switches from `/sdk/v0.25/guides/streaming/` to `v0.18`
- **THEN** the destination is `/sdk/v0.18/guides/streaming/`

#### Scenario: Switching back returns to the origin

- **WHEN** the reader switches to another line and back, and the page exists in both
- **THEN** the reader is on the page they started from

## REMOVED Requirements

### Requirement: Switching is a client-side navigation, not a page reload

**Reason**: Each line is served by its own build, with its own assets and build id. A client-side navigation cannot cross builds.

**Migration**: Replaced by "Switching lines loads the target line's own build". The equivalent-page and fallback-to-index behavior is unchanged. It is now resolved from the target line's published page inventory.

### Requirement: Navigation between lines is validated at build time

**Reason**: The switcher no longer embeds its destinations. It resolves them at runtime from the shell's line index and the target line's page inventory, and falls back to the line index when a page is missing, so no destination can be broken at build time.

**Migration**: None. The fallback to the line index is the guarantee the build check used to provide.
