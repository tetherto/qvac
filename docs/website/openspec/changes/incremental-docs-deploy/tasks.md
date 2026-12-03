## Implementation strategy

Each numbered group below is one commit. For each group:

1. Implement every item of the group.
2. Leave the changes staged, without committing.
3. Stop for the human to review the changed files and commit them.
4. Mark the group's items done, then start the next group only after that commit.

## 1. Versions file and materializer

- [x] 1.1 Add the optional `object` and `root` fields to the line entry schema in `src/lib/versions-file.ts`, with tests
- [x] 1.2 Make `scripts/materialize-lines.ts` do two things:
  - honor a per-line `root`;
  - accept `--only <software>@<line>`
- [x] 1.3 Read which line is the latest from the versions file instead of the `(vX.Y)` folder group, in `src/lib/content-line.ts` and its callers, with tests. The folder name itself is unchanged here, so the URLs stay as they are

## 2. Build targets

- [x] 2.1 Read `DOCS_BUILD_TARGET` (`shell`, `object`), `DOCS_OBJECT` and `DOCS_INCLUDE_PREVIEW` in one module shared by the config files and routes
- [x] 2.2 Scope `defineDocs` `files` in `source.config.ts` by target
- [x] 2.3 Set `assetPrefix` to the line's prefix in `next.config.mjs` for object builds
- [x] 2.4 Gate every route by target (shell-only, object-only, both). A dynamic route a target does not render is left out with a second extension (`route.shell.ts`, `route.line.ts`) and `pageExtensions`, because `output: 'export'` refuses a dynamic route that generates no path
- [x] 2.5 Add `build:shell` (no preview lines) and `build:object` scripts in `package.json`. Keep today's `build` pipeline until the cut-over
- [x] 2.6 Make `serve` apply `out/_redirects` as Sevalla does, proxying published lines to the object store (`scripts/serve.ts`)

## 3. Versioned URLs for every line

- [x] 3.1 Serve every line, the latest included, under `/<collection>/vX.Y/`, and emit canonical URLs at that path:
  - write the latest line into a plain `vX.Y` folder, in `versions.ts` and the materializer;
  - rename the in-place `(vX.Y)` folders to `vX.Y`
- [x] 3.2 Extend `src/lib/remark-line-links.ts` to resolve authored version-less links, in HTML and Markdown alike:
  - same collection → the page's own line, the latest included;
  - another versioned collection → the highest published line satisfying the dependency range in the line's own `package.json` (`dependencies`, `peerDependencies`), else its `latest` alias;
  - unversioned → unchanged
- [x] 3.3 Test the cross-collection cases: a dependency with a satisfied range, no dependency, and a range no published line satisfies
- [x] 3.4 Link each collection-bar entry to its `latest` alias, and point the trail's collection entry at the page's own versioned line index
- [x] 3.5 Render every link that leaves the current build as a plain `<a>`:
  - the collection bar;
  - the switcher;
  - cross-collection links;
  - shell ↔ object links

  Keep Next `Link` and the prefetch policy in `src/app/provider.tsx` for links inside one build
- [x] 3.6 Verify that `custom-tree.ts` builds platform-package entries from the versions files, not from pages
- [x] 3.7 Make `custom-tree.ts` build sidebars only for the lines the build target holds: every line in a build of every line, the object's own line in an object build, and the preview lines in a shell. Today `lineChildren` throws for every declared line absent from the page tree, which stops every shell and object build

## 4. Line switcher

- [x] 4.1 Stop embedding every line's page list in `(docs)/layout.tsx`. The layout passes only the lines its own build holds, which is one line in an object build
- [x] 4.2 Load the line list from `/<collection>/versions.json`, and resolve the equivalent page from the target line's `urls.json` with fallback to the line index, in `src/lib/lines.ts` and `components/line-switcher.tsx`
- [x] 4.3 Remove the build-time validation of switcher destinations

## 5. Routing

- [x] 5.1 Generate the per-line proxy rules in `src/lib/line-redirects.ts` from the versions files, the `object` ids and `DOCS_OBJECTS_ORIGIN`. Every line gets, in order:
  - a splat;
  - a bare-root `301`;
  - a root `.md` rule
- [x] 5.2 Generate each collection's `302` aliases after its lines:
  - `latest/*`;
  - `latest.md`;
  - the root `.md`;
  - the version-less catch-all;
  - the bare collection root

  Place the dropped-page rules before them
- [x] 5.3 Add the generated markers for line rules and aliases to `public/_redirects`, and extend the Markdown negotiation rules to depth 7
- [x] 5.4 Adapt `scripts/check-redirects.ts` to proxy targets, and fail on any rule the provider would reject
- [x] 5.5 Add tests for rule order, the dotted-root cases, and alias placement after every line rule

## 6. Agent and SEO artifacts

- [x] 6.1 Turn `/sitemap.xml` into a sitemap index generated from the versions files, listing canonical versioned URLs only, and remove the duplicate-entry workaround
- [x] 6.2 Emit each object's `sitemap.xml`, and build objects as indexable production pages regardless of `DOCS_ALLOW_INDEXING`
- [x] 6.3 On a shell without `DOCS_ALLOW_INDEXING=true`, serve a `robots.txt` that disallows every path and a sitemap index with no children
- [x] 6.4 Extend `[collection]/llms-full.txt` to the unversioned collections
- [x] 6.5 Delete the root `llms-full.txt` route and add `/llms-full.txt /llms.txt 301`
- [x] 6.6 Update the dependents of the root corpus (there is no `_headers` file in the repo, so no `Link` entry to drop):
  - drop the root corpus entry from `src/lib/for-ai-menu.ts` and `tests/for-ai-menu.test.ts`;
  - drop the `Link` entry from `_headers`;
  - point the guidance line in the `llms.txt` route to the per-collection corpora;
  - update `check-artifacts.ts`
- [x] 6.7 Check `public/llms.txt` against the `llms.txt` route, then fix or remove it
- [x] 6.8 Copy each relatively referenced image of a line to its stable path inside the line, in the source layout
- [x] 6.9 Rewrite relative image paths to those absolute URLs in the Markdown twins and the corpora, with tests
- [x] 6.10 Make `getPageImage` return the page's `ogImage` or its collection's static image, with `og-welcome.png` as default. Remove:
  - the `og/docs/[...slug]` route;
  - `src/lib/qvac-doc-og.tsx`;
  - `src/lib/qvac-doc-og-fonts.ts`;
  - their tests

  Add `/og/docs/*  /og-welcome.png  301` to `public/_redirects`

## 7. Link checking

- [x] 7.1 Write `scripts/check-links.ts`. It reads `out/**/*.html` (`a[href]`, `img[src]`) and resolves internal URLs against:
  - the build's pages and `public/`;
  - the unversioned pages;
  - other lines' `urls.json`, with `latest` links resolved against the latest line

  Share the resolver with `check-artifacts.ts`
- [x] 7.2 Remove `@vahor/next-broken-links` from `package.json` and the lockfile, and call `check-links` from every build script
- [x] 7.3 Run `check-artifacts`, `check-navbar-links` and `check-breadcrumb-row` per build target

## 8. Object packaging and upload

- [x] 8.1 Write `scripts/build-object.ts`. It:
  - moves `_next` under the prefix;
  - keeps only the object's paths;
  - emits `urls.json` (the line's `sitemap-line.xml` is rendered by its own route);
  - computes the id from the line sha, the site sha, and the latest flag;
  - writes `dist-objects/<id>/`
- [x] 8.2 Write `scripts/upload-object.ts`. It:
  - uploads two keys for each HTML page, `X/index.html` and `X` (the store's public endpoint answers no key ending in a slash);
  - sets an explicit `Content-Type` per key;
  - refuses keys outside `<collection>/<version>/<id>/`;
  - skips an id that already exists;
  - reads the bucket keys from the environment
- [x] 8.3 Add unit tests for the key layout, the `Content-Type` mapping and the id computation

## 9. Pin workflow

- [x] 9.1 Make `scripts/update-pins.ts` write each moved line's `object` id, and the displaced line's new id on a new minor, with tests
- [x] 9.2 In `docs-pin-update.yml`, make the `pin` job build the moved lines' objects, plus the displaced line on a new minor, instead of the whole site. Hand them to the next job as an artifact
- [x] 9.3 Add an `upload` job between `pin` and `publish`:
  - it runs `main`'s upload script on the artifact;
  - it validates every key against the lines the pin commit names;
  - it uploads to both buckets, with the production keys from a protected environment
- [x] 9.4 Extend the `publish` job's versions-file validation to accept `object` on moved lines, and an `object`-only change on the displaced line
- [x] 9.5 Rewrite the workflow's header comment and `docs-workflow.md` for the new flow

## 10. Test-site verification

- [x] 10.1 Build and upload the seven in-place lines to the non-prod bucket from a workstation
- [x] 10.2 Deploy this branch to test 1 in shell mode, with the seven object ids and `DOCS_OBJECTS_ORIGIN` set to the non-prod bucket
- [x] 10.3 Run the test-site checks in the design's Migration Plan, step 3, RSC payloads first, and record the results in the pull request. Passed on test 1, except the proxy cache reset on redeploy, not yet observed

## 11. Cut-over

- [x] 11.1 Tag each in-place line's last commit on `main`, and rewrite its entry as `{version, ref: <tag>, sha, root: <folder>, object: <id>}`. The tags are created locally on the commit that last holds the folders; they must be pushed before the merge
- [x] 11.2 Remove the seven in-place folders from `content/docs/`
- [x] 11.3 Remove `inPlace` from the schema in `src/lib/versions-file.ts`, from `scripts/update-pins.ts`, from the materializer, and from their tests
- [x] 11.4 Make `build` and `dev` build the shell with the preview lines, remove the path that renders every published line, and point `docs-website-pr-checks.yml` at that build
- [x] 11.5 Rewrite in place the affected sections of `docs/gitflow.md`, `docs-workflow.md`, `README.md` and `.env.example`. In `docs-workflow.md`, state the image convention: relative images beside the page for versioned content, `public/` for site-wide images
- [ ] 11.6 Upload the seven objects to the prod bucket from a workstation. Before the merge, set on every Sevalla site:
  - `DOCS_OBJECTS_ORIGIN`;
  - the build command `build:shell`
