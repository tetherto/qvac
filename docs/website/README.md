# QVAC docs

QVAC docs ecosystem website:
- Source code and content of the docs website.
- Automation scripts for the integration between the codebase and the documentation.

QVAC docs website is a static website generated via SSG functionality from a Next.js+[Fumadocs](https://fumadocs.dev) application.

## Installation

Prerequisites:
- Node.js >= 22.17.0
- `npm` >= 10.9.2

Install dependencies:
```
npm install
```

## Development

```bash
npm run dev
```

Open http://localhost:3001/ecosystem, not the site root. Every page lives under a collection, so `/` has no page of its own: in production the CDN redirects it to the Ecosystem overview, and the dev server never reads `public/_redirects`, so there it just 404s.

## Build

Create a `.env.*` following `env.example`.

Generate static website:

```
npm run build
```

It generates static content into the `out` directory and can be served using any static content hosting service.

Check in your local machine the static website:
```
npm run serve
```

## Environments

- Production: [http://docs.qvac.tether.io](http://docs.qvac.tether.io)
- Staging (protected with company auth): [http://docs.qvac.tether.su](http://docs.qvac.tether.su)

## Repository layout

- `src`: source code of docs website.
- `content/docs`: docs website content.
- `versions`: one versions file per documented software, pinning every line it publishes.
- `contract`: what the documentation of a package must have. See [Docs contract](#docs-contract).
- `scripts`: integration and automation between the codebase and automatic documentation generation.

## Documentation lines and versions files

Every software documented at more than one version is declared by one file
under `versions/` — today `sdk.json`, `sdk-tools.json`, `cli.json` and `rag.json`. Its shape is enforced by
`src/lib/versions-file.ts`; `src/lib/versions.ts` derives from these files the
manifest every version-shaped surface reads, and no other module reads them.

```jsonc
{
  "package": "@qvac/sdk",
  "kind": "product",                 // product | platform
  "interfaces": ["api"],             // api | cli | http-api, one or more
  "inference": true,                 // the user chooses an AI model to run
  "clients": ["js-ts", "python"],    // the languages, with the interface api
  "path": "/sdk",                        // where it is documented
  "paths": ["packages/sdk/docs/users",   // the documentation root, first
            "packages/sdk/examples"],    // then whatever it imports
  "retired": ["v0.20"],                  // lines whose addresses redirect
  "former": [{ "path": "/old", "versions": ["v0.20"] }],   // addresses it had, which redirect
  "forwards": [{ "package": "@qvac/sdk-tools", "command": "qvac sdk" }],   // whose commands it runs
  "lines": [
    { "version": "v0.24", "ref": "release-sdk-0.24.1", "sha": "<commit>" },
    { "version": "v0.23", "inPlace": true }
  ]
}
```

- **Line order is currency.** The first line is current and is served at the
  version-less paths; no other field marks it.
- **A pinned line** (`ref` + `sha`) is rendered from that commit.
  `npm run docs:materialize` extracts its `paths` into a gitignored snapshot
  under `.lines/<software>/<version>/`, transpiles its examples there, and
  copies its documentation root to `content/docs/<path>/<folder>/`, written as
  the folder group when the line is current. Its pages import their examples
  from the snapshot, so a line shows the examples of the commit it documents.
  A materialized folder carries a `.materialized` marker and ignores itself in
  git; it is removed when its line stops being declared. The commit is read
  with git when it is local or git can fetch it; a builder without git, a
  `.git`, or git access to GitHub downloads the commit's source tarball from
  `codeload.github.com` instead, which needs only HTTPS.
- **An in-place line** (`inPlace: true`) is still held under `content/docs/`
  from before its software kept documentation in its package. It is
  transitional: the package migration replaces it with pinned lines.
- **No line yet** (`"lines": []`) declares software not released yet. It is
  documented in its package and checked on pull requests, and appears on the
  site once a release pins its first line (`docs-pin-update.yml`). Until then
  its preview has a sidebar and no tab, and its version-less links are not
  rewritten to `/<collection>/preview/`.
- **The kind decides where it appears.** A `product` is a collection of its
  own, with a tab. A `platform` package is listed under Ecosystem → Packages,
  at `path` `/ecosystem/packages/<name>`; its lines work exactly like a
  collection's, current line and switcher included.
- **No number of lines is imposed.** A line stays published until the team
  stops supporting it. Retiring it is moving its version from `lines` to
  `retired`, and its addresses then redirect to the current line. A pinned
  line's folder is removed by the materializer. A line held in place keeps its
  folder in git, so delete `content/docs/<collection>/<folder>/` in the same
  change, or the structure test fails.
- **The redirect rules of every line are generated.** `public/_redirects`
  holds two `# @generated …` markers; after `next build`,
  `scripts/write-line-redirects.ts` expands them in `out/_redirects` into the
  rules of every published line that is not current and of every retired
  line, read from the versions files. Never write a line's rules by hand.

`npm run build` and `npm run dev` materialize before anything else. To preview
another state of one line, override it with a commit or a checkout:

```bash
bun run scripts/materialize-lines.ts --override sdk@v0.24=<sha-or-directory>
```

`npm run dev` also passes `--include-dev`, which adds each collection's
unreleased line, read from the working tree, at `/<collection>/preview/` —
once that software keeps its documentation in its package. Production builds
never pass it.

## Docs contract

`contract/` defines the documentation of a package, as data:

- `collection.yaml`: every field of a versions file. A collection is a group of
  pages published together, and each versions file describes the one of a
  package.
- `page.yaml`: every field of the frontmatter of a page, and the rules of a page.
- `section.yaml`: the rules of a section, e.g. its limit of words.
- `page-types/`: one file per type of page, with its sections in order and when
  a collection needs it. A page declares its type in `pageType`.
- `style/`: how to write, which no script checks.

This command compares the documentation of every package with it:

```bash
npm run docs:contract                       # every package
npm run docs:contract -- --collection sdk   # one, by the name of its versions file
npm run docs:contract -- --json             # for a script or an agent
```

It reads the working tree, so published lines are not checked, and it needs no
build and no network. The CI runs the same command. It exits with `1` when a
rule of level `error` is broken, and with `2` when the contract, a versions file
or a page cannot be read.

To change a rule, edit its file: `value` is its parameter, and `level` is
`warning` (reports) or `error` (blocks). A new page type is a new file in
`page-types/`. Neither needs a change in the scripts.

A requirement that the pages do not meet yet is written as a comment beside the
value it will replace, and the check ignores it:

```yaml
required: false
# later: required: true
```

To activate it, replace the value and delete the comment. To list all of them:

```bash
grep -rn "later:" contract/
```

## The public surface of the packages

The surface is what a package offers in its code: each function, type, command
and endpoint, with its parameters, types, defaults and descriptions. The
generated reference is made from it. This command reads it:

```bash
npm run docs:surface                                  # every package
npm run docs:surface -- --package sdk --entry python  # one entry of one package
npm run docs:surface -- --json                        # the report, for a script or an agent
```

Each entry becomes `.surface/<package>/<entry>.json`, which git ignores. The
command first builds what an entry needs, so the repository has to be installed
(`pnpm install` in its root); `--no-prepare` skips those builds when they are
done. The entries of Python, Kotlin and Swift also need `python3`. Kotlin and
Swift are read from their syntax, and need no other toolchain. The names of the
classes that a reader writes come from the sources that each client generates
from the contract, in the folder `generated` of its entry.

The report shows what a person can improve in the source: types that are not
resolved, symbols with no description, and functions of a client that are not
linked to the ones of the first entry. It also says what the command could not
read: a declaration that the parser does not know, with its file and line, and
a type that a client generates with other fields than the contract. It exits with `2` only when a surface
cannot be built.

An entry is data, in the field `surface` of a versions file, described in
`contract/collection.yaml`: an adapter and a file, and the interface or the
language that it covers. An entry of a configuration file covers the interface
`configuration`, and the adapter `records` reads a list that a function returns.
The description of a field is the comment above it, also in a schema of Zod.
When a function of a client and its equal have
different names and the code does not show that they are the same, `links`
declares it. To add a package, add its entries; no script changes.

In a pull request, the workflow `docs-surface.yml` builds the entries that read
a changed file, and writes the report in the summary of the job. To run the
tests that read the packages, build every surface first:

```bash
SURFACE_ROOT=../.. npx vitest run tests/surface-repository.test.ts
```

## Parts of a page that come from the code

A page written by hand takes the options of a configuration file, or a list of
the package, from the surface. Its author writes a tag, alone in its line, with
the id of an entry of `surface`:

```mdx
<FromSource entry="config" />
```

When a line is materialized, the tag is replaced with Markdown in the copy of
the page that git ignores (`scripts/parts/`), so the website, its Markdown files
and its search have the same facts:

- An entry that reads a type becomes a table of its options, and a section for
  each one.
- An entry of the adapter `records` becomes a table with each item.

An option whose name is also a heading written below the tag gets the anchor
`#<entry>-<name>`, so the links to that heading keep working.

Nobody writes these facts in a page: to change a text, change the comment in the
source. To add a part to another package, add an entry and a tag. A published
line whose tag cannot be replaced stops the build. In `npm run dev`, a part
whose surface was not built is a notice with the command that builds it. The log
lists the options with no description.

## Publishing a documentation line

The SDK and the CLI keep their documentation in their packages:
`packages/sdk/docs/users/` and `packages/sdk-tools/docs/users/`. That folder on
`main` is the line being written; `npm run dev` previews it at
`/<collection>/preview/`. No line is cut and no folder is copied.

A release publishes its line by pinning it: the software's versions file
gains the line, first, with the release branch as `ref` and the release
commit as `sha`. A patch release moves the pin of its minor's line. A
correction to a released line is a documentation-only pull request into that
line's release branch, followed by moving the pin to the merged commit. The
build materializes every pinned line from its commit and generates its
redirect rules; finish with `npm run build` and `bun run vitest run`.

The lines published before the migration are still declared `inPlace` and
served from `content/docs/<collection>/`. When the first pinned line becomes
current, the pin run renames the in-place current folder from `(vX.Y)` to
`vX.Y` and drops the `(latest)` marker from its titles, in the pin PR; retire
the in-place lines as they age out. A pinned line that is no longer current
loses the marker when it is materialized, since its commit keeps the one it
had then.

## CDN configuration (Sevalla)

Next.js static export emits per-segment React Server Component prefetch
payloads as `__next.*.txt` files alongside each page (`__next._tree.txt`,
`__next._head.txt`, `__next._index.txt`, `__next.<segment>.txt`). These files
are fetched on every link hover/visible to enable instant client-side
navigation; the layout shell (`__next.!KGRvY3Mp.txt`) is ~60 KB uncompressed.

Verify the CDN compresses them:

```bash
curl -sI -H 'Accept-Encoding: gzip, br' \
  https://docs.qvac.tether.io/__next._tree.txt | grep -i content-encoding
```

The response **must** include `content-encoding: gzip` or `content-encoding: br`.
If the header is missing, hover-prefetch performance suffers ~10x. Sevalla
auto-compresses common MIME types (`text/html`, `application/javascript`,
`text/css`); ensure `text/plain` is in its compressible-MIME allowlist, or
add a CDN rule rewriting `Content-Type` for `__next.*.txt` to
`text/x-component` (Next.js's actual MIME for these payloads).