---
name: qv-sdk-release-highlights
description: Drafts the Slack announcement for a published SDK release train, a short header post with the release links and a threaded Highlights reply grouped by package, from the release's changelog files. Use after a train has published to npm, when asked for release highlights, the release Slack post, or /qv-sdk-release-highlights.
---

# SDK release highlights

Draft the Slack post that announces an SDK train release. The output is two
paste-ready blocks: a header post with links, and a Highlights reply for its
thread. The skill drafts only. It never posts to Slack or edits a GitHub release.

## Inputs

- The train and version, for example `sdk` 0.28.0. Packages and their versions
  come from the train's release PR or `.github/release-trains.json` and each
  package's `package.json` on the release branch.

## Sources

Write the highlights from the release's own notes, never from PR descriptions or
`git log`. The notes are already audited against the published version, and PR
text describes a change at merge time, not what ships.

For each package in the train, read on the release branch:

- `changelog/<version>/CHANGELOG_LLM.md`, the main source
- `changelog/<version>/breaking.md` for the Breaking section
- `changelog/<version>/models.md` for model additions

The package directories are in `scripts/sdk/package-paths.cjs`.

## Preflight

Stop and report instead of drafting around a gap:

1. Every package in the train is on npm at its release version
   (`npm view <pkg>@<version> version`).
2. The GitHub release `<train tag>` exists (`gh release view sdk-v<version>
   --repo tetherto/qvac`).
3. The changelog links resolve. They point at `main`, so the backmerge must be
   merged. Until it is, link the release branch instead and say so.
4. For each client (Python, Kotlin, Swift), check it actually published at this
   version before giving it a section. A client still publishing gets a line
   saying so, or is held.

## Header post

```text
:qvac: SDK <version> :rocket: Public release
:package: NPM: https://www.npmjs.com/package/@qvac/sdk/v/<version>
:technologist: Github release: https://github.com/tetherto/qvac/releases/tag/sdk-v<version>
:page_facing_up: Full Changelog: https://github.com/tetherto/qvac/blob/main/packages/sdk/changelog/<version>/CHANGELOG.md
:warning: Breaking Changes See full migration guide: https://github.com/tetherto/qvac/blob/main/packages/sdk/changelog/<version>/breaking.md

Thanks to everyone on QVAC team :green_heart: :qvac: :green_heart:
```

Drop the Breaking Changes line when the release has no `breaking.md`.

## Highlights reply

Sections, in this order. Leave out a section with nothing to say.

| Section | Covers |
| --- | --- |
| `:sparkles: New` | SDK and engine features, new models, the fabric addon set |
| `:hammer_and_wrench: SDK tools <version> and CLI <version>` | `qvac-sdk` and `qvac` commands, server routes and options |
| `:apple: Swift` | the Swift client |
| `:snake: Python` | the Python client |
| `:iphone: Kotlin` | the Kotlin client |
| `:electric_plug: Plugins` | AI SDK provider, OpenCode and OpenClaw, one bullet each with its version |
| `:warning: Breaking` | what a user must change to upgrade, including addon pins and server ranges |

Writing rules:

- One bullet per change, one line, starting with what the user gets. Name the
  API, option or command in it. No PR numbers, ticket ids or people.
- Lead `:sparkles: New` with the changes most users will notice. Group small
  related items into one bullet rather than listing each.
- A client section lists only what changed in that client, not the SDK features
  it inherits.
- A plugin bullet names the package and version, then its user-facing change. A
  plugin with only a dependency move gets "moves to <dependency> <version>".
- Breaking bullets say what to do, not only what changed.
- Use Slack formatting: `•` bullets, plain text, no Markdown headings or tables.

## Before handing over

- Look up every constant, export, option and command the post names in the
  release commit's tree. Remove or fix any that are not there.
- Check each version in the post against npm.
- Check each link resolves.

Hand back both blocks, followed by a short list of anything held or unverified.
For the shape of a finished post, see [references/example.md](references/example.md).
