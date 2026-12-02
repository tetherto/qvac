## Why

The site is built and deployed as one artifact. Every deploy renders every page of every published line and uploads the whole export to Sevalla Static Sites. The build already runs against Sevalla's limits: 8 GB of memory, 30 minutes, and a 1 GB publish directory. The site documents three versioned collections at about three lines each. The target is 30+ packages with an arbitrary number of lines each, so any build whose cost grows with packages × lines will fail. Raising the limits only delays that.

The location migration (#6057) made each line buildable on its own: a release's docs live in `packages/<pkg>/docs/users/` on that release's branch. This change uses that to stop building the monolith.

Building lines separately also forces a decision on the latest line's URLs. Today the latest line has no version segment (`/sdk/guide/`), so the same URL serves different releases over time, and a reader or an agent cannot tell from the address which release it is reading. This change gives every line, the latest included, its version in the URL (`/sdk/v0.25/guide/`). The version-less paths become aliases that redirect to the latest line.

## What Changes

- **Objects.** Each documentation line is built once, on its own, in GitHub Actions. The build is uploaded to Sevalla Object Storage as an immutable, content-addressed **object**. An object keeps full URL paths and carries its own `_next` assets.
- **Shell.** The Sevalla site deploy becomes a thin **shell**. It holds the unversioned collections, the root and collection-level agent files, the sitemap index, `public/`, `_redirects` and `_headers`. Its size grows with the number of collections, not with packages × lines.
- **Pointer.** Each line entry in `versions/<software>.json` gains an `object` id. The shell's `_redirects` is generated from those ids and proxies every versioned path to its object (a `200` rule with a full URL target). Publishing, republishing, or rolling back a line is a pointer flip deployed with the shell. No object is ever overwritten, so no cache purge is needed.
- **BREAKING: explicit version in every URL.**
  - Every line, the latest included, is served under its version segment: `/sdk/v0.25/guide/`. That is also each page's canonical URL.
  - The version-less paths (`/sdk/guide/`) and a new `latest` alias (`/sdk/latest/guide/`) answer `302` to the same page in the latest line.
  - Every URL published today keeps resolving.
  - The `(vX.Y)` folder-group convention is retired.
- **Publish workflow.** `docs-pin-update.yml` (#6057) becomes the publish workflow and keeps its triggers, release-train handling, tags, validation and App-opened pin PR.
  - Its `pin` job builds the moved line's object instead of the whole site. On a new minor, it also rebuilds the displaced line so that line stops claiming to be the latest.
  - A new `upload` job, the only holder of bucket keys, uploads every object to both buckets.
  - Merging the pin PR deploys staging. Production still goes through `promote-docs-production.yml`, with no object copied between buckets.
- **Docs-only corrections.** A released line's docs are fixed on its release branch with a docs-only PR. Its merge runs the same workflow, which republishes the line. There is no patch release.
- **Two buckets.** One bucket is for production only. The other serves staging and both test sites. Content-addressed ids make the shared bucket safe.
- **Build targets.** The site gains `DOCS_BUILD_TARGET=shell|object`. No build renders every published line any more: published lines exist only as objects.
- **Local preview.** `npm run build` and `npm run dev` build the shell and each collection's unreleased `preview` line. `npm run serve` serves that build and fetches every other path from a deployed non-production site, so published lines show beside the working tree without being built.
- **Link checking.** `@vahor/next-broken-links` is replaced by an in-house check that understands separate builds and aliases.
- **Indexing.** Objects are always built as indexable production pages. Each site's shell alone decides whether crawlers are let in, through `robots.txt` and the sitemap index.
- **Line switcher.** The switcher reads the line list from the shell's `versions.json` at runtime. It resolves the equivalent page from the target line's page inventory. **BREAKING (behavior):** switching lines or collections becomes a full document load, through plain links, because each line is a separate build. Navigation within a line stays client-side.
- **Internal links.** Authors keep writing absolute, version-less links (`/sdk/installation/`). The build resolves them into the page's own line, the latest included, so no link is ever rewritten in content.
- **Cross-collection links follow the dependency graph.** A link into another versioned collection goes to the line the page's own package depends on, read from its `package.json` at the line's commit. With no dependency, or no published line satisfying it, the link uses the `latest` alias. Releasing one package never requires editing another's links.
- **Images.** An image of a versioned page lives beside its source in `packages/<pkg>/docs/users/` and ships inside the line's object. Markdown twins and corpora reference it by an absolute URL. Site-wide images stay in `public/`, which is append-only.
- **Social images.** The per-page Open Graph image route is removed. Every page uses its collection's static image, or its own `ogImage`, and keeps its own social title and description. That saves a routing rule per line, and build time and storage in every object.
- **Agent artifacts.** `llms-full.txt` exists per collection only. Unversioned collections gain one (`/ecosystem/llms-full.txt`, `/resources/llms-full.txt`). **BREAKING:** the site-wide `/llms-full.txt` is removed and redirects to `/llms.txt`. The For AI menu drops its entry.
- **Cut-over in this change.** The seven lines still published in place under `content/docs/` (SDK v0.25, v0.24, v0.23; CLI v0.21, v0.20, v0.19; RAG v0.12) are built and uploaded once from a workstation. They are checked on a test site, then removed from `main` in this change. Each becomes a pinned entry on a tag, with an optional per-line `root`, so it stays rebuildable.

## Capabilities

### New Capabilities

- `incremental-deploy`: how a documentation line becomes an immutable object, how the shell routes to it, how a release publishes or republishes a line, and how each environment resolves its objects and decides its indexing.

### Modified Capabilities

- `versioned-urls`: every line carries its version in the URL. Version-less and `latest` paths redirect to the latest line. Canonical URLs are always versioned.
- `docs-versioning`: the folder-group convention for the current line is removed. The latest line is the newest released line declared in the versions file.
- `docs-release-workflow`:
  - a line is published by building its object from its release branch and merging a pin PR;
  - an older line is corrected on its release branch and republished;
  - a dropped page's alias redirects to the latest line's index;
  - the currency marker is maintained by rebuilding the displaced line.
- `docs-url-migration`: same-collection links resolve into the page's own line, always versioned. Links into another versioned collection resolve to the line the page's package depends on, or else to its `latest` alias, the one sanctioned redirect inside content.
- `collection-navigation`: a collection entry lands on the latest line through the alias. A trail climbs to its own line's versioned index.
- `version-navigation`:
  - switching lines becomes a plain document load;
  - navigation within a line stays client-side, with a stable sidebar;
  - equivalent pages are resolved between versioned paths;
  - the line list and page inventories are read at runtime;
  - the build-time validation of switcher destinations is removed.
- `versioned-agent-artifacts`:
  - corpora are published per collection only, at versioned paths;
  - unversioned collections gain their own;
  - the site-wide corpus is removed;
  - cross-collection references use the dependency's compatible line or the `latest` alias.
- `agent-entry-points`: the For AI menu offers the root resolver index only.

## Impact

- **Build:**
  - `next.config.mjs` (`assetPrefix`);
  - `source.config.ts` (target-scoped `files`);
  - `package.json` scripts;
  - `scripts/materialize-lines.ts` (`--only`, per-line `root`, every line into a `vX.Y` folder).
- **Library:**
  - `src/lib/versions-file.ts` (`object`, `root`);
  - `scripts/update-pins.ts` (`object` ids);
  - `src/lib/line-redirects.ts` (proxy and alias rules);
  - `src/lib/content-line.ts`;
  - `src/lib/lines.ts`;
  - `src/lib/artifacts.ts`;
  - `src/lib/for-ai-menu.ts`;
  - the link resolver for authored version-less links.
- **Routes:**
  - `src/app/(docs)/layout.tsx`;
  - `src/app/sitemap.ts` (becomes a sitemap index, without the duplicate-entry workaround);
  - `src/app/robots.txt`;
  - `src/app/provider.tsx` and the cross-build links (plain anchors);
  - `src/app/llms.txt`;
  - `src/app/llms-full.txt` (removed);
  - `src/app/og/docs/[...slug]` (removed), with `src/lib/qvac-doc-og.tsx` and `src/lib/qvac-doc-og-fonts.ts`;
  - `src/app/[collection]/*` agent routes;
  - `components/line-switcher.tsx`.
- **New scripts:**
  - `scripts/build-object.ts`;
  - `scripts/upload-object.ts`;
  - `scripts/check-links.ts`, which replaces `@vahor/next-broken-links` (removed from `package.json`).
- **Static files:** `public/_redirects` (Markdown rules to depth 7, generated proxy and alias markers), `public/_headers`.
- **CI:**
  - `.github/workflows/docs-pin-update.yml` builds objects and gains an `upload` job;
  - `docs-website-pr-checks.yml` adjusted.
- **Infrastructure:**
  - two public buckets, production and non-production;
  - `DOCS_OBJECTS_ORIGIN` per Sevalla site;
  - bucket S3 keys as GitHub environment secrets;
  - the Sevalla build command switches to shell mode at cut-over.
- **SEO:** the latest line's pages move to versioned canonical URLs. Every minor release starts its pages at new URLs, reached through `302`s from the version-less paths.
- **Docs:** `docs-workflow.md`, `README.md`, `.env.example`, and the `docs/gitflow.md` steps that name `docs-pin-update.yml` are rewritten in place.
- **Content:** the seven in-place line folders under `content/docs/` are removed from `main` at cut-over. The `inPlace` line form is removed from the versions-file schema at the same time.
