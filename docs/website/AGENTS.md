# Documentation website guidance

Use [`README.md`](README.md), the current manifest, and website configuration as the
source of truth for the framework, build, and deployment behavior.

- Write user-facing content in English.
- Keep website source changes under this package.
- Write the documentation of a package beside its code, in the documentation root
  that its versions file declares (`versions/<name>.json`, first entry of `paths`,
  e.g. `packages/sdk/docs/users/`). Never edit the copies materialized under
  `content/docs/`.
- Write under `content/docs/` only what belongs to the whole ecosystem, plus what
  has not moved into its package yet: some addon pages and the published lines
  held in place.
- Create every page inside a collection: a group of pages that owns a URL
  namespace. The collection of a package is at the `path` of its versions file;
  the one of a `platform` package is a subcollection of `ecosystem`. A collection
  that documents no package is an unversioned folder under `content/docs/`
  (`ecosystem`, `resources`). No `.mdx` file sits directly under `content/docs/`.
- Use the OpenSpec project in `openspec/` for changes to the website and to how
  the documentation is produced. Each capability has its own spec.
- Rewrite pages in place when guidance changes. Remove superseded instructions
  instead of accumulating corrections or chat-derived notes.
- Keep examples executable, public-facing, and free of private infrastructure or
  internal document identifiers.
- Run the narrowest relevant generation, formatting, link, and build checks from
  this package's manifest before handoff.
