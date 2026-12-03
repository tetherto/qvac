## MODIFIED Requirements

### Requirement: A line is published at the release cutoff

A versioned collection SHALL write its coming release into a **development line**: the package's `docs/users/` folder on `main`. The site does not publish it. A line SHALL be published once its release branch exists, by building that line's object from the release branch and merging the pin pull request that points the versions file at it. Publication SHALL change no content folder on `main`. It changes one versions file, and only the line being published and, for a new line, the line it displaces. A line SHALL be published for each collection whose package the release moves, and collections SHALL be publishable independently of one another. Documentation describing an unreleased version MUST land in the development line, and MUST NOT be written into a published one.

The development line SHALL be addressed by a path that does not change from one version to the next. A change written into it before a release branch is cut and merged after it MUST land in the path it was written to, and the next version picks it up.

#### Scenario: Publishing a new minor preserves the outgoing line

- **WHEN** `@qvac/sdk` `0.24` is the latest line and the `0.25` release branch is cut and published
- **THEN** `v0.25` is served under `/sdk/v0.25/` and is what the `latest` and version-less aliases redirect to
- **AND** `v0.24` is still served under `/sdk/v0.24/`, at the same URLs as before
- **AND** the pin pull request changes only the SDK versions file

#### Scenario: A change in flight across a cutoff lands in the next version

- **WHEN** a change is written into the development line before a release branch is cut and merged after it
- **THEN** it lands in the development line on `main`
- **AND** no published line is modified by the merge

#### Scenario: The preserved line keeps what was served

- **WHEN** a line is displaced by a new one
- **THEN** its pages carry the content they carried immediately before the pin merged, and only their statement of being the latest changes

#### Scenario: One collection is published without the others

- **WHEN** a release moves one versioned collection's package and not another's
- **THEN** only that collection's versions file changes

#### Scenario: The development line is not published

- **WHEN** the site is deployed
- **THEN** no page of the development line is rendered and no URL resolves to one

#### Scenario: New-release material does not land in a published line

- **WHEN** a page is written or edited to describe the coming release
- **THEN** the edit lands in the development line

### Requirement: An older line stays editable

A published line SHALL stay correctable at any time. A correction to one of its pages, or a page added to document its release, SHALL be made by a docs-only pull request into the release branch that carries the line's highest patch. A docs-only change MUST NOT publish a package release. The line SHALL then be republished through the same workflow that published it, as a new object and a pin pull request. Several lines needing the same correction SHALL take one pull request and one republication each.

#### Scenario: An older line's page can be corrected

- **WHEN** a page of a published line is corrected on its release branch and the line is republished
- **THEN** the correction is served once the pin pull request merges, with no package release

#### Scenario: An older line can gain a page

- **WHEN** a page is added to a published line on its release branch and the line is republished
- **THEN** it resolves under that line's paths and appears in that line's sidebar and artifacts

#### Scenario: Editing an older line does not touch the latest one

- **WHEN** an older line is republished
- **THEN** the latest line's object and entry are unchanged

### Requirement: A cut adds redirects only for pages the new line drops

Because every line keeps its own versioned URLs, publishing a new line SHALL retire no URL and SHALL need no redirect for a page both lines carry: its version-less and `latest` paths follow the alias into the new line. A page the new line does not carry SHALL keep resolving by redirecting its version-less and `latest` paths to the latest line's index. That is one rule per dropped page, placed before the collection's aliases, and nothing more. Sending the reader to a single known destination is the whole rule: mapping a dropped page onto its older-line counterpart is an improvement to make when a release actually drops pages.

#### Scenario: A carried page needs no redirect

- **WHEN** a page exists in both the older and the latest line
- **THEN** its version-less path reaches it through the collection's alias, with no rule of its own

#### Scenario: A dropped page redirects to the latest line's index

- **WHEN** the new line does not carry a page the previous one served
- **THEN** its version-less and `latest` paths redirect to the latest line's index

#### Scenario: A release adds rules, not code

- **WHEN** the URL set published before a release is replayed after it
- **THEN** every URL still published resolves, and every dropped one resolves through the rule added for it
- **AND** nothing beyond the redirect rules was edited to achieve it

### Requirement: The currency marker follows the cut

Where a page states in its own text that it belongs to the latest line, that statement SHALL be maintained by publication, which is the only event that changes which line is the latest. Publishing a new line MUST rebuild the line it displaces with the marker cleared, and MUST build the new line with the marker naming its own number.

The development line SHALL carry no marker, since it is not published. A generator rendering into it MUST NOT add one, and MUST NOT remove the marker publication sets on the line it publishes.

#### Scenario: The displaced line stops claiming to be the latest

- **WHEN** a line is displaced by a new one
- **THEN** its republished object's pages no longer carry the marker

#### Scenario: The published line carries the marker with its own number

- **WHEN** a new line is published
- **THEN** its pages carry the marker and name the new line

#### Scenario: Regenerating the development line adds no marker

- **WHEN** a page of the development line is regenerated
- **THEN** it carries no marker, and gains one only when the line is published
