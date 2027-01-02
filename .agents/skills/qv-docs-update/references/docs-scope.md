# Docs scope — what `qv-docs-update` may write

This is the guardrail. Check every path against this file before writing a patch, and again in the Phase 6 scope gate. A write outside the allowlist aborts the run and reverts every patch already applied.

All paths are relative to the monorepo root.

## Observed sources — read-only

```text
packages/sdk
packages/sdk-python
packages/sdk-tools
```

Never edit anything under `packages/**` outside a documentation root (`packages/<package>/docs/users/`). If a source file is wrong — an example that no longer compiles, a TSDoc block that contradicts the code — report it and stop. Fixing source is the developer's job.

## Collections, and the one line this skill writes to

The site is partitioned into collections: one per documented product (`sdk/`, `sdk-tools/`, and every other software with a versions file under `docs/website/versions/`), plus `ecosystem/` and `resources/`. Each product publishes one **documentation line** per released version.

The line still being written lives in the product's package, at its **documentation root**: the first of the `paths` its versions file declares, `packages/<package>/docs/users/`. On `main` it documents the version not yet released. A production build never renders it; `npm run dev` previews it at `/<collection>/preview/`.

```text
packages/sdk/docs/users/          being written — the next release, preview only
content/docs/sdk/(v0.26)/         released, held in place — answers /sdk/…
content/docs/sdk/v0.25/           released, held in place — answers /sdk/v0.25/…
packages/sdk-tools/docs/users/    being written
```

A line released after its software moved its documentation into its package is not under `content/docs/` in git: the build materializes it from the commit its versions file pins.

**This skill writes to the documentation root and to nothing else.** It documents the working tree, which is the release not yet published. Every released line documents a version that already shipped, so adding a new parameter to `sdk/(v0.25)/` would assert that the shipped 0.25 had it. Released lines stay editable by hand for corrections; that is a human decision and never this skill's.

`<sdk-line>` and `<cli-line>` below stand for the documentation roots of the SDK (`packages/sdk/docs/users/`) and of the SDK tools, which hold the commands (`packages/sdk-tools/docs/users/`). `@qvac/cli` only forwards to them: its one short page, in `packages/cli/docs/users/`, is out of scope. `route-docs-targets.ts` and `check-capability-parity.ts` read them from the versions files and exit 2 if a collection declares none. `collect-source-changes.sh` reads only `packages/**`, leaves the documentation roots out of the source change set, and never needs them.

## Allowlist — freely editable

```text
<sdk-line>/ai-capabilities/**
<sdk-line>/configuration/**
<sdk-line>/models/**
<sdk-line>/p2p-capabilities/**
<sdk-line>/runtime/**
<sdk-line>/index.mdx
<sdk-line>/js-ts-sdk.mdx
<sdk-line>/python-sdk.mdx
<sdk-line>/system-requirements.mdx
<cli-line>/**
```

`<sdk-line>/index.mdx` is the SDK collection overview, the page that carries `### AI tasks`, `### P2P capabilities` and `### Utilities`. Those three lists are a registration point for the page-creation subprocedures.

## Restricted allowlist — append-only, page-creation subprocedures only

These three files are read-only in every state except `NEW_CAPABILITY_PAGE` and `NEW_MODELS_PAGE`. Even there, the only accepted diff is an append inside the one block the subprocedure names.

| Path | State | Permitted operation |
| --- | --- | --- |
| `docs/website/content/docs/ecosystem/index.mdx` | `NEW_CAPABILITY_PAGE` | append 1 `<Card>` at the end of the `## AI capabilities` grid, and add 1 identifier to the `lucide-react` import |
| `<sdk-line>/ai-capabilities/meta.json` | `NEW_CAPABILITY_PAGE` | append 1 slug at the end of the `pages` array |
| `<sdk-line>/models/meta.json` | `NEW_MODELS_PAGE` | append 1 slug at the end of the `pages` array |

`ecosystem/index.mdx` is the page the old site index became, and its AI-capabilities grid still links every capability — now at `/sdk/ai-capabilities/<slug>`. It takes no edit under `NEW_MODELS_PAGE`: its only grid is `## AI capabilities`, and a model-lifecycle topic is not one, so there is no card to append.

A `meta.json` is on the list because a versioned collection declares its own navigation. Each line folder carries `meta.json` files listing its pages in order, and the sidebar is composed from them at build time. The list is explicit and has no catch-all, so a page absent from it is reachable by URL and invisible in navigation.

`src/lib/custom-tree.ts` is **not** on this list and must never be edited by this skill. It declares the sidebars of the two unversioned collections, Ecosystem and Resources, which this skill never adds a page to. The SDK and the CLI declare nothing there.

Never reorder, rewrite, or remove an existing entry in any of the three. That is a scope violation. So is touching `ecosystem/index.mdx` outside the AI-capabilities grid: the `## Why QVAC?` section, the `## Features` section, `## System overview`, `## Next steps`, and the rest of that page are off-limits.

## Denylist — never written, in any state

```text
docs/website/content/docs/sdk/**               # released lines
docs/website/content/docs/sdk-tools/**         # released lines
<sdk-line>/reference/**                        # generated deterministically
<sdk-line>/how-it-works.mdx
docs/website/content/docs/ecosystem/**         # except the grid append above
docs/website/content/docs/resources/**
packages/** outside <sdk-line> and <cli-line>   # source is never edited
```

The two collection globs deny every released line held in place. They cannot collide with the allowlist: the line this skill writes to is in its package, outside `content/docs/` entirely.

`reference/**` gets an explicit entry because it is the most tempting wrong answer. The API reference and the CLI reference are generated from the source of the package when the website is built, at `/sdk/api` and `/sdk-tools/cli`, and they have no file in the package. `reference/` has only the link to the GitHub release of the minor.

`how-it-works.mdx` explains the architecture behind the SDK rather than how to use it. It moved into the SDK line from the old `about/` section and keeps that section's read-only status.

`resources/**` holds what supports the products without documenting a release of one: the tutorials, troubleshooting, and Build with AI. None of it varies by release, which is why it sits outside the lines — and why a source change is the wrong trigger for editing it.

Everything under `docs/website/` that is not in an allowlist above is read-only too: all of `src/`, plus `scripts/`, `tests/`, `public/`, and all config.

## Routing consequence

If a candidate page falls outside the allowlist, then discard it. Never rewrite it. Record the discard in the report with its reason, so a recurring near-miss is visible instead of silent. A semantically correct hit on a denylisted page still loses to this file.
