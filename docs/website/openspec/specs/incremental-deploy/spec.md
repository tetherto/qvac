# incremental-deploy Specification

## Purpose
TBD - created by archiving change incremental-docs-deploy. Update Purpose after archive.
## Requirements
### Requirement: A published line is an immutable object built on its own

Every published page of a versioned collection SHALL be served from an object. An object is the build of exactly one documentation line. An object MUST be built from that line's own source, without rendering any other line. It MUST keep full URL paths and carry its own build assets. An object's storage key SHALL be derived from its content: the line source revision, the site source revision, and whether the line was the latest when it was built. An object, once uploaded, MUST NOT be modified or overwritten.

#### Scenario: An object holds one line

- **WHEN** the object for SDK `v0.24` is built
- **THEN** it contains every page of that line under `sdk/v0.24/` and no page of any other line or collection

#### Scenario: A rebuild produces a new object

- **WHEN** a line is rebuilt from a new source revision
- **THEN** the result is stored under a new id, and the object it replaces is left unchanged

#### Scenario: Build cost does not grow with the line set

- **WHEN** a collection gains another line
- **THEN** the build of any existing object, and of the shell, renders no more pages than before

### Requirement: The site deploy is a shell that grows with collections, not lines

The deploy built by the hosting provider SHALL hold only:

- the unversioned collections;
- the root and collection-level agent files;
- the sitemap index;
- `public/`;
- the routing and header configuration.

It MUST NOT render any page of a versioned line. Its build MUST NOT read the object store.

#### Scenario: The shell holds no versioned page

- **WHEN** the shell is built
- **THEN** its output contains no page under a versioned collection's line paths

#### Scenario: The shell builds without the bucket

- **WHEN** the shell is built with no access to the object store
- **THEN** the build succeeds

### Requirement: The versions file points each line at its object

Each published line entry in `versions/<software>.json` SHALL name the id of the object that serves it. The shell's routing SHALL be generated from those ids and from the environment's object origin, and MUST NOT be edited by hand. Publishing, republishing, or rolling back a line SHALL consist of changing that id and deploying the shell.

#### Scenario: Republishing is a pointer change

- **WHEN** a line's entry is changed to a new object id and the shell is deployed
- **THEN** the line's URLs serve the new object, with no cache purge and no object overwritten

#### Scenario: Rollback is a revert

- **WHEN** the change that set a new object id is reverted and the shell is deployed
- **THEN** the line's URLs serve the previous object again

#### Scenario: Each environment uses its configured store

- **WHEN** the same versions file is deployed to production and to staging
- **THEN** production proxies to the production store and staging to the non-production store

#### Scenario: Environments outside production share one store safely

- **WHEN** a test site and staging both read the non-production store, and a test upload is made
- **THEN** no object staging references is changed

### Requirement: Versioned URLs are proxied to their object without changing

The shell SHALL proxy every URL of a published line to that line's object. The proxied URL MUST stay the URL the reader requested.

Every URL the site serves for a line SHALL keep resolving as it did before this change:

- a page with or without its trailing slash;
- the line root;
- a page's Markdown twin, including the line root's twin, which lies outside the line's path prefix;
- Markdown negotiation by `Accept` header;
- the line's agent files;
- build assets.

A file present in the shell SHALL take precedence over the proxy for the same path.

#### Scenario: A versioned page resolves through the proxy

- **WHEN** `/sdk/v0.24/js-ts-sdk/` is requested
- **THEN** it answers `200` with that line's page, and the address does not change

#### Scenario: The latest line is proxied like any other

- **WHEN** `/sdk/v0.25/js-ts-sdk/` is requested and `v0.25` is the latest line
- **THEN** it answers `200` from the `v0.25` object

#### Scenario: A bare dotted path resolves

- **WHEN** `/sdk/v0.24/js-ts-sdk` is requested
- **THEN** it answers `200` with the same page, whose canonical URL is the trailing-slash form

#### Scenario: The line root without its slash is redirected once

- **WHEN** `/sdk/v0.24` is requested
- **THEN** it answers `301` to `/sdk/v0.24/`, which answers `200` with no further redirect

#### Scenario: The line root's Markdown twin reaches its own line

- **WHEN** `/sdk/v0.24.md` is requested
- **THEN** it serves the `v0.24` root's Markdown, not the latest line's

#### Scenario: Markdown negotiation reaches the object

- **WHEN** `/sdk/v0.24/js-ts-sdk/` is requested with `Accept: text/markdown`
- **THEN** it answers `303` to the page's `.md` twin, which the object serves

#### Scenario: A shell file wins over the line's proxy

- **WHEN** `/sdk/versions.json` is requested
- **THEN** it is served from the shell

#### Scenario: A malformed routing file fails the build

- **WHEN** the generated routing contains a rule the provider would reject
- **THEN** the build fails and names the rule

### Requirement: A line is published by the pin workflow and a pin pull request

A line SHALL be published by the documentation pin workflow. The workflow runs when a change merges into a release branch, and can also be dispatched by hand. It covers both a package's release branch and a release-train branch. It MUST build only the objects that publication changes:

- each line the branch moves;
- for a new line, the displaced line, so it stops stating that it is the latest.

It MUST upload those objects to both stores and open one pull request to `main` that changes only versions files. The job that builds from the release branch's content MUST hold no write credential. The object store keys MUST be held only by a job that runs no code from the release branch and that writes only keys under the objects the pin names. The workflow that holds them MUST run only as `main`, from `main`'s copy of its file: a push to a release branch starts it without running a copy the branch carries.

#### Scenario: A new minor publishes two objects

- **WHEN** the release pull request of a new minor merges into its release branch
- **THEN** the workflow uploads the new line's object and a rebuilt object for the displaced line, whose URLs are unchanged, and opens one pin pull request

#### Scenario: A patch republishes one object

- **WHEN** a patch to the latest line merges into its release branch
- **THEN** the workflow uploads one new object for that line, and the pin pull request changes only that line's entry

#### Scenario: A docs-only correction republishes its line

- **WHEN** a docs-only pull request merges into an older line's release branch
- **THEN** the workflow uploads a new object for that line, opens a pin pull request, and no package is published

#### Scenario: Nothing is served before the pin merges

- **WHEN** the objects are uploaded and the pin pull request is still open
- **THEN** no published URL serves them

#### Scenario: Merging the pin deploys staging, and production is promoted separately

- **WHEN** the pin pull request is merged
- **THEN** staging serves the line, and production serves it only after promotion, with no object copied between stores

#### Scenario: Release-branch content never meets a write credential

- **WHEN** the workflow builds a line from its release branch
- **THEN** the job doing so holds no token that writes the repository or a store

#### Scenario: An edited workflow on a release branch never receives the store keys

- **WHEN** someone with write access pushes a `release-*` branch that carries an edited copy of the pin workflow
- **THEN** the run that follows uses `main`'s copy, and no job running the branch's copy is granted the environment that holds the store keys

### Requirement: Version-less and `latest` paths are generated aliases of the latest line

For each versioned collection, the shell SHALL answer the version-less paths and the `latest` paths with a temporary redirect to the same path in the latest line. That covers every path below the collection, the collection root, and the root's Markdown twin. The redirect target MUST be generated from the versions file. The aliases MUST be placed after every line's own rules, so they never capture a versioned path. A file present in the shell under the collection's path SHALL take precedence over the alias.

#### Scenario: A version-less page redirects to the latest line

- **WHEN** `/sdk/js-ts-sdk/` is requested and `v0.25` is the latest line
- **THEN** it answers `302` to `/sdk/v0.25/js-ts-sdk/`

#### Scenario: The `latest` alias redirects to the latest line

- **WHEN** `/sdk/latest/js-ts-sdk/` is requested
- **THEN** it answers `302` to `/sdk/v0.25/js-ts-sdk/`

#### Scenario: Publishing a new minor moves the alias

- **WHEN** `v0.26` is published and the shell is deployed
- **THEN** `/sdk/latest/js-ts-sdk/` answers `302` to `/sdk/v0.26/js-ts-sdk/`, and `/sdk/v0.25/js-ts-sdk/` still answers `200`

#### Scenario: A collection-level shell file is not aliased

- **WHEN** `/sdk/llms.txt` is requested
- **THEN** it is served from the shell, with no redirect

### Requirement: Production never references an object its store lacks

Production SHALL read objects from a store used by no other environment. Staging and the test sites SHALL share one non-production store. Every object id a production deploy references SHALL already exist in the production store when that deploy goes live. Keys that write to the production store MUST NOT be available to pull-request or test workflows.

#### Scenario: Promotion serves every line

- **WHEN** `main` is promoted to production
- **THEN** every line URL resolves in production, with no missing object

#### Scenario: Test workflows cannot write production

- **WHEN** a pull-request or test workflow runs
- **THEN** it has no credential that writes the production store

### Requirement: Indexing is decided by the shell, per site

An object SHALL be built identically for every site that serves it, as an indexable production page with its canonical URL on the production origin. Whether a site may be indexed SHALL be decided by the shell alone. A site not configured for indexing MUST serve a `robots.txt` that disallows every path, and a sitemap index that lists no sitemap.

#### Scenario: A staging deploy is not crawlable

- **WHEN** `robots.txt` and `sitemap.xml` are fetched from staging
- **THEN** `robots.txt` disallows every path and the sitemap index lists no sitemap

#### Scenario: Production advertises every line

- **WHEN** `sitemap.xml` is fetched from production
- **THEN** it is a sitemap index listing the shell's sitemap and one sitemap per published line, each listing only canonical versioned URLs

### Requirement: The local preview builds only the shell and the unreleased lines

The local build, the development server and the pull-request checks SHALL build the shell together with each versioned collection's unreleased line, at `/<collection>/preview/`, and no published line. The local static server SHALL serve that build applying its routing rules as the hosting provider does, proxying each published line to its object in the configured non-production store, so published lines and aliases are viewable beside the working tree without being built and without any deployed site. No build SHALL render every published line at once.

#### Scenario: A local build renders no published line

- **WHEN** `npm run build` is run on `main`
- **THEN** `out/` holds the shell and the preview lines, and no page under a published line's path

#### Scenario: Published lines are viewable in the local preview

- **WHEN** the build knew the non-production store's origin, `npm run serve` is running, and `/sdk/v0.25/js-ts-sdk/` is requested
- **THEN** the page is answered from the line's object in that store

#### Scenario: Aliases redirect in the local preview

- **WHEN** `npm run serve` is running and `/sdk/latest/js-ts-sdk/` is requested
- **THEN** it answers `302` to the same page in the current line

#### Scenario: The working tree wins in the local preview

- **WHEN** `npm run serve` is running and `/sdk/preview/js-ts-sdk/` is requested
- **THEN** the page is served from the local build

#### Scenario: The preview line is not given a version number

- **WHEN** the unreleased line is rendered in any preview
- **THEN** it is addressed as `preview`, and `latest` still redirects to the last released line

### Requirement: A line's images travel with the line

An image used only by a versioned page SHALL live beside that page's source in the package's documentation folder, and SHALL be referenced by a relative path. The build MUST place it inside the line's object, so it is versioned and immutable with the line and never added to `public/`. The page's Markdown twin and every corpus that carries the page MUST reference the image by an absolute URL that resolves. A site-wide image MAY stay in `public/` and be referenced absolutely.

#### Scenario: A relative image is served from the line's object

- **WHEN** a page of `v0.25` references `./diagram.png` and is requested
- **THEN** the image resolves from the `v0.25` object, and no file is added to `public/`

#### Scenario: The Markdown twin's image resolves

- **WHEN** the Markdown twin of that page is fetched
- **THEN** it references the image by an absolute URL inside `/sdk/v0.25/`, and that URL answers `200`

#### Scenario: An older line keeps its image after a release

- **WHEN** `v0.26` replaces the diagram with a new one and is published
- **THEN** the `v0.25` page still shows the diagram it was published with

#### Scenario: A missing image fails the build

- **WHEN** a page references an image that does not exist
- **THEN** the build fails and names the page and the image

### Requirement: Social images are static per collection

Every page SHALL declare as its social image a static image owned by its collection and served from the shell's `public/`, unless the page's front matter names its own image. No build SHALL render a social image per page. A collection without its own image SHALL use the site's default image. Each page MUST still declare its own title and description for social previews.

#### Scenario: A page uses its collection's image

- **WHEN** an SDK page without `ogImage` is rendered
- **THEN** its social image is the SDK collection image, and its social title and description are the page's own

#### Scenario: Front matter overrides the collection image

- **WHEN** a page sets `ogImage: /og-sdk-installation.png`
- **THEN** its social image is `/og-sdk-installation.png`

#### Scenario: No per-page image is built

- **WHEN** an object or the shell is built
- **THEN** its output contains no generated social image

### Requirement: Lines that predate per-package docs stay rebuildable after leaving `main`

A line whose documentation was published in place on `main` SHALL be convertible to a pinned entry. The entry names:

- a tag on the last commit that holds the line's folder;
- that commit;
- the folder as the line's documentation root.

After conversion, the folder MUST be removable from `main`, and the line MUST still be buildable as an object from the tag.

#### Scenario: A converted line rebuilds from its tag

- **WHEN** an in-place line has been converted to a pinned entry with a documentation root and its folder removed from `main`
- **THEN** building its object from the entry produces the same pages the folder produced

