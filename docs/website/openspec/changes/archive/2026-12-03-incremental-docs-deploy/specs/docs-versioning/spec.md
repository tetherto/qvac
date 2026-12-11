## MODIFIED Requirements

### Requirement: The newest published line is the version last released

The latest line SHALL be the version most recently released, and the version being written SHALL live in a development line that the site does not publish. A reader is therefore never served a line for a version that does not exist, and a reader following a version-less or `latest` path always reaches the newest released documentation. Which line is the latest SHALL be declared by the versions file, not by the name of a folder.

#### Scenario: The latest line is the version last released

- **WHEN** `@qvac/sdk` `0.18` is the most recent release
- **THEN** the versions file declares `v0.18` as the latest line, and the version-less paths redirect into it

#### Scenario: The coming release's edits land outside the site

- **WHEN** a page is written for the version being prepared
- **THEN** it is written in the development line, which no URL resolves to

#### Scenario: The latest line is the highest number

- **WHEN** a versioned collection's lines are enumerated
- **THEN** the latest line is the highest-numbered one

#### Scenario: A collection whose package is not released is not changed

- **WHEN** a release moves no version of a tracked package
- **THEN** that collection keeps the lines it has, and its latest line stays the version it already documents

## REMOVED Requirements

### Requirement: The current line is a folder group and the others are version folders

**Reason**: The folder group existed to strip the version segment from the current line's URLs. Every line now keeps its version segment. Which line is the latest is declared by the versions file.

**Migration**: Every line is materialized into a `v<major>.<minor>` folder. The latest line is the first entry of `versions/<software>.json`.
