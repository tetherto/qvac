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

The site is built in parts (see `docs-workflow.md`, "Incremental deploy"):
the shell, which Sevalla deploys, and one object per published line, which
the shell proxies to in the object store.

```
npm run build                         # the shell, with each unreleased line as /<collection>/preview/
npm run build:shell                   # the shell alone, as Sevalla builds it
npm run build:object -- sdk@v0.24     # one published line's object, packaged into dist-objects/
```

Each writes `out/` and runs its checks. No build renders every published line.

Check it on your machine:
```
npm run serve
```

`serve` answers as Sevalla does: it applies `out/_redirects`, proxying each
published line to its object in the store. Set `DOCS_OBJECTS_ORIGIN` to the
non-production bucket's public URL (in `.env.local`, which `bun` reads) before
`npm run build`, so the build writes those proxy rules; the published lines,
the `latest` and version-less aliases, and Markdown negotiation then work
locally beside the working tree.

## Environments

- Production: [http://docs.qvac.tether.io](http://docs.qvac.tether.io)
- Staging (protected with company auth): [http://docs.qvac.tether.su](http://docs.qvac.tether.su)

## Repository layout

- `src`: source code of docs website.
- `content/docs`: docs website content.
- `versions`: one versions file per documented software, pinning every line it publishes.
- `scripts`: integration and automation between the codebase and automatic documentation generation.

## Documentation lines and versions files

Every software documented at more than one version is declared by one file
under `versions/` — today `sdk.json`, `cli.json` and `rag.json`. Its shape is enforced by
`src/lib/versions-file.ts`; `src/lib/versions.ts` derives from these files the
manifest every version-shaped surface reads, and no other module reads them.

```jsonc
{
  "package": "@qvac/sdk",
  "kind": "product",                 // product | platform
  "path": "/sdk",                        // where it is documented
  "paths": ["packages/sdk/docs/users",   // the documentation root, first
            "packages/sdk/examples"],    // then whatever it imports
  "retired": ["v0.20"],                  // lines whose addresses redirect
  "lines": [
    { "version": "v0.24", "ref": "release-sdk-0.24.1", "sha": "<commit>", "object": "<id>" },
    { "version": "v0.23", "ref": "docs/sdk-v0.23-<sha12>", "sha": "<commit>",
      "root": "docs/website/content/docs/sdk/v0.23", "object": "<id>" }
  ]
}
```

- **Line order is currency.** The first line is current; no other field marks
  it. Every line, the current one included, is served under its version
  segment, `/<collection>/vX.Y/`. The version-less and `latest` paths redirect
  to the current line.
- **`object`** names the line's object in the store: the build of that line,
  which the shell proxies to. A new id is a new object; none is overwritten.
- **`root`** overrides the documentation root for one line: the lines
  published before their software kept documentation in its package are
  pinned to the commit that last held them under `content/docs/`.
- **A pinned line** (`ref` + `sha`) is rendered from that commit.
  `npm run docs:materialize` extracts its `paths` into a gitignored snapshot
  under `.lines/<software>/<version>/`, transpiles its examples there, and
  copies its documentation root to `content/docs/<path>/<version>/`. Its pages
  import their examples
  from the snapshot, so a line shows the examples of the commit it documents.
  A materialized folder carries a `.materialized` marker and ignores itself in
  git; it is removed when its line stops being declared. The commit is read
  with git when it is local or git can fetch it; a builder without git, a
  `.git`, or git access to GitHub downloads the commit's source tarball from
  `codeload.github.com` instead, which needs only HTTPS.
- **No line yet** (`"lines": []`) declares software not released yet. It is
  documented in its package and checked on pull requests, and appears on the
  site once a release pins its first line (`docs-pin-update.yml`). Until then
  its preview has no tab or sidebar, and its version-less links are not
  rewritten to `/<collection>/preview/`.
- **The kind decides where it appears.** A `product` is a collection of its
  own, with a tab. A `platform` package is listed under Ecosystem → Packages,
  at `path` `/ecosystem/packages/<name>`; its lines work exactly like a
  collection's, current line and switcher included.
- **No number of lines is imposed.** A line stays published until the team
  stops supporting it. Retiring it is one edit: move its version from `lines`
  to `retired`. The materializer then removes its folder, and its addresses
  redirect to the current line.
- **The redirect rules of every line are generated.** `public/_redirects`
  holds three `# @generated …` markers; after `next build`,
  `scripts/write-line-redirects.ts` expands them in `out/_redirects` into the
  proxy rules of every published line (with `DOCS_OBJECTS_ORIGIN` set), the
  rules of every retired line, and each collection's aliases, read from the
  versions files. Never write a line's rules by hand.

A line's object build materializes that line before anything else. To build
another state of one line, override it with a commit or a checkout:

```bash
DOCS_MATERIALIZE_FLAGS='--override sdk@v0.24=<sha-or-directory>' npm run build:object -- sdk@v0.24
```

`npm run build` and `npm run dev` add each collection's unreleased line, read
from the working tree, at `/<collection>/preview/` (`--include-dev`). The
shell Sevalla builds never renders it.

The tests materialize every published line before they run
(`tests/setup/materialize.ts`), since no line's pages are committed.

## Publishing a documentation line

The SDK and the CLI keep their documentation in their packages:
`packages/sdk/docs/users/` and `packages/sdk-tools/docs/users/`. That folder on
`main` is the line being written; `npm run dev` previews it at
`/<collection>/preview/`. No line is cut and no folder is copied.

A release publishes its line by pinning it: `docs-pin-update.yml` runs, from
`main`, when the release PR merges, builds the line's object (and, for a new minor, rebuilds
the line it pushes down from current), uploads both buckets, and opens a pull
request on `main` that gains the line, first, with the release branch as
`ref`, the release commit as `sha` and the object's id. A patch release moves
the pin of its minor's line. A correction to a released line is a
documentation-only pull request into that line's release branch; its merge
runs the same workflow, which republishes the line. Merging the pin PR
deploys staging; production follows through `promote-docs-production.yml`.

A pinned line that is no longer current loses its `(latest)` marker when it
is materialized, since its commit keeps the one it had then.

Images of a versioned page live beside the page in its package's
`docs/users/` and are referenced relatively (`./diagram.png`); they ship
inside the line's object. Site-wide images stay in `public/`.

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