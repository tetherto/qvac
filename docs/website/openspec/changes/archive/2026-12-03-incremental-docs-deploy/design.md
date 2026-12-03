## Context

- The site is a Next.js static export (`output: 'export'`, `trailingSlash: true`) on Fumadocs. Sevalla Static Sites builds it from git. There are four sites, each an instance of the same site:
  - prod, deployed from `docs-production`, which `promote-docs-production.yml` fast-forwards;
  - staging, deployed from `main`;
  - test 1 and test 2, for pull requests with significant content or site changes.
- Sevalla limits: an 8 GB / 4 CPU build container, 30 minutes per build, and a 1 GB publish directory. Deploys are atomic and full-site.
- After #6057, a released version's docs live in `packages/<pkg>/docs/users/` on its release branch. `main` keeps only the ecosystem-wide content and the unreleased next line. Lines are pinned in `versions/<software>.json` as `{version, ref, sha}` or `{version, inPlace: true}`. The first entry is the latest line. `docs:materialize` writes pinned lines into `.lines/` before the build. #6062 removed `api/search` and gave non-current lines a static OG fallback.
- #6057 also ships `docs-pin-update.yml`. It runs on a push to a release branch (a merged release PR, a docs fix, or an example change) and by dispatch, for a package branch or a release-train branch. It has two jobs:
  - `pin` holds a read-only token and persists no credentials. It edits the versions files with `update-pins.ts` and builds the site with the new pins, rendering the release branch's content.
  - `publish` runs no project code. It validates the pin commit, tags the pinned commits, pushes with `GITHUB_TOKEN`, and opens the pull request as the docs pin GitHub App, with auto-merge.

  Its security model has been through review.
- Seven lines are still `inPlace` under `content/docs/`:
  - SDK v0.25, v0.24, v0.23;
  - CLI v0.21, v0.20, v0.19;
  - RAG v0.12.

  The latest line of each collection sits in a `(vX.Y)` folder group, so its pages have version-less URLs.
- Sevalla `_redirects` semantics this design relies on (Sevalla docs and support answer):
  - The first matching rule wins.
  - A file in the deployment beats a non-forced rule.
  - `/a/*` matches `/a/` but not `/a`.
  - A non-splat source matches with or without the trailing slash.
  - A `200` rule with a full URL target is a transparent proxy. It forwards the method only, and caches GET/HEAD `200` responses for 30 days or until the next deploy. The cache key includes the full URL and the deployment.
  - Header conditions need 302/303/307.
  - A parse error publishes the site with no rules.
  - Pretty URLs never adds a slash to a path with a dot.
- Sevalla Object Storage provides S3-compatible buckets with public access, a CORS policy and a CDN cache. Each bucket has its own name, location, endpoint and access keys. A public bucket serves `https://<bucket>.sevalla.storage/<key>`. It has no index documents and does not normalize folders. Two buckets exist and are public: one for production, one for everything else.

## Goals / Non-Goals

**Goals:**

- No build whose cost grows with packages × lines. An object build holds one line. The shell grows with the number of collections only.
- Every URL names the release it serves, so a reader or an agent knows which version it is reading from the address alone, and a shared link keeps its meaning.
- A release, a patch and a docs-only correction share one flow: build an object, open a pin PR, merge, check staging, promote.
- Every URL published today keeps resolving: version-less paths, `vX.Y` paths, `.md` twins, Markdown negotiation, `llms.txt` per line, and social images.
- Happy path first. Reuse what #6057 already reviewed rather than adding parallel machinery. No new GitHub App or token beyond the bucket S3 keys.

**Non-Goals:**

- Automatic triggers: a release-CI `workflow_call`, pin-PR auto-merge, or a GitHub App to start checks on bot PRs.
- Several packages of one release train in a single run.
- Automated test-site deploys for pull requests (F5), and a matrix workflow that rebuilds every object.
- A local server that reproduces Sevalla's routing. The local preview borrows a deployed site for every published line (D12).
- A build that renders every published line at once, for any purpose. Published lines exist only as objects.
- Prerendering cross-build links with Speculation Rules.
- Object garbage collection, Inkeep reindex triggers, and a custom 404 for a missing key inside a valid line.
- Reconciling the requirements of `docs-versioning` and `docs-release-workflow` that still describe the pre-#6057 folder model, beyond the requirements this change rewrites.

## Decisions

### D1. Object, shell, pointer

- An **object** is one documentation line, built once and never overwritten.
- An object is a subtree of a normal `out/` with full URL paths kept (`sdk/v0.25/guide/index.html`, `sdk/v0.25/guide.md`, `sdk/v0.25/llms.txt`). It is stored under `<collection>/<version>/<id>/`.
- The id is a short hash of three inputs:
  - the line source sha;
  - the site source sha;
  - whether the line was the latest when it was built.
- The **pointer** is a new `object` field on the line entry in the versions file. `_redirects` is generated from it.
- Alternatives rejected:
  - Overwriting a stable per-line key. That needs cache purges on both the site and the bucket. It loses the staging → prod gate, because one key serves both, and it gives no rollback.
  - Raising Sevalla's limits. That keeps the monolith.
  - Moving to another CDN. Sevalla is the organization's provider.

### D2. Every line under its version; version-less paths are aliases

- Every line, the latest included, is served and canonical at `/<collection>/vX.Y/...`.
- `/<collection>/latest/...` and the version-less `/<collection>/...` answer `302` with the same page in the latest line.
- The site emits the `latest` form wherever it must point at "the newest release" without knowing it:
  - the collection bar;
  - cross-collection links;
  - agent files.

  The version-less form exists for URLs already published.
- `302`, not `301`: the target changes with every release, and browsers keep a `301` indefinitely.
- The latest line is marked by the existing breadcrumb label, which states its standing in words. Past lines are drawn neutrally.
- Why not keep version-less URLs for the latest line (today's model):
  - the same URL serves different releases over time;
  - an agent cannot tell the release from the address;
  - each line needs two builds over its life, a "current" form and a "versioned" form, with every canonical URL changing when it is displaced;
  - the routing needs special current-line rules.
- Why not serve content at `/latest/`: the address would still not name the release, and the same page would be served at two URLs.
- Cost accepted: a version-less URL accumulates search ranking across releases. Each new minor starts its pages at new canonical URLs, reached through `302`s.

### D3. Routing: generated rules, first match wins

The rules are written in this order:

1. Markdown negotiation `303!` rules. Unchanged, but their depth is extended to 7 segments, because `/sdk/v0.24/a/b/c/d/` has 6.
2. Move and rename `301`s, and the dropped-page rules. Unchanged.
3. Retired-line `301`s. Generated, unchanged.
4. Each published line, the latest included. `<t>` is `<origin>/sdk/v0.25/<id>/sdk/v0.25`:
   - `/sdk/v0.25/  <t>  200`, then `/sdk/v0.25/:a/  <t>/:a  200` and one rule per depth up to five placeholders. The store's public endpoint answers no key ending in a slash (measured on the non-prod bucket: the key exists and answers 404), and a splat cannot drop the slash, so each slash form goes to the page's bare key. A placeholder matches a dotted segment when the path ends in a slash.
   - `/sdk/v0.25  /sdk/v0.25/  301`. It is placed after the root's own rule, since placed before it, it would also match the slash form and loop. It is placed before the splat, which may otherwise read the bare root as the root with an empty rest and send it to a slash key.
   - `/sdk/v0.25/*  <t>/:splat  200`, for every request without the slash: a bare page, an asset, a Markdown twin, a route payload.
   - `/sdk/v0.25.md  <t>.md  200`. The root's Markdown twin lives outside the line prefix.
5. Each collection's aliases, after all its lines:
   - `/sdk/latest/*  /sdk/v0.25/:splat  302`
   - `/sdk/latest.md  /sdk/v0.25.md  302`
   - `/sdk.md  /sdk/v0.25.md  302`
   - `/sdk/*  /sdk/v0.25/:splat  302`
   - `/sdk  /sdk/v0.25/  302`
6. Platform packages (`/ecosystem/packages/<x>/vX.Y/*`) use form 4. Their package index stays in the shell.

How these rules behave:

- Shell files under a collection prefix win over the catch-all, by Sevalla semantics. Examples are `/sdk/llms.txt` and `/sdk/versions.json`.
- `/sdk/llms-full.txt` is not a shell file, so it falls into the alias and resolves to the latest line's corpus.
- A version-less page with `Accept: text/markdown` takes `303` to its `.md` twin, then `302` into the latest line. That is two hops.
- `<origin>` comes from `DOCS_OBJECTS_ORIGIN`, set per Sevalla site.
- The rule count is 9 per line plus 5 per collection.

Alternative rejected: one `/:collection/:version/*` placeholder rule. Placeholders never match a dotted segment on a bare path, and the rule requires stable keys, which D1 rejects.

### D4. Storage keys

- Each HTML page is uploaded under two keys:
  - `X/index.html`;
  - `X`.

  The bucket has no index documents, and its public endpoint answers no key ending in a slash, so a page's trailing-slash URL is proxied to the bare key (D3). Pretty URLs never adds a slash to a path with a dot, and every versioned path has one. The bare key keeps today's behavior for bare requests: `200`, with a canonical URL naming the slash form.
- `.md`, `.txt`, RSC payloads and assets keep their exact keys.
- `Content-Type` is always set explicitly, never inferred from an extension. A bare key can end in a dotted segment.
- Objects never change, so the bucket's CDN cache can hold them for as long as Sevalla allows.
- No CORS policy is needed. The browser only talks to the site's domain, and the site proxies to the bucket.

### D5. Build targets

`DOCS_BUILD_TARGET` takes two values:

- `shell` excludes every published line. With `DOCS_INCLUDE_PREVIEW=true`, it also renders each versioned collection's unreleased line, read from `packages/<pkg>/docs/users/` on the working tree. That is the materializer's existing `--include-dev` line, served at `/<collection>/preview/`.
- `object` takes `DOCS_OBJECT=<software>@<version>`. It includes only that line.

There is no build that renders every published line. `npm run build`, `npm run dev`, tests and PR checks all build the shell with the preview lines. A change merged into `main` can only touch the shell and those lines. A published line changes on its release branch, and F1 builds and checks its object. Sevalla builds `build:shell`, which renders no preview line.

The materializer writes every line, the latest included, into a `vX.Y` folder. The `(vX.Y)` folder group is no longer used. Whether a line is the latest is read from the versions file.

The variable is read in three places:

- `source.config.ts` scopes `files`.
- `next.config.mjs` sets `assetPrefix` to `/<collection>/vX.Y`.
- `materialize-lines.ts --only` materializes one line.

Routes return no static params outside their target:

- **Shell only:**
  - root `llms.txt`;
  - collection `llms.txt` and `versions.json`;
  - `robots.txt`;
  - the sitemap index;
  - unversioned collection corpora;
  - platform package indexes.
- **Object only:**
  - line `llms.txt` and `llms-full.txt`.
- **Both:** pages and `llm-md-manifest.json`.

`scripts/build-object.ts` packages the build. It moves `out/_next` under the prefix, keeps only the object's paths, and emits `urls.json` and `sitemap.xml` for the line. It then runs the checks, computes the id, and writes `dist-objects/<id>/`.

Objects are always built as production pages: indexable, with canonical URLs on `DOCS_SITE_ORIGIN`, whichever site will serve them (D9).

### D6. A displaced line is rebuilt to stop claiming it is the latest

Several surfaces of a page state, at build time, whether its line is the latest:

- the breadcrumb label;
- the Markdown front matter;
- the retrieval attributes;
- the currency marker in page text.

An object is immutable, so after a new minor those statements would go stale in the previous latest line.

- Publishing a new minor rebuilds the displaced line too. Its URLs do not change, only those statements and its id. That is at most two builds per run.
- A patch or a docs-only correction rebuilds one line.
- Alternative rejected: resolving every currency statement at runtime from `versions.json`. It would rewrite the label, the Markdown contract and the retrieval attributes. It would also leave the Markdown and the attributes without a static answer, which agents and Inkeep need.

### D7. Publish workflow (F1): `docs-pin-update.yml` evolves

F1 is the existing `docs-pin-update.yml`, not a new workflow. Its triggers, its release-train handling, its tags, its pin-commit validation and its App-opened, auto-merged pull request stay. Three things change.

1. **`pin` builds objects instead of the site.** It still holds no write credential and persists none. Instead of `bun run build` with the new pins, it builds:
   - the object of each line the branch moves;
   - for a new minor, the displaced line (D6).

   That is at most two builds per package. It hands the objects to the next job as an artifact, with the pin commit as today.
2. **A new `upload` job sits between `pin` and `publish`.** It is the only job with bucket keys:
   - the non-production keys;
   - the production keys, from a protected GitHub environment.

   It runs `main`'s upload script on the artifact, never code from the release branch. It checks that every key it writes lies under `<collection>/<version>/<id>/` for a line the pin commit names. It uploads each object to both buckets (F2, decided 2026-12-02). Production serves nothing until `docs-production` references the id, so promotion stays unchanged and no object is ever copied between buckets. Nothing references the objects until the pin pull request merges, so uploading before review is harmless.
3. **`publish` accepts the `object` field.** Its validation of the versions files accepts two kinds of change:
   - a moved line as `{version, ref, sha, object}`;
   - on a new minor, the displaced line with only its `object` changed.

   A pin commit touches only `versions/*.json`, because no in-place folder is renamed any more.

Docs-only corrections (F1b) need no new step. A PR into the highest patch's release branch that touches only `packages/<pkg>/docs/users/` is docs-only and publishes no package. Its merge is a push to the release branch, which runs F1 like any other.

Alternative rejected: a new dispatch-only `docs-publish-line.yml` that supersedes `docs-pin-update.yml`. It would duplicate a workflow whose security has already been reviewed, and it would open its PR without checks.

### D7b. Local publishing for the simulation and the cut-over

The seven in-place lines are built and uploaded once, from a workstation, rather than through a workflow input that only that one-off job would use. There are three commands:

- `build:object <software>@<line>` builds one line's object from the working tree;
- `upload-object` uploads it with the bucket keys from the environment;
- the operator records the id in the versions file.

The same commands serve a layout rebuild of one line.

### D8. Line switcher, chrome and links

- Today `collectionLines(source.getPages())` embeds every line's URL list into every page. That cost grows with packages × lines, and an old object cannot know about later lines.
- The switcher instead fetches the line list from the shell's `/<collection>/versions.json`. It resolves the same page lazily from the target line's `urls.json`, and falls back to the line index.
- Switching is a full document load, because the lines are separate builds with separate build ids.
- Every link that leaves the current build is a plain `<a>`, not a Next `Link`:
  - the collection bar;
  - the switcher;
  - cross-collection links;
  - links between the shell and an object.

  A Next `Link` would prefetch the other build's RSC payload, fail on the build id, and fall back to a reload. That is the same failure behind the January 2026 sidebar freeze, worked around in `src/app/provider.tsx`. A plain anchor makes the reload deliberate.
- Links inside one build keep the Next `Link` and the prefetch policy in `provider.tsx`. Navigation within a line stays client-side, and each page now carries one line's tree instead of every line's URL list.
- Every build ships the same global CSS and fonts. A cross-build load then repaints the same chrome instead of flashing an unstyled page.
- Collection tabs stay static from `COLLECTIONS` and link each collection's `latest` alias.
- **Same-collection links.** Authors write internal links as absolute, version-less paths (`/sdk/installation/`) in every line. `src/lib/remark-line-links.ts` resolves them at build into the page's own line, the latest included: on a `v0.28` page the link becomes `/sdk/v0.28/installation/`. That covers Markdown links and the `href` of JSX components. The plugin already does this for older lines, so the only change is to drop its exception for the current line. No content link is ever rewritten: the authored text is the same in every line, and the build decides where it points.
- **Cross-collection links follow the dependency graph.** The same plugin resolves a link into another versioned collection by reading the line's own `package.json` at the line's commit:
  1. If the line's package declares a dependency on the target collection's package (`dependencies` or `peerDependencies`), the link goes to the highest published target line that satisfies the range. On the CLI's `v0.21` line, `"@qvac/sdk": "^0.25.0"` turns `/sdk/x/` into `/sdk/v0.25/x/`. A caret range on `0.x` locks the minor, so it names exactly one line.
  2. If there is no such dependency, the link targets the collection's `latest` alias.
  3. If no published line satisfies the range, as on a preview line that depends on an unreleased version, the link targets the `latest` alias too.

  The compatibility matrix is therefore the dependency graph each release already maintains. Releasing a new version of one package never requires an edit on `main` for another's links.
- **Unversioned links** are left as written.
- Alternatives rejected:
  - Relative links (`../installation/`). The same page is served at two bases, `/sdk/v0.28/guide/` and `/sdk/v0.28/guide.md`, so one relative link points to two places. A corpus concatenates pages and loses every base, and `trailingSlash` makes the number of `../` easy to get wrong.
  - An explicit version in the authored link (`/sdk/v0.28/installation/`). The development line would point at the wrong version as soon as it is released. That is the rewrite-on-every-cut problem this design removes.
  - A hand-maintained compatibility matrix in the versions files. It duplicates `package.json` and goes stale. A per-line `compat` override can be added later if a case appears that `package.json` cannot express.

### D9. Agent and SEO artifacts

- `/sitemap.xml` becomes a sitemap index: the shell sitemap plus each referenced object's sitemap. It is generated from the versions files, so the shell build never reads the bucket. Sitemaps list canonical versioned URLs only, never aliases. A child sitemap lists only URLs below its own directory, as the sitemap protocol requires.
- **Indexing is controlled by the shell alone.** The same object serves staging and production, so it cannot carry a per-environment `robots` meta. Objects are built indexable (D5).
  - On a site without `DOCS_ALLOW_INDEXING=true`, the shell serves `robots.txt` with `Disallow: /` and a sitemap index with no children.
  - Accepted loss: a non-production page carries `index` in its meta. Crawlers are kept out by `robots.txt`.
- Corpora are per collection only. Per-line corpora ship inside objects at `/<collection>/vX.Y/llms-full.txt`. `/<collection>/llms-full.txt` resolves through the alias. The shell builds `/ecosystem/llms-full.txt` and `/resources/llms-full.txt`.
- The root `/llms-full.txt` route is deleted. `/llms-full.txt /llms.txt 301` keeps existing consumers resolving.
- The menu entry, the `_headers` `Link` entry, and the guidance line in `llms.txt` follow.
- Alternative rejected: dropping `llms-full.txt` entirely. It needs more removal work, and agents lose the one-fetch corpus per line.

### D10. Checks

`@vahor/next-broken-links` is removed in every mode. It already ignores every versioned link (`--ignore '/**/v[0-9]*'`). Under D2 that leaves it almost nothing to check. It reads `sitemap.xml` as a `<urlset>`, which a sitemap index is not, and `sitemap.ts` emits duplicate entries only to keep it from crashing. A new in-house `scripts/check-links.ts` replaces it. It reads `out/**/*.html` (`a[href]`, `img[src]`) and resolves each internal URL against the union of:

- the build's own pages and `public/` files;
- the unversioned pages, known from the site source every build checks out;
- for links into another line or collection, that line's `urls.json`, fetched from the bucket.

`latest` links are checked against the latest line's inventory. The check accepts Next's slash-stripping on dotted line roots, which costs one `301` hop. `check-artifacts.ts` already resolves artifact URLs against a page set, and the two share that resolver. `check-artifacts`, `check-navbar-links` and `check-breadcrumb-row` run per build. `check-redirects` validates the generated rules, because a parse error publishes no rules at all. Switcher destinations are not checked at build: the switcher resolves them at runtime and falls back to the line index.

Alternatives rejected:

- Another package. None is known that understands several builds and aliases.
- Keeping `@vahor/next-broken-links` beside a complementary script. That is two tools for one job, and the vahor share keeps shrinking.

### D11. Environments and buckets

- **Two buckets:**
  - `prod` is read by the production site only.
  - `non-prod` is read by staging, test 1 and test 2.
- Content-addressed ids make sharing safe. A test upload can never replace an object staging serves, because it is only another key that nothing references.
- Each Sevalla site sets `DOCS_OBJECTS_ORIGIN` to its bucket's public URL.
- The bucket keys are available only to F1's `upload` job, the prod keys through a protected GitHub environment. They are never available to pull-request or test workflows, or to a job that runs release-branch content.
- `public/` is append-only for now. Old objects keep resolving the images they reference from the shell.

### D12. Local preview

The local preview combines what the working tree builds with the objects already in the non-production bucket:

1. `npm run build` builds the shell with the preview lines into `out/`, and runs the same checks as any build. It builds no published line. With `DOCS_OBJECTS_ORIGIN` set to the non-production bucket (in `.env.local`), its `_redirects` proxies every published line to its object, as a deployed shell's does.
2. `npm run serve` (`scripts/serve.ts`) serves `out/` as Sevalla does: files first, Pretty URLs, then `out/_redirects`, first match wins, a `200` to a full URL proxied, `Header:Accept=` conditions honoured.
3. `npm run dev` renders the same set as `npm run build`: the shell and the preview lines. It reads no `_redirects`.

Reading `localhost:8080`:

- `/ecosystem/...`, `/resources/...` and `/<collection>/preview/...` come from the working tree.
- `/<collection>/vX.Y/...` come from the line's object in the bucket, and `/<collection>/latest/...` and the version-less paths redirect to the current line, through the local build's own rules.

Rejected first: serving `out/` with a plain static server that fetches every missing path from a deployed non-production site. It needs a site already on this model, which does not exist before the cut-over, and it hides the local build's own rules.

The preview line keeps the name `preview` rather than a guessed next version. The next release may be a patch, a minor or a major, so a guessed number could not be trusted in aliases, in D6, or in the switcher. `latest` keeps pointing at the last released line, and the switcher labels the preview line as `preview`, as #6057 already does.

Accepted losses:

- `serve` reproduces Sevalla's routing, not its CDN: cache, compression and headers on proxied responses are checked on a test site.
- Offline, only the shell and the preview lines are served.

### D13. Images travel with their line

There are two places for an image, each with its own role:

- **An image of a versioned page** sits beside its MDX in `packages/<pkg>/docs/users/` and is referenced relatively (`![Diagram](./diagram.png)`).
  - `src/lib/remark-line-images.ts` rewrites the reference to the image's stable path inside the line, mirroring the source layout: `/sdk/v0.25/guide/diagram.png`. It runs before Fumadocs' `remarkImage`, which would otherwise turn the path into a bundler import.
  - `scripts/copy-line-images.ts` copies the images of every line the build renders to that path under `public/` before `next build`, as gitignored build output. Next copies them into `out/`, inside the line's object.
  - The image is versioned and immutable with its line, and it never enters the committed `public/`. The materializer already copies the whole documentation root, so the image travels with the line.
- **A site-wide image** stays in `public/` and is referenced absolutely (`/screenshots/x.png`). Examples are logos, OG images, and images on unversioned pages. The shell serves it, and `public/` stays append-only (D11).

The Markdown twin and the corpora are generated from the same rewritten source, so they name the same absolute URL, which resolves.

`check-links.ts` resolves `img[src]`, so a missing image fails the build.

The rule that a versioned page uses relative images is a documented convention for now, not a check.

Alternative rejected: every image in `public/`. `public/` would grow with every release and never shrink, an image would have no owning line, and a later edit to a shared file would silently change old versions.

### D14. One static social image per collection

The dynamic Open Graph route is removed. Today `og/docs/[...slug]` renders a PNG with each page's title and description through `next/og`, about 400 KB per page. It is built from three parts:

- the route itself;
- the `qvac-doc-og.tsx` template;
- the font loader.

Since #6062 it renders for the current line only. Under objects it would need four things:

- a new filter, because the folder group is gone;
- every page of every object rendered, which slows each build and adds tens of MB to every object and both buckets;
- one more `_redirects` rule per line;
- a decision on what a displaced line shows.

What replaces it:

- **Every page uses its collection's static image from `public/`.** This is the fallback #6062 introduced for older lines (`og-sdk-main.png`, `og-cli.png`). A collection without its own image, and any new package, uses `og-welcome.png`. Adding a collection image is one file in `public/` and one map entry.
- **A page's `ogImage` front matter still overrides it.** Fifteen pages use it today, all pointing at static images in `public/`.
- **`og:title` and `og:description` stay per page.** Slack, LinkedIn, X and Discord render them as text beside the image.

- **Old image URLs keep resolving.** Social platforms cache `/og/docs/...` URLs already shared, so one rule, `/og/docs/*  /og-welcome.png  301`, sends them to the default image.

Accepted loss: the page title is no longer drawn inside the image.

Alternative rejected: keeping per-page rendering inside each object. It costs build time, storage and a routing rule per line, for a title the card already shows as text.

## Risks / Trade-offs

- [Sevalla's `_redirects` may have a rule limit. The design needs three rules per line, which means hundreds to low thousands at scale.] → Asked Sevalla support. If the limit is too low, rules have to be consolidated or the limit raised. The placeholder fallback contradicts D1.
- [Bare dotted paths (`/sdk/v0.25/guide`) do not take Markdown negotiation, because the `303` rules need the trailing slash. Before this change, the latest line's bare paths were spared by Pretty URLs. Now they are dotted too.] → The negotiation rules could gain splat-based bare forms. Verify on test 1 first.
- [RSC payloads (`index.txt`, `__next.*.txt`, `?_rsc=`) through the proxy: status, `Content-Type`, compression. A failure makes Next fall back to a full reload on every sidebar click, which brings back the sidebar bug class inside a line.] → The first check on test 1, before anything else.
- [Every shell deploy resets the proxy cache, so the first request for each page after a pin merge is slower.] → The bucket's CDN cache absorbs it. Measure on test 1.
- [Collection switches and line switches repaint the whole page.] → Accepted (D8). The chrome is identical across builds, and links are plain anchors.
- [Search ranking built on version-less URLs moves to versioned URLs, and restarts on each minor.] → Accepted (D2). The `302`s keep inbound links working, and sitemaps list only canonical URLs.
- [Old objects keep the layout they were built with.] → Release-shaped data is read at runtime (D8). A visual change is rolled out by rebuilding each line locally (D7b).
- [A missing key inside a valid line returns R2's raw 404.] → Accepted for now (Non-Goals).
- [F1's new `upload` job adds bucket credentials to a reviewed workflow.] → It runs no release-branch code, it validates every key it writes, and the prod keys sit behind a protected environment. It still needs its own security review.
- [Switching lines loses client-side navigation.] → Accepted. It is the price of separate builds.

## Migration Plan

This pull request is the cut-over. The seven in-place folders leave `main` in it.

1. Implement the build targets, packaging, upload, routing, aliases, switcher, link checker and F1 changes.
2. Build and upload the seven in-place lines from a workstation (D7b), against the non-prod bucket.
3. Deploy this branch to test 1 in shell mode, with `DOCS_OBJECTS_ORIGIN` set to the non-prod bucket. Run the test-site checks:
   - RSC payloads first: status, `Content-Type`, compression, and soft navigation within a line;
   - the two keys of a page, and the slash forms reaching the bare key;
   - `_next` and `.css` assets;
   - Accept on proxied pages, including the dotted root;
   - the `latest` and version-less aliases, including `.md`, the bare collection root, and two-hop negotiation;
   - shell files under a catch-all;
   - `_headers` on proxied responses;
   - the `301` after the splat not looping;
   - root `.md` twins;
   - `robots.txt` and the empty sitemap index on a non-indexing site;
   - the shell deploy resetting the proxy cache;
   - every URL in production's current sitemap still resolving.
4. In the same pull request:
   - tag each in-place line's last commit on `main`;
   - rewrite each entry as `{version, ref: <tag>, sha, root: <folder>, object: <id>}`;
   - remove `inPlace` from the versions-file schema, from `update-pins.ts` and from the materializer (decided 2026-12-02). No in-place line remains, and no build renders published lines from the working tree;
   - remove the seven folders;
   - remove the build path that renders every published line, make `build` and `dev` build the shell with the preview lines, and point `serve` at the origin site;
   - set every Sevalla site's build command to `build:shell`;
   - rewrite `docs/gitflow.md`, `docs-workflow.md`, `README.md` and `.env.example` in place.
5. Upload the seven objects to the prod bucket from a workstation. Set `DOCS_OBJECTS_ORIGIN` on every Sevalla site.
6. Merge. Staging serves the shell. Check it, then promote with `promote-docs-production.yml`.

Rollback: revert the merge on `main` and promote again. Objects are never overwritten, so nothing in the buckets needs undoing.

## Open Questions

- **The `_redirects` rule limit.** Pending Sevalla support.
- **`public/llms.txt`.** It coexists with the `llms.txt` route. Check whether it is stale, then fix or remove it.
