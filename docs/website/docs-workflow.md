# Docs Workflow

How the documentation site works: architecture, local development, CI, deployment, and troubleshooting.

For general contribution guidelines (PR labels, changelog format), see the [root CONTRIBUTING.md](../../CONTRIBUTING.md).

---

## Table of Contents

- [Overview](#overview)
- [Prerequisites](#prerequisites)
- [Local Development](#local-development)
  - [Quick Start](#quick-start)
  - [Building the references](#building-the-references)
  - [Where generated pages land](#where-generated-pages-land)
  - [Previewing the development line](#previewing-the-development-line)
  - [Full Generation (Orchestrated)](#full-generation-orchestrated)
- [Versioning](#versioning)
- [Branch Strategy and Deployment](#branch-strategy-and-deployment)
  - [Branch Strategy](#branch-strategy)
  - [Builder configuration](#builder-configuration)
  - [Staging (automatic)](#staging-automatic)
  - [Production (manual promotion)](#production-manual-promotion)
- [CI Workflows](#ci-workflows)
  - [PR Checks](#1-docs-website-pr-checks)
  - [Docs Pin Update](#2-docs-pin-update)
  - [The release guard and the publish workflows](#3-the-release-guard-and-the-publish-workflows)
  - [Promote docs to production (manual)](#4-promote-docs-to-production-manual)
- [Script Reference](#script-reference)
- [Release-Notes Overrides (dormant)](#release-notes-overrides-dormant)
- [Troubleshooting](#troubleshooting)

---

## Overview

The docs site lives in `docs/website/`. It is a fully static site (Next.js `output: 'export'`) served via CDN by the hosting provider. GitHub stores only the source code -- the hosting provider watches repo branches, runs the build (SSG), and deploys automatically. GitHub Actions never builds or deploys the site; it handles validation, gating, and a manual **promotion** workflow that advances the `docs-production` pointer (it moves the branch, the hosting provider does the deploy).

| Component | Details |
|-----------|---------|
| Framework | Next.js 15 (App Router) + React 19 |
| Docs framework | Fumadocs (`fumadocs-core`, `fumadocs-mdx`, `fumadocs-ui`) |
| Styling | Tailwind CSS |
| Content | MDX files in `docs/website/content/docs/` |
| API and CLI references | Generated from the source of each package (`docs/website/scripts/surface/`, `docs/website/scripts/reference/`) |
| Build output | `docs/website/dist/` (static HTML/CSS/JS) |
| Hosting | Static site CDN (hosting provider runs the build and serves the output) |

Content falls into two categories:

| Category | Path | Committed? |
|---|---|---|
| Manual content (guides, tutorials, addons) | one collection folder per top level: `content/docs/ecosystem/`, `content/docs/sdk/`, `content/docs/resources/` | Yes |
| The line being written, per versioned collection | the software's `packages/<pkg>/docs/users/` | Yes, but not served in production |
| API and CLI references (generated) | the folders `api` and `cli` of each line, written when the line is materialized | No |

The API reference is **generated from the source of the package**, in every language that it has. A package has one when its versions file declares an entry of `surface` with the interface `api`, and its pages have a `pageType`. A line from before that keeps the page it was published with.

The CLI reference is made in the same way, for the interface `cli`: one page for each top-level command, with its subcommands. Its texts are the descriptions in the code of the commands, which `--help` shows too, so no page has a table of options. Each interface has its model in `docs/website/scripts/reference/interfaces.ts`. When another package runs the commands, `forwards` in its versions file gives the main form of each one.

**The site publishes no release-notes pages.** Each line's sidebar carries a `Release Notes` entry that links out to that minor's GitHub release, which is where the changelog already lives. The release notes a release authors (`qv-sdk-changelog`) therefore reach readers through GitHub, and a patch release touches `docs/website` not at all.

### How the Pipeline Works

The pipeline has two steps. The same source always gives the same files, and no
step uses AI.

```
Source of the package, one adapter for each language
  │
  ▼
npm run docs:surface     ──►  .surface/<package>/<entry>.json
  │
  ▼
docs:materialize         ──►  the pages, in content/docs/<collection>/<line>/<interface>/
                              the Markdown for AI agents, in .lines/<collection>/<line>/.reference/<interface>/
```

The sizes that decide when a file is split are in the contract, in
`contract/page-types/api-reference.yaml`. To add a language, add its surface
adapter (`scripts/surface/adapters/`) and its signature writer
(`scripts/reference/languages/`). To add an interface, add its model. To add a package, declare its `surface`.

Release notes are not rendered into the site at all: `reference/meta.json`
declares the sidebar entry as an external link to the GitHub release of the
minor. The materializer makes it name the version of each published line.

---

## Prerequisites

- [Bun](https://bun.sh/) (scripts use `bun` for `.env` loading and TypeScript execution)
- [Node.js](https://nodejs.org/) (for `npm run dev` / `npm run build`)
- Access to the SDK package source (`packages/sdk` in the monorepo, or a standalone clone)

---

## Local Development

### Quick Start

```bash
cd docs/website
npm install
cp .env.example .env
npm run dev                 # http://localhost:3000
```

Without the surface of a package, the preview loads and its reference page says how to build it.

### Building the references

```bash
npm run docs:surface -- --package <package>     # reads the source
npm run docs:reference -- --package <package>   # writes the files for agents and a report
```

The first command needs the dependencies of the package, and the tools of the
languages that it has. After it, `npm run dev` shows the reference at
`/<collection>/preview/api`, or `/preview/cli`. The report, in
`.reference/<package>/<interface>/report.txt`,
lists what has no description, what has no equal in the other languages, and the
files that are over the limit of size. None of them stops the command.

The checks of a pull request build the preview with no surface. Each link to a
generated page then leads to the page that says how to build it. The workflow
`docs-surface.yml` builds the website with the references, and checks the links.

### Previewing the development line

The line being written lives in each software's package, at
`packages/<package>/docs/users/`, and is not published.
`npm run dev` (`scripts/dev.ts`) materializes it with `--include-dev`, at
`/<collection>/preview/`, and keeps watching each product's declared paths:
an edit to a page or an example materializes the preview again, so it reaches
the browser without a restart. The folder is written by the materializer and
ignores itself in git; a symbolic link at that path is refused.

## Versioning

Versioning is a property of a collection. A **versioned collection** — one per
product, today the SDK and the CLI — publishes one **documentation line** per
minor release. The unversioned collections, Ecosystem and Resources, publish one
copy of everything.

Each product declares its lines in `versions/<software>.json` (see the README,
"Documentation lines and versions files"). The first line is current and
answers the version-less paths; every other line carries its version in the
URL. A **pinned** line is materialized from the release commit it names into
`content/docs/<collection>/<folder>/` before the build; an **in-place** line is
one published before the migration, still served from that folder until it is
retired.

- **Line name**: `vX.Y`. A line represents every patch in its range, so a line
  is never named for a patch.
- **Currency**: the order of `lines`. Promoting a line is putting it first.
- **Retirement**: a line stays published until the team stops supporting its
  version; retiring it is moving it to `retired`, and its addresses redirect to
  the current line. A line held in place also needs its folder deleted under
  `content/docs/`; the materializer removes only a pinned line's.
- **Everything else is derived**: the switcher, the sidebars, the canonical
  URLs, the agent artifacts, `versions.json`, the sitemap, the retrieval
  metadata, and the line redirect rules.

A release publishes its line by pinning the release commit — a minor adds a
line, a patch moves its minor's pin. A correction to a released line is a
documentation-only pull request into that line's release branch, then moving
the pin to the merged commit.

### Retired tooling

The patch-series scheme — where a version was a `vX.Y.x.mdx` sibling of the API
summary rather than a folder — had orchestrators that froze the outgoing series
and regenerated the manifest from disk. They are kept on disk for reference and
**refuse to run**, because the manifest is now hand-edited and a cut is a
content change:

- `scripts/release-version.ts` and its `release-version-minor.ts` /
  `release-version-patch.ts` modules
- `scripts/update-versions-list.ts`

Nothing calls them. Running one prints what to do instead.

A second set is dormant rather than retired: the release-notes page generator
and everything feeding it. The site stopped publishing those pages — each
line's sidebar links its minor's GitHub release instead — so these have no
caller, but nothing about them is wrong and the page model may come back. Each
carries a note at the top saying so. Do not call them:

- `scripts/generate-release-notes.ts`
- `scripts/lib/changelog-parser.ts`
- `scripts/release-notes/release-notes-page.njk` and
  `release-notes-patch-section.njk`
- `release-notes-overrides/`

The SDK and the CLI publish a line by pinning its release commit in their
versions file; its references are generated from the source of that commit.

---

## Branch Strategy and Deployment

### Branch Strategy

```
main = staging              docs-production = production
──────────────              ────────────────────────────

New commit on main          Manual workflow: fast-forward
      │                     docs-production to main (ff-only)
      ▼                              │
Hosting provider builds              ▼
& deploys to staging        Hosting provider builds
                            & deploys to production
```

- **`main`** is the staging environment. The hosting provider watches this branch; any new commit triggers a build and deploy to the staging site.
- **`docs-production`** is the production environment. The hosting provider watches this branch; any new commit triggers a build and deploy to the production site.
- `docs-production` is **not a development branch**: it is a delayed production pointer that only ever advances to a commit that already exists on `main`. It receives commits **only** through the manual promotion workflow (never a PR, squash-merge, cherry-pick, or direct push).

The two branches show different versions, and that is the point:

| Branch | Shows | Sits at |
|---|---|---|
| `main` (staging) | every line published so far | the tip of `main` |
| `docs-production` (production) | the same, as of the last promotion | a commit already on `main` |

Between two releases the two branches show the same **set of lines**. The
sprint's feature documentation goes into each package's documentation root,
the unreleased line, which neither branch builds, so merging it changes
nothing a reader can see.

That is a statement about which versions are published, and about nothing else.
**Production is always promoted to one named commit, never to whatever `main`
points at.** The commit is the tree the operator verified on staging, and
anything merged after it is unverified: a dependency bump, a component change,
a bad MDX edit anywhere in the site can break the build or the pages without
touching a line folder at all. Promoting the tip would publish that, and the
fast-forward semantics would not notice — they protect the branch's history,
not the content.

Either way production is a fast-forward of a reviewed, already-on-`main`
commit, so the two branches never diverge historically.

### Builder configuration

The build runs in two phases, and each sizes its own parallelism from the core count the builder reports — the host's, not the container's share. On a 16-core builder that means more than 12 GB, and a smaller builder is killed by the kernel partway through `Creating an optimized production build`. It prints no error, because the overrun is Turbopack's native memory rather than a V8 heap it could abort on.

Three build-time environment variables cap both phases and bring the whole build under 5 GB. Set them on every builder that runs `next build`; they must be real environment variables, since Next and Turbopack read them at startup, before any `.env` file:

- `TURBO_TASKS_AVAILABLE_PARALLELISM=1` — threads Turbopack compiles with. This is the one that governs the peak.
- `CIRCLE_NODE_TOTAL=2` — static generation workers, as `value - 1`.
- `NODE_OPTIONS=--max-old-space-size=2048` — V8 heap ceiling per Node process, for the generation phase only.

Measured on this tree, with the full `npm run build` chain and a cold cache: the default parallelism dies at 8 GB, `4` fits in 8 GB, `2` in 6 GB, `1` in 5 GB, and nothing fits in 4 GB. The cost of `1` is compile time, roughly three minutes instead of forty seconds.

Raising `NODE_OPTIONS` does not help and tends to hurt: it is a ceiling, not a reservation, so a larger value only lets each process grow further before collecting, and the kernel kills it.

`TURBO_TASKS_AVAILABLE_PARALLELISM=1` is the last notch of that dial. The requirement grows with the content — every retained documentation line is a full copy of a content tree — so once growth outgrows 5 GB the answer has to come from fewer retained lines or a larger builder. Re-measure after each cut.

### Staging (automatic)

```
During the sprint: feature PRs document packages/<pkg>/docs/users/ on main
    │                 (not built — preview it locally with `npm run dev`)
    ▼
At the release PR: the pin PR declares the line, pinned to the release branch
    │
    ▼
Hosting provider detects each new commit on main and rebuilds staging
```

Staging shows every line published so far, which between releases is the same
set production shows. The version under development is deliberately not among
them: its prose is reviewed in the PR that writes it, and previewed locally
with the link described under [Previewing the development
line](#previewing-the-development-line). Every push to `main` triggers the
hosting provider's build the same way — there is no documentation release
workflow and release PRs carry no documentation at all.

### Production (manual promotion)

```
Staging is verified and ready
    │
    ▼
Manually run the "Promote docs to production" workflow (workflow_dispatch)
    │
    ▼
Workflow fast-forwards docs-production to origin/main (--ff-only)
    │  (fails if docs-production has diverged from main)
    ▼
Push to docs-production
    │
    ▼
Hosting provider detects new commit on docs-production
    │
    ▼
Hosting provider builds the static site and deploys to production
```

Production is promoted by manually running the **Promote docs to
production** workflow (`.github/workflows/promote-docs-production.yml`),
never by merging a PR into `docs-production`. The workflow advances
`docs-production` to the commit you name using **fast-forward-only**
semantics: if the branches have diverged it fails instead of creating a
merge commit, so `docs-production` stays a pure pointer into `main`'s history.

**Which commit:** one you verified on staging, named explicitly. At a release
that is the merge commit of the pin PR, promoted once the version it
publishes is on npm. For a correction it is the merge commit of the PR that
moves its pin. Never `main`'s tip as a shorthand for either: the input
exists so the promoted tree is the one inspected, not the one that happens to
be on `main` when the environment approval lands, which may be several merges
later.

The commit also must not be at or after the next release's pin PR while that version has
not shipped — that would publish a line for packages nobody can install. The
workflow rejects a commit that is not contained in `main`, so only reviewed,
merged work can be promoted, and its preflight prints the content diff this
promotion publishes so you read the prose before approving it.

The person promoting is responsible for confirming staging is healthy and
that the docs PR Checks have passed on `main` before running the workflow.
Promotion is fully manual on purpose — the workflow never runs
automatically on a merge to `main`, and the timing (waiting for the npm
publish to go out) is a human decision.

> **Why fast-forward-only?** If `docs-production` ever received squash
> merges, cherry-picks, or direct commits, Git would create commits that
> don't exist on `main`, making the branch historically divergent even
> when the file contents match. Once that happens, future promotions can
> no longer fast-forward and require manual repair. Keeping promotion
> `--ff-only` guarantees `docs-production` is always a commit already
> reviewed and present on `main`.

---

## CI Workflows

Four GitHub Actions workflows touch the docs. None of them builds or deploys
the site for hosting; the hosting provider does that on branch pushes.

### 1. Docs Website PR Checks

**File:** `.github/workflows/docs-website-pr-checks.yml`

**Triggers:** pull requests into `main`, a `docs/**` branch (one of a line of
stacked pull requests) or a `release-*` branch that change
`docs/website/**`, a package's `docs/users/**`, or a package's `examples/**`;
or manual dispatch.

**Build.** A pull request into `main` builds its own tree with
`DOCS_MATERIALIZE_FLAGS=--include-dev`, so every product's unreleased line
renders as `preview` and the package documentation the pull request changes
is built, not only read. A pull request into a release branch corrects a
released line: the job checks out `main`'s site, puts the pull request beside
it under `pr/`, and builds with `--override <software>@<line>=pr` for each
line the branch releases that `main` pins (`scripts/release-preview-flags.ts`).
A line `main` does not pin yet, or still holds in place, is reported and not
previewed. The Vitest suite runs after the build, then the TSDoc completeness
audit, in warning mode, once the SDK's dependencies install.

**Docs contract.** Runs `npm run docs:contract` over the packages'
documentation in the working tree and annotates what does not meet
`docs/website/contract/`; the job summary has the complete list. It fails only
when a rule of level `error` is broken, or when the contract, a versions file
or a page cannot be read. It does not run on pull requests into `release-*`.

**Lines held in place.** Warns, never fails, on edits to a line still held in
place under `content/docs/<collection>/`: each is a released version, and a
feature's documentation belongs in its package. The job goes once no versions
file holds a line in place.

None of these jobs is a required check.

### 2. Docs Pin Update

**File:** `.github/workflows/docs-pin-update.yml`

**Triggers:** a push to a `release-*` branch that changes
`packages/*/package.json` (the merge of the release PR, which bumps the
versions), `packages/*/docs/users/**` or `packages/*/examples/**` (the paths
versions files declare); or manual dispatch with the branch name.

**What it does:** runs `scripts/update-pins.ts` from `main` against the
branch head, for the packages the branch releases — its name's package, or
every package of a release train. The versions are read from the branch,
which carries the release's own once its release PR has merged; the pin is
the branch head, the commit the packages publish from. A release PR that is
never merged opens no pin PR. A version that is not the
one the branch releases never moves a line pinned to another branch, so a
branch read before its bump cannot take over the previous line. A
`release-<package>-x.y.z` branch releases the `x.y.z` its name gives, which
also covers a version prepared on `main` before the cut; a train branch names
only its anchor's version, so there the version must differ from the one at
the branch's fork point from `main`. A new minor's line is declared, pinned to
the branch head; an existing line's pin moves to a later patch branch, or to
a documentation change on the same branch; a line still held in place is
reported and left alone. When anything moved, it opens or updates one pull
request on `main`, from `docs/pin-<branch>`, whose body lists every move.

When the new line is the newest and the line before it is still held in
place, the run renames that line's folder from `(vX.Y)` to `vX.Y` and drops
the `(latest)` marker from its titles, in the same pull request: the manifest
no longer calls it current, so the build expects the plain folder.

Before it opens the pull request, the run builds `main`'s site with the new
pins (`bun run build`, with the builder caps), so a pin whose commit does not
materialize or render opens no pull request. It then pushes one tag per pinned
line, `docs/<package>-<line>-<sha12>` (`pinTag` in `update-pins.ts`): the
materializer fetches a line by its SHA, and GitHub serves only commits a ref
still reaches, so the tag keeps the commit fetchable after branch retention
deletes its release branch.

The run's `GITHUB_TOKEN` pushes the tags and the pin branch. The pull request
is opened as the docs pin GitHub App, whose credentials are the
`QVAC_DOCS_PIN_APP_CLIENT_ID` and `QVAC_DOCS_PIN_APP_PRIVATE_KEY` secrets; the
App needs only pull requests write (and metadata read), no contents. Opened by
the App, the pull request starts its own checks. A later run that updates an
open pin PR has the App close and reopen it, since the push is
`GITHUB_TOKEN`'s and starts no checks. Merge it once the documentation
engineer and the other required reviewers approve. Without those secrets the
run falls back to `GITHUB_TOKEN`: the pull request then starts no
pull-request workflow, so close and reopen it to start its checks.
Production waits for the promotion.

### 3. The release guard and the publish workflows

A documentation-only change — every path under `packages/*/docs/users/`, as
`.github/scripts/lib/docs-only.mjs` classifies it — moves no version.
The `release-guard` job of `sdk-checks.yml` exempts such a pull request from
the version-bump and changelog checks, and the publish workflows ignore
`packages/*/docs/users/**` in their push triggers, so merging one publishes no
package. `.nxignore` keeps those paths out of nx's project graph, so such a
pull request selects no package and runs none of their checks. It reaches the
site through the pin update.

### 4. Promote docs to production (manual)

**File:** `.github/workflows/promote-docs-production.yml`

**Triggers:** Manual `workflow_dispatch` only. It never runs automatically on a merge to `main`.

**Input:** the commit to promote, named explicitly and required — the pin pull request's merge commit once the version is on npm, or a correction's own merge commit. It is the tree you verified on staging, which is the whole reason the input exists.

**What it does:**
- Validates the requested commit in an ungated job that cannot push: it must exist, be contained in `main`, and be strictly ahead of `docs-production`
- Prints a step summary with the commits being promoted and **the documentation content diff this promotion publishes**, so the prose going public is read before the approval
- Waits for the `docs-production` environment approval
- Fast-forwards and pushes `docs-production` as the promotion GitHub App, the only identity the branch's ruleset lets push, which the hosting provider picks up to deploy production

**Fails when:** the commit is unknown, is not on `main`, is behind `docs-production` (a silent rollback), or the branches have diverged. Each is intentional — divergence must be repaired deliberately, not resolved by an automatic merge commit. The workflow never opens a PR and never creates a new commit on `docs-production`.

**Purpose:** Give the docs owner a single, deliberate button to publish the version that shipped, reviewed content and all, without ever letting `docs-production` drift from `main`'s history.

---

## Script Reference

All scripts live in `docs/website/scripts/` and are designed to run with Bun.

| Script | npm alias | Description |
|---|---|---|
| `release-version.ts` | -- | **Retired**, kept for reference. Was the release dispatcher forwarding to the minor or patch orchestrator. |
| `release-version-minor.ts` | -- | **Retired**, kept for reference. Was the minor (X.Y.0) orchestrator: freeze outgoing series → generate new latest → refresh `versions.ts`. |
| `release-version-patch.ts` | -- | **Retired**, kept for reference. Was the patch (X.Y.Z, Z>=1) orchestrator, inserting `## v<X.Y.Z>` after the existing minor block. |
| `build-surface.ts` | `docs:surface` | Reads the public surface of a package from its source, one file for each entry, into `.surface/` |
| `build-reference.ts` | `docs:reference` | Writes the references of a package for AI agents, and a report, into `.reference/` |
| `write-line-redirects.ts` | -- | After `next build`: expands the documentation-line markers of `out/_redirects`, and keeps the rules that are true for the pages of this build |
| `materialize-lines.ts` | `docs:materialize` | Materializes every pinned line from its commit, with its references; `--override`, `--include-dev`, `--surfaces`, and the same flags from `DOCS_MATERIALIZE_FLAGS` |
| `port-unpublished.ts` | `docs:port-unpublished` | Applies edits made to the former `content/_unpublished/{sdk,cli,rag}/next/` between two commits onto `packages/{sdk,cli,rag}/docs/users/`, with a three-way merge: `npm run docs:port-unpublished -- <merge base> <incoming tip>`, both commits still holding the old folders. A range whose end no longer holds them includes the migration and is refused. |
| `update-pins.ts` | -- | Pins the lines a release branch publishes in their versions files; run by `docs-pin-update.yml` |
| `release-preview-flags.ts` | -- | The `--override` flags that preview a pull request into a release branch; run by the PR checks |
| `generate-release-notes.ts` | `docs:generate-release-notes` | **Dormant**, kept on disk. Rendered a release-notes page of the SDK's newest line; the site publishes no such page any more. Do not call it. |
| `update-versions-list.ts` | -- | **Retired**, kept for reference. Rebuilt `src/lib/versions.ts` from the series siblings on disk; that module now reads `versions/*.json`. |
| `create-version-bundle.ts` | -- | **Retired**, kept for reference. Copied the current `index.mdx` of each versioned section to `v<X.Y>.x.mdx`. |
| `lib/release-shared.ts` | -- | Shared helpers for the generators: version parsing, the manifest reader, `developmentLineDir`, and `referenceDirFor` / `releaseNotesPageFor`, which resolve the development line's reference folder and refuse a version that has already shipped |
| `lib/changelog-parser.ts` | -- | **Dormant**, kept on disk. Changelog parsing for the release-notes page generator, its only caller. |
| `lib/link-validator.ts` | -- | Internal link extraction + resolution, for the docs tree and for the development line the build never renders (used by the link-integrity test) |

> AI-assisted authoring (drafting descriptions or examples) happens
> locally via agent skills — never inside this pipeline. Output of
> every script in this table is deterministic.

---

## Release-Notes Overrides (dormant)

`release-notes-overrides/<version>.md` injected extra `## Heading` sections at
the top of a generated release-notes page. The site publishes no release-notes
pages any more, so nothing reads this directory. It is kept on disk with its
existing files, because the page model may come back.

A highlight, migration guide, or breaking-change callout now belongs in the
version's `CHANGELOG_LLM.md`, which is the body of its GitHub release.

---

## Troubleshooting

### The API reference cannot be built

```
sdk v0.29: the API reference cannot be built, because there is no .surface/sdk/python.json. Run: npm run docs:surface -- --package sdk
```

**Cause:** the surface of a published line was not built. A published line never goes out without its reference.

**Fix:** build the surface from the commit of the line, then pass its folder with `--surfaces <folder>`. In a preview, the page says the same and the build goes on.

### Version not found after generation

```
Version vX.Y.Z was not found
```

**Cause:** a version is recorded but its MDX file doesn't exist on disk. Only reachable through the retired release tooling; the equivalent failure today is `tests/line-structure.test.ts` reporting a declared version whose folder is missing.

**Fix:** For an in-place version declared in `versions/<software>.json`, create the folder the entry names, or drop the entry. The two must agree.

### Build stops with no error and no log

**Symptom:** the builder's output ends partway through `Creating an optimized production build` and nothing follows — no stack trace, no `JavaScript heap out of memory`, no failing step. The exit status is 137 or 143.

**Cause:** the kernel's OOM killer, not a build error. Compilation exceeded the builder's RAM. Because Turbopack allocates outside V8's heap, the process is killed rather than aborting with a message, which is why there is nothing to read.

**Fix:** set `TURBO_TASKS_AVAILABLE_PARALLELISM=1` on the builder, which caps the phase that overran. See [Builder configuration](#builder-configuration). Raising `NODE_OPTIONS=--max-old-space-size` does not help here and makes matters worse by letting each Node process grow further.

To reproduce locally, run the build under the same ceiling:

```bash
systemd-run --user --scope -p MemoryMax=8G -p MemorySwapMax=0 npx next build
```

### Build fails in CI (PR checks)

If the build fails:

1. Check that `source.config.ts` and `next.config.mjs` are valid
2. Run `bun run build` locally to reproduce
3. Look for broken MDX frontmatter or invalid imports in `content/`

### Correct a published page without waiting for the next release

For a pinned line, merge the correction into the release branch of the
highest patch in its minor as a documentation-only pull request. The pin
update opens the pull request on `main` that moves the line to the merged
commit. For an in-place line, correct its folder under
`content/docs/<collection>/` on `main`. Either way, the change reaches
production with the next promotion of `docs-production`.

### Generated MDX contains "undefined" or "[object Object]"

**Cause:** A function's JSDoc is missing or malformed.

**Fix:**
- The generator replaces literal `undefined` strings with `—` as a safety net
- Validation will throw if descriptions contain `undefined` or `[object Object]`
- Add proper JSDoc to the offending function in the SDK source and regenerate
