# version-navigation Specification

## Purpose
What a reader is told about the documentation line they are on, and how they move to another. The switcher at the top of the sidebar, what selecting a line does to the rest of the page, how the equivalent page is resolved and what happens when the target line does not have it, the label on the breadcrumb row naming the release a page documents, and the gates that hold both against the built site.
## Requirements
### Requirement: The line switcher sits at the top of the sidebar

Every page of a versioned collection SHALL offer a documentation-line switcher in the sidebar header, below whatever controls that header already carries and above the collection's navigation tree, so it reads as a property of the tree below it rather than of the page. The control MUST be the same one the sidebar already uses to switch collection, configured with the lines instead of the collections, so the two read as one mechanism at two scopes and neither carries styling of its own. It MUST list the collection's published lines and show the active one as its label. A line SHALL be labelled `v<major>.<minor>`, with the current line carrying the ` (latest)` suffix. It SHALL serve the inventory's packages on the same terms, which the inventory capability states. A page that documents no versioned software MUST NOT show it.

#### Scenario: A versioned page offers the switcher

- **WHEN** an SDK page is rendered
- **THEN** the line switcher is the last element of the sidebar header, directly above the navigation tree
- **AND** its label names the line the reader is on

#### Scenario: Narrow viewports order the two switchers

- **WHEN** an SDK page is rendered on a viewport where the collection bar has collapsed into its control
- **THEN** the sidebar header shows the collection control first and the line switcher after it
- **AND** the navigation tree follows both

#### Scenario: The switcher matches the collection control

- **WHEN** the switcher is rendered
- **THEN** it is the sidebar's collection control rendered over the lines
- **AND** no styling, navigation, or active-state logic is written for the switcher alone

#### Scenario: The switcher lists the collection's lines

- **WHEN** the switcher is opened on an SDK page and `v0.19` is the current line
- **THEN** it lists `v0.19 (latest)` and `v0.18`
- **AND** exactly one entry carries the suffix

#### Scenario: The trigger carries the same label

- **WHEN** the reader is on a page of the current line
- **THEN** the switcher's trigger reads `v0.19 (latest)`

#### Scenario: The suffix follows the cut

- **WHEN** a cut makes another line current
- **THEN** the suffix moves to it, and no other entry carries one

#### Scenario: Unversioned pages have no switcher

- **WHEN** an Ecosystem page outside the inventory, or a Resources page, is rendered
- **THEN** no line switcher appears above the navigation tree

#### Scenario: The switcher ships no per-page data to the browser

- **WHEN** the switcher is rendered
- **THEN** the only version data it carries is the published lines of each versioned collection and the versions of each inventory package
- **AND** the destination of a selection is derived from the current path rather than from a per-page table

### Requirement: Selecting a line switches the whole context

Selecting a line SHALL move the reader into that line entirely. The page, the sidebar, the canonical URL, the Markdown URL, and the retrieval scope MUST all belong to the selected line after the switch, and no surface may keep serving the previous one.

#### Scenario: Switching moves every surface

- **WHEN** the reader switches from `v0.19` to `v0.18`
- **THEN** the page, sidebar, canonical URL, Markdown URL, and retrieval scope are all `v0.18`

#### Scenario: Switching does not cross collections

- **WHEN** the reader switches lines on an SDK page
- **THEN** the destination is an SDK page

### Requirement: The equivalent page is resolved by path

Switching lines SHALL land on the page occupying the same path within the target line. Equivalence MUST be positional, so a page that keeps its path across lines is always reachable by switching.

#### Scenario: The same path resolves in the target line

- **WHEN** the reader switches from `/sdk/v0.25/guides/streaming/` to `v0.18`
- **THEN** the destination is `/sdk/v0.18/guides/streaming/`

#### Scenario: Switching back returns to the origin

- **WHEN** the reader switches to another line and back, and the page exists in both
- **THEN** the reader is on the page they started from

### Requirement: A page absent from the target line falls back to its index

When the path does not exist in the target line, the switcher SHALL land on that line's index. It MUST NOT 404, and MUST NOT stay on the current page. The index is served as itself, with no notice about the page that was asked for.

#### Scenario: A missing page lands on the line index

- **WHEN** the reader switches to `v0.18` from a page that line does not contain
- **THEN** the destination is the index of the SDK `v0.18` line

#### Scenario: The index is served unchanged

- **WHEN** the fallback is taken
- **THEN** the destination is the ordinary line index, with no message about the requested page

### Requirement: A versioned page labels its release on the breadcrumb row

Every page of a versioned collection SHALL carry a label naming the documentation line it belongs to. The label MUST sit on the breadcrumb row, aligned to its right edge, and MUST read the line's version and nothing else — the collection is named to its left by the trail, and by the collection bar and the sidebar where there is no trail.

The label SHALL be shown only at the viewports where the sidebar is not rendered. Where the sidebar is rendered, the switcher at its top already names the line, and the label would state the same release twice on one screen. The viewports at which this applies MUST be the sidebar's own, taken from the sidebar rather than declared again for the label, so the two cannot come to disagree about where the switcher is.

The label MUST remain in the page's markup at every viewport, hidden rather than omitted. A statically exported page cannot know the viewport it will be read at, and the label's text is what keeps the release in the page's text for anything that reads the page as text.

The label MUST appear on a page of a versioned collection that renders no trail, which is every collection index and every line index. On such a page the row holds the label alone, and the row is shown only where the label is.

#### Scenario: A page inside a documentation line is labelled

- **WHEN** a page of a versioned collection is rendered at a viewport with no sidebar
- **THEN** the right of its breadcrumb row names that page's documentation line

#### Scenario: The switcher's viewports carry no label

- **WHEN** a page of a versioned collection is rendered at a viewport where the sidebar is shown
- **THEN** the label is not displayed, and the line is named by the switcher alone

#### Scenario: The label is in the page whether or not it is shown

- **WHEN** a versioned page's markup is read
- **THEN** it carries the label and its standing, at every viewport

#### Scenario: A versioned index with no trail is still labelled

- **WHEN** a collection index or a line index of a versioned collection is rendered at a viewport with no sidebar
- **THEN** the row holds the label with no trail beside it

#### Scenario: A row holding only a hidden label is not shown

- **WHEN** a collection index or a line index is rendered at a viewport where the sidebar is shown
- **THEN** no row appears above its heading

#### Scenario: An unversioned collection carries no label

- **WHEN** a page of a collection that publishes no documentation lines is rendered
- **THEN** it carries no label, and no row is rendered where it would have no trail either

#### Scenario: An inventory page carries no label

- **WHEN** a page cataloguing a release of an inventory package is rendered
- **THEN** it carries no label, because it catalogues a release rather than documenting a line

### Requirement: The label says whether the release is the current one

The label SHALL distinguish the current documentation line from every past one. The current line MUST be emphasised in the brand colour and every past line MUST be drawn neutrally, so a reader on outdated documentation is told so without reading.

Because colour alone cannot carry that meaning, the label's accessible name MUST state it in words. The version number alone does not say whether it is current, so a reader who cannot distinguish the two treatments MUST be given the standing as text.

#### Scenario: The current line is emphasised

- **WHEN** a page of the line served at the collection's version-less paths is rendered
- **THEN** its label is drawn in the brand colour

#### Scenario: A past line is neutral

- **WHEN** a page of a line other than the current one is rendered
- **THEN** its label is drawn neutrally, in the treatment shared by every past line

#### Scenario: The standing is available as text

- **WHEN** a label is read by assistive technology, or by anything that keeps only the page's text
- **THEN** it states in words whether the release is the current one

### Requirement: The label is a statement, not a control

The label SHALL offer no navigation. It MUST NOT be a link or a button. Changing line remains the switcher's job alone, so that one control answers "how do I change version" and the reader is never offered a second one that behaves differently.

#### Scenario: The label cannot be followed

- **WHEN** a labelled page is rendered
- **THEN** its label carries no link and no control

#### Scenario: Changing line stays with the switcher

- **WHEN** a reader on a past line wants the current release
- **THEN** the switcher is what takes them there, including from a page that line does not have

### Requirement: The breadcrumb row is asserted against the built pages

The row SHALL be checked against the rendered HTML, as one check covering both what it holds: a gate that located the row by its own rule for each would eventually disagree with the other about which element the row is.

The check MUST cover which pages carry a label, which carry none, that the label names the page's own line, that the current line and a past one are drawn differently, and that the standing is present as text. It MUST also assert that no versioned page's Markdown carries an injected statement of its release.

The check SHALL derive the viewports the label is hidden at from the sidebar in the same built page, and MUST require the label to be hidden at exactly those and shown at every other. The coupling MUST NOT be expressed as a constant the check carries, because the sidebar's breakpoint belongs to the documentation framework: a framework change to it would otherwise leave the label wrong on one band of viewports with nothing failing.

#### Scenario: A label naming the wrong line fails

- **WHEN** a built page's label names a line other than the page's own
- **THEN** the check fails and names the page

#### Scenario: A label on an unversioned page fails

- **WHEN** a built page of a collection publishing no lines carries a label
- **THEN** the check fails and names the page

#### Scenario: A reinjected sentence fails

- **WHEN** a built page's Markdown states its release in its prose
- **THEN** the check fails and names the page

#### Scenario: A sidebar that moves its breakpoint fails

- **WHEN** the built sidebar is hidden at a different set of viewports than the label is shown at
- **THEN** the check fails and names both, rather than passing on a breakpoint it no longer matches

#### Scenario: A label shown beside the switcher fails

- **WHEN** a built label carries no condition hiding it where the sidebar is rendered
- **THEN** the check fails and names the page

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

