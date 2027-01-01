---
name: qv-sdk-changelog
description: Generate changelogs for SDK pod packages using tag-based GitFlow. Use when preparing a release, generating changelog, or creating CHANGELOG_LLM.md.
---

# SDK Changelog Generation

Generate changelogs for SDK pod packages following the monorepo GitFlow.

## When to use this skill

**Applies to SDK pod packages** whose paths are owned by `.github/teams/sdk.json`.

**Use when:**

- Preparing a release for any SDK pod package
- User asks to generate changelog
- User asks to create human-readable/presentable changelog
- User asks to generate CHANGELOG_LLM.md
- User invokes `/qv-sdk-changelog`

## Workflow

Every step is mandatory. Do **not** ask the user whether to do `CHANGELOG_LLM.md` or
`NOTICE` — they are part of this skill and always run.

### Step 1: Identify Target Package

If the user doesn't specify, ask which SDK pod package they want to generate a changelog for.

Package slugs match git tags (`sdk`, `inference`, `sdk-tools`, `ai-sdk-provider`, `opencode-plugin`, `openclaw-plugin`, …). Directory resolution (including `plugins/*`) is in `scripts/sdk/package-paths.cjs`, along with the `cli-v0.22.0` tag and `packages/cli` history that `sdk-tools` falls back to until it has a tag of its own.

**On a release train** (`qv-release-train`), run this once per train package;
the changelogs land on the one train branch. Step 7 differs
there.

**`sdk` and `inference` are lockstep on major.minor.** Two changelogs, two
releases, engine first: `--package=inference` for `release-inference-<x.y.z>`,
then `--package=sdk` for `release-sdk-<x.y.z>`. Both notes for the same `x.y.z`
use one `--base-version`: the last lockstep version already shipped (patch or
`.0`). Splitting them (inference from the previous `.0`, SDK from a later
patch) duplicates patch notes and makes the files disagree.

The SDK is the consumer-facing full notes. `--package=sdk` also scans
`packages/inference`, `packages/sdk-python`, `packages/sdk-kotlin` and
`packages/sdk-swift` (`CHANGELOG_EXTRA_SCAN_DIRS` in
`scripts/sdk/package-paths.cjs`). The Python client (`tetherto-qvac-sdk`), the
Kotlin client (`io.tether:qvac-sdk-kotlin` and the `io.tether:qvac-sdk-android`
AARs) and the Swift client (the `tetherto/qvac-sdk-swift` package) ship at the
SDK's version and have no changelog of their own; their PRs land in the SDK
notes, and their release artifacts attach to the SDK's GitHub release, whose body is
`packages/sdk/CHANGELOG.md`. The inference changelog is the engine-only slice
of that same set. A patch on either side is one release of its own.

**Working branch (when cutting from a release line):** use
`chore/<pkg>-<x.y.z>-changelog` (e.g. `chore/sdk-0.17.0-changelog`). Do **not**
name the head `release-*`: the sdk-tools / ai-sdk-provider / plugin publish
workflows trigger on push to `release-*` and publish to npm. The release cut itself must be
three-part `release-<pkg>-x.y.z`. Full rules live in
`qv-sdk-pr-create` → "Release PR branch naming".

### Step 2: Fetch Tags and Resolve Base

Tags live on the **upstream** remote (tetherto/qvac), not the contributor's fork.
The script fetches from `upstream` first, falling back to `origin`.

**The base is the published commit of the version this release supersedes.**
The generator reads it with `npm view <pkg>@<base-version> gitHead` and lists
the PRs in `git log <gitHead>..HEAD` under the package's scan directories,
minus PRs that earlier versions' notes already list.

- That range includes work merged to `main` while the previous release branch
  was open, which a base on the backmerge leaves out.
- Fixes cherry-picked onto an earlier release branch come back through `main`
  under their original PR numbers; the earlier notes exclude them.
- The clone must not be shallow (`git rev-parse --is-shallow-repository` is
  `false`); the generator exits non-zero otherwise.

**Nested worktrees:** `unset GIT_DIR GIT_WORK_TREE` before any git or changelog
command, or the generator runs against the parent repo.

**Pass `--base-version`** for `sdk` and `inference` (the same value on both)
and for any patch cut behind current. Without it the generator takes the
highest tag below the release version (minor: the previous `.0`). A renamed
package with no tag of its own uses its previous name's version, for example
`sdk-tools` 0.23.0 from `@qvac/cli@0.22.0`. `--base-commit` overrides all of
this and requires a commit that is an ancestor of `HEAD`; use it only when no
version of the package is on npm.

### Step 3: Generate Raw Changelog

```bash
node scripts/sdk/generate-changelog-sdk-pod.cjs --package=<name> --base-version=<version>
```

The script automatically excludes:

- PRs tagged `[skiplog]`.
- **Backmerge PRs** (subjects starting with `Backmerge` or `Merge release …`).
  Backmerges merge a release branch back into main; their content is already
  documented in the release branch's own changelog, so listing them here is noise.
- PRs whose title fails the SDK PR-format validator (these are warned, not silently
  dropped — fix the title and re-run, or surface to the PR author).

For `[mod]` PRs, the script extracts the `Added`/`Updated`/`Removed` model lists
from the PR body and renders them as **indented continuation lines beneath the
bullet** in `CHANGELOG.md` (each section on its own line — never inline as one
giant row). It also writes `models.md`.

`CHANGELOG.md` inline lines may stay at `MAX_INLINE_MODELS` (5) plus
`(and N more)`. **`models.md` is the full added/removed set** — never truncated.
PR bodies are often incomplete. When the export/constant diff from the published
version disagrees with `models.md`, list the difference in the hand-back with
that diff as evidence.

If this package's public API *is* those exported constants, removed names are
breaking even when the PR was only `[mod]`; one missing from `breaking.md` is a
hand-back proposal.

The extractor applies two policies (in this order):

1. **Companion entries are dropped.** Companions are auxiliary files that ship
   alongside a primary model but aren't independently usable — vocab files,
   lexicons, raw data shards, metadata blobs. The filter recognises constant
   suffixes (`*_LEX`, `*_VOCAB`, `*_DATA`, `*_METADATA`) **and** any free-form
   description containing the word "companion". Only first-class models reach
   the changelog.
2. **Entry-count suffixes are stripped.** `(N entries)` /
   `(N entries — short note)` decorations are removed from the displayed
   text — readers can follow the `models.md` link for exact counts.

After both filters, each section is trimmed to `MAX_INLINE_MODELS` (currently
**5**) entries, with `(and N more)` for the remainder. Example:

```
- Regenerate model registry. (see PR [#123](...)) - See [model changes](./models.md)
  Added: NMT_Q0F16, NMT_Q4_0 (and 12 more)
  Removed: MARIAN_OPUS_*
```

If after filtering a section is empty, it's omitted. If all sections are empty
the bullet emits with no continuation lines.

### After generate: published-version audit (mandatory)

`git log <base>..HEAD` is the generate range. It is not the consumer delta.

For **every** SDK pod package, after the raw files exist:

```bash
DIR=$(node -e "console.log(require('./scripts/sdk/package-paths.cjs').getPackageDir('<slug>'))")
PKG=$(node -e "console.log(require('./${DIR}/package.json').name)")
LAST=$(npm view "$PKG@<base-version>" gitHead)
git diff "$LAST" HEAD -- "$DIR"
```

`<base-version>` is Step 2's `--base-version` (the version this cut supersedes).
For the first `sdk-tools` release the base is `@qvac/cli@0.22.0`: use that for
`PKG@<base-version>`, and diff `packages/cli` from `$LAST` to the parent of the
commit that created `packages/sdk-tools`, then `packages/sdk-tools` from that commit on.
Do not `npm view "$PKG" version`: that is dist-tag `latest`, which is a
different line when you cut a patch behind current.

`sdk-v*` tags are not the published commit (`create-github-release.yml` omits
`target_commitish`, so the tag lands on `main`). `gitHead` is packed with the
tarball. Fail-stop if `npm view` cannot resolve. Diff `$DIR`, not
`package.json`: `exports`, serve/HTTP routes, and exported constants live in
source. That diff is the evidence for the cleanup pass below. A user-facing
add, remove or rename it shows that the notes lack goes in the hand-back as a
proposal; do not write it into the notes.

`--update-root-changelog` only — do not re-run a full generate.

**`--package=sdk` also audits the clients.** The Python, Kotlin and Swift clients are
built from the same commit as `@qvac/sdk`, so `$LAST` is their floor too. Their
hand-written code is in git; their generated types are made at build time from
the SDK's schemas, so the schemas' diff is theirs as well:

```bash
git diff "$LAST" HEAD -- packages/sdk-python packages/sdk-kotlin packages/sdk-swift
git diff "$LAST" HEAD -- packages/sdk/src/schemas packages/inference/src/schemas packages/sdk/scripts/contract
```

Changes to a client's public surface (Python wrappers and literals, Kotlin
client classes, the Swift friendly API, and the generated types a schema change
reshapes) belong in `api.md` and `breaking.md` under a `### Python client` /
`### Kotlin client` / `### Swift client` heading, with the example in that
language. One the generated notes lack goes in the hand-back as a proposal. A
generated type whose shape
changes (an enum that becomes a string, a renamed request field) is breaking
for that client even when the JS API only gained an option. Skip a client whose
own diff is tests, CI or build files only and whose types no schema change
reshapes.

A client that has not been published before has no floor: its section
announces the first release — artifact coordinates, supported targets, how to
add the repository — instead of a delta.

Then run the cleanup pass on the generated files and write `CHANGELOG_LLM.md`.

### Cleanup pass

The generator lists every PR that touched a package's scan directories since
the published `<base-version>`, and copies `breaking.md` and `api.md`
sections from PR bodies as they were at merge time. The cleanup pass fixes
four kinds of mistake in that output, in every file of `changelog/<version>/`.
Everything else stays as the generator wrote it: no rewording, reordering,
new sections, new examples, and no removals for other reasons.

1. **Entry for another package's change.** When a PR's change is in another
   package and its diff under this package is only README, docs, tests,
   fixtures, comments or message strings, remove the entry from this
   package's notes. Keep it when this package's users see the change through
   a dependency it runs (`sdk-tools` serve runs `@qvac/inference`). A PR whose
   change is in this package stays, docs and test PRs included.
2. **Same dependency bumped more than once.** Keep the last PR's entry and
   remove the others. Set its "before" to the value in `package.json` at the
   published `gitHead` and its "after" to the value at `HEAD`, and check every
   other version in it the same way. When a removed entry holds the only copy
   of a step users must take (for example an RPC protocol change), add that
   step to the kept entry.
3. **Fix to something added in this release.** When a `fix` PR's broken code
   is not in the published `gitHead`, remove its entry. Features stay, even
   when they extend something new in this release.
4. **Example written for another package.** In any package other than
   `sdk`, remove an `api.md` or `breaking.md` code block that imports from
   `@qvac/sdk` or calls a function this package does not export. Shell and
   `curl` blocks for this package's own commands stay. Do not rewrite it against the package; a package gets an
   example only when its PR body wrote one against that package.

Breaking changes outside a package's own `dependencies` stay: apps declare
`@qvac/fabric-android-arm64` and `@qvac/fabric-ios` themselves, so moving them
is breaking for SDK and inference users.

A `CHANGELOG.md` link to `api.md`, `breaking.md` or `models.md` goes only when
the section it points at was removed.

**Hand-back.** Before the caller commits, give a summary the caller can act
on in one read, in this order:

1. **Decisions needed**: only cases where one of the four mistakes is likely
   but the source does not settle it. One line each: package, PR, the question,
   your recommendation. Leave those entries as the generator wrote them. Do
   not list additions, rewordings or problems outside the notes here.
2. **One line per package**: entries kept, entries removed, edits made.
3. **Removals**, grouped by reason, with PR numbers only, for example
   "same-release fixes: #6424, #6438, #6446".

Name packages, files and PRs in full every time (`@qvac/sdk`
`breaking.md`, #6415); no shorthand letters or tables of codes. Give the full
detail (each edit's old and new text, each removal's file and
reason, the evidence for a proposal) only when the caller asks for it.
Leave out how the work was done and tooling problems that did not change the
notes. Report a problem only when the notes depend on it, in one line.

### Step 4: Generate CHANGELOG_LLM.md (mandatory)

Always run this step. Do not ask the user — it's part of the skill.

Author `CHANGELOG_LLM.md` from `changelog/<version>/` **after** the cleanup
pass, not from `git log`. Title and NPM line are this package (`@qvac/<pkg>`),
not always sdk.

See [references/changelog-llm-format.md](references/changelog-llm-format.md).

It says nothing the cleaned files do not say, and is a summary of them, not a
copy: one short paragraph per entry, code only for a breaking migration, and no
constant lists (they stay in `models.md`). Skip backmerges, automated bumps,
and entries that only repeat a previous release.

For `--package=sdk`, the Python, Kotlin and Swift client entries from the audit
keep their `### Python client` / `### Kotlin client` / `### Swift client`
headings under Breaking Changes
and New APIs, so a reader of one client finds its changes in one place.

After writing the file, rebuild the root aggregate so
`packages/<package>/CHANGELOG.md` picks up `CHANGELOG_LLM.md` (the aggregator
prefers it over `CHANGELOG.md`):

```bash
node scripts/sdk/generate-changelog-sdk-pod.cjs --package=<name> --update-root-changelog
```

Do **not** re-run a full generate after the published-version hand edits — that
overwrites `api.md` / `breaking.md` / `models.md`.

**Format the generated markdown (mandatory).** `CHANGELOG_LLM.md` is authored by
hand here, so it is the file most likely to carry markdown formatting issues that a
committed-file format check would later reject. Every SDK pod package uses prettier
(`format` = `prettier --check .`, `format:fix` = `prettier --write .`) with
`.prettierrc` set to `"prettier-config-holepunch"`. **Never `--no-config`.** CI
(`[inference] format`, `[sdk] format`, …) loads holepunch; `--no-config` or a
different parser (quote style, trailing commas) is the usual red we hit.

`npx prettier` fails with `Cannot find package 'prettier-config-holepunch'`
when that package is not resolvable, then either skips or formats with a
fallback CI rejects. **Never `--no-config`.** Do not `npm install` in a package
whose range names an unpublished lockstep dep (e.g. sdk waiting on inference) —
run `npx prettier` from a sibling that already has `node_modules`.

```bash
DIR=$(node -e "console.log(require('./scripts/sdk/package-paths.cjs').getPackageDir('<name>'))")
npx prettier --check "$DIR/changelog/<version>/**/*.md" "$DIR/CHANGELOG.md"
```

Scope those globs to **this package**. Do not run `changelog/**/*.md` from the
repo root or another package cwd — that walks every historical version folder.

If it reports problems, fix them — `npx prettier --write` on the same paths, or
`npm run format:fix` — and re-run the check until it passes clean. Do this before
moving on so the release commit carries only prettier-clean markdown.

**Downstream rendering note:** what you write here is what the public reads.
`CHANGELOG_LLM.md` is the body of the GitHub release for this version, and the
documentation site's sidebar links each line straight at it. Phrase every
headline as standalone reader-facing prose, not an internal category. **Keep
headings emoji-free** (e.g. `## Breaking Changes`, not `## 💥 Breaking
Changes`); the only allowed emoji is the `📦 **NPM:**` line. See the format
guide for the full rule.

### Step 5: Generate `announcement-post.txt` (mandatory)

Always run this step after Step 4. It produces a Slack-ready copy-paste post at
`packages/<package>/changelog/<version>/announcement-post.txt`.

The file is **gitignored** (`packages/*/changelog/*/announcement-post.txt`) — it's a
local working artifact, not a committed deliverable. Never `git add` it.

```bash
node scripts/sdk/generate-changelog-sdk-pod.cjs --package=<name> --generate-announcement-post
```

The script emits the short Slack template — header + three links + optional
breaking-changes block + footer. Per-section bullet lists are intentionally
omitted; readers follow the full-changelog link for the detail.

Layout:

- `:qvac: SDK <version> :rocket: NPM Public release` header.
- NPM, GitHub release, and full-changelog tree links.
- `:warning: Breaking Changes` section with link to `breaking.md` — emitted
  when `breaking.md` exists (including hand-added catalog-as-API removals).
  File presence, not `[bc]` tags and not CHANGELOG.md.
- Footer: `Thanks to everyone on QVAC team :green_heart: :qvac: :green_heart:`.

If the post needs hand-tuning (e.g. a custom note for a specific release),
edit the file directly. It's gitignored, so changes won't pollute the diff.

### Step 6: Update NOTICE file for the target package

After Step 5 completes, run notice-generate for the same `--package` to ensure
its NOTICE file reflects any dependency changes in the release:

```bash
source .env
node .agents/skills/qv-notice-generate/scripts/generate-notice.js <package-name>
```

Commit the complete generator output, never a hand-assembled part of it. If
the JS install fails (unpublished lockstep dep, registry miss), the JS section
comes out empty: do not commit that NOTICE. Fix the install and run the
generator again, or stop and report the failure.

Do NOT commit the announcement post (gitignored) and let the user review the rest
before committing.

See `.agents/skills/qv-notice-generate/SKILL.md` for full details.

### Step 7: Set the `@qvac/inference` version (only when `--package=sdk`)

`@qvac/sdk` shares a major.minor with the `@qvac/inference` range it depends on,
and both clients are generated from `@qvac/sdk` at build time and released at
its version. An sdk release sets the range and the version, and repins
`packages/sdk-kotlin`. Skip this step for any other `--package` value — an
`--package=inference` release does not touch the SDK.

**On a release train** `nx release version` has already written the
`@qvac/inference` range; only repin `packages/sdk-kotlin` (Step 3 of
`qv-sdk-inference-version`).

Read and follow `.agents/skills/qv-sdk-inference-version/SKILL.md` (Steps 1–4).
Short form:

```bash
npm view @qvac/inference@<x.y.z> version
node .agents/skills/qv-sdk-inference-version/scripts/set-inference-version.mjs --engine-version=<x.y.z>
```

`<x.y.z>` is the `@qvac/inference` version this release ships against, already
published. Include the `packages/sdk-kotlin/package.json` repin in the release
commit. The Python, Kotlin and Swift clients do not get their own changelogs — history
lives in `packages/sdk/CHANGELOG.md`.

### Step 8: Pin the documentation line of the version being released

Only for a package with a versions file under `docs/website/versions/`. Any
other `--package` value documents nothing versioned and skips this step.

For a new minor of `@qvac/sdk`, first regenerate its API summary into the
release PR, from the source the release ships (step 5 of
`docs/ci/RELEASE-TRAIN.md`), and confirm the page body changed, not only its
title:

```bash
cd docs/website && bun run scripts/generate-api-docs.ts <x.y.z> --force-extract
```

A patch keeps the summary of its minor; the generator refuses a line already
released.

A release publishes the documentation line written for it by pinning it in
the package's versions file. Do not open that PR yourself. Merging the release
PR, which carries the version bump, starts `docs-pin-update.yml`. It opens
**one** PR into `main`, separate from the release PR:

- a minor release declares its line first in `lines`:
  `{ "version": "v<x.y>", "ref": "release-<package>-<x.y.z>", "sha": "<merge commit>" }`;
- a patch release moves its minor's existing line to the new release branch and
  its head, and declares no line.

Report the PR's URL. If it did not open, report the workflow run instead, and
dispatch it with the release branch. Do not approve or merge it: the
documentation engineer reviews, approves, and merges it, and that review is the
only gate on the documentation side of the release.

This is the same step a release train runs at `docs/ci/RELEASE-TRAIN.md` step
6; the only difference is that a train pins every package it moves and this
pins one.

The documentation does not reach production on merge. After the version is on
npm, the merged commit goes to `promote-docs-production.yml` — step 3 of the
release flow in `docs/gitflow.md`, not before.

## CLI Parameters

| Flag                            | Required | Description                                                        |
| ------------------------------- | -------- | ------------------------------------------------------------------ |
| `--package`                     | Yes      | Package name (e.g., `sdk`)                                         |
| `--base-commit`                 | No       | Override: generate-range start, an ancestor of `HEAD`; only when no version is on npm |
| `--base-version`                | Lockstep | Version this release supersedes; its npm `gitHead` is the base     |
| `--release-type`                | No       | `minor` or `patch` (auto-detected from package.json version)       |
| `--dry-run`                     | No       | Preview output without writing files                               |
| `--update-root-changelog`       | No       | Rebuild only the root aggregate `packages/<pkg>/CHANGELOG.md`      |
| `--generate-announcement-post`  | No       | Generate `announcement-post.txt` for the package's current version |
| `--version`                     | No       | Override version when used with `--generate-announcement-post`     |

## Output

Generates changelog files in `packages/<package>/changelog/<version>/`:

- `CHANGELOG.md` - Main changelog
- `breaking.md` - What this package's users must change to upgrade from the published version (Cleanup pass). `[bc]` PRs are candidates, not entries.
- `api.md` - API changes (`[api]` PRs and published-version export/route diffs)
- `models.md` - Model changes (full set; `[mod]` PRs and constant diffs)
- `CHANGELOG_LLM.md` - Human-readable version (always generated, see Step 4)
- `announcement-post.txt` - Slack copy-paste post (always generated, see Step 5,
  **gitignored** — never commit)

Additionally:

- `packages/<package>/CHANGELOG.md` – Aggregated changelog containing all versions (newest → oldest), preferring `CHANGELOG_LLM.md` (human-readable) from each version folder when available, falling back to `CHANGELOG.md`

## Tag Format

Tags follow the pattern: `<package>-v<x.y.z>` and are created on **upstream** (not the fork).

Examples:

- `sdk-v0.8.0` (minor — used as base for next minor release)
- `sdk-v0.8.1` (patch — used as base for next patch release)
- `rag-v2.0.0`

## Repeated mistakes

These have gone red on more than one SDK-pod changelog PR. Fix them before
push, and keep this list to things that are cheap to prevent:

- **Prettier is holepunch, not stock.** `.prettierrc` is `"prettier-config-holepunch"`.
  Never `--no-config`. Resolve holepunch from a package that can install; do not
  `npm install` against an unpublished lockstep dep. Quote style and trailing
  commas on `CHANGELOG_LLM.md` are the usual fail.
- **Lockstep: same `--base-version` on both.** SDK is the consumer set;
  inference is the engine slice.
- **Nested worktrees inherit `GIT_DIR`.** `unset GIT_DIR GIT_WORK_TREE` before
  generate/commit/cherry-pick, or you operate on the parent repo.
- **Push the org remote** (`upstream` when that is `tetherto/qvac`), not the
  contributor fork. `git push` with no remote follows `origin`.
- **Do not skip the SDK's checks.** Workspace red vs published red is a real
  signal; no label turns a failing check green, and the changelog is not the fix.
- **Notes vs `--base-version` `gitHead`, not only `git log`.** After generate,
  audit exports / routes / constants against
  `npm view "$PKG@<base-version>" gitHead`. Do not use `sdk-v*` or npm `latest`.
- **NOTICE JS wipe.** A failed `npm install` must not replace the JS section
  with zero deps. Fix the install and regenerate; never patch the file by hand.
- **Content mistakes found on every train** (Cleanup pass): entries for PRs
  that only touched a file in the package; intermediate dependency ranges and
  fixes to unreleased features listed as changes; `[bc]` copied into packages
  whose users see no change; SDK examples copied into the inference notes;
  examples naming constants or commands the release removes.

## Quality Checklist

Before completing:

- [ ] Correct package identified
- [ ] Working head (if branched for the release PR) is `chore/<pkg>-<x.y.z>-changelog`, not `release-*`
- [ ] Clone is not shallow (`git rev-parse --is-shallow-repository` → `false`)
- [ ] Generator printed the published `gitHead` of `--base-version` as its base
- [ ] For lockstep `sdk` + `inference`: both generated with the **same** `--base-version` (last lockstep version shipped); SDK changelog includes the engine slice
- [ ] `GIT_DIR` / `GIT_WORK_TREE` unset (or pointed at this worktree) so generate/git did not run in a parent repo
- [ ] PRs scoped to package path only
- [ ] Changelog files written to correct version directory
- [ ] CHANGELOG_LLM.md authored from `changelog/<version>/` after the published-version audit (this package's name on the title/NPM line)
- [ ] Generated markdown is prettier-clean with **prettier-config-holepunch** resolved (never `--no-config`; do not `npm install` against unpublished lockstep deps)
- [ ] announcement-post.txt generated (mandatory, gitignored)
- [ ] Published-version audit done: `npm view "$PKG@<base-version>" gitHead` vs HEAD under `getPackageDir(<slug>)` (`$DIR`, not `package.json`) used as the cleanup pass's evidence; anything it shows that the notes lack is in the hand-back
- [ ] When `--package=sdk`: the same diff over `packages/sdk-python`, `packages/sdk-kotlin` and `packages/sdk-swift` is reflected under `### Python client` / `### Kotlin client` / `### Swift client` in `api.md` / `breaking.md` and in `CHANGELOG_LLM.md`; a client's first release gets a first-release section
- [ ] Cleanup pass limited to the four mistakes, in every file; no rewording, new sections or new examples
- [ ] Hand-back given before commit: decisions needed, one line per package, removals grouped by reason; full detail only on request
- [ ] `models.md` is the full added/removed set (inline `CHANGELOG.md` may still use `(and N more)`); catalog-as-API removals are in `breaking.md`
- [ ] NOTICE updated; JS section not emptied by a failed install
- [ ] When `--package=sdk`: `qv-sdk-inference-version` run (engine version published, sdk version and `@qvac/inference` range sharing a major.minor, `packages/sdk-kotlin` repinned to the sdk version)
- [ ] Root CHANGELOG.md rebuilt from all version folders (and picks up CHANGELOG_LLM.md)
- [ ] Versions sorted in descending semver order
- [ ] No duplicated versions
- [ ] Root file is deterministic (fully regenerated)
- [ ] For a package with a versions file: the documentation pin PR opened by `docs-pin-update.yml` once the release PR merged, its URL reported, neither approved nor merged
- [ ] Org remote (`upstream` when that is tetherto/qvac) is the push target, not the fork

## References

- SDK pod ownership: `.github/teams/sdk.json`
- GitFlow and PR format: `docs/gitflow.md`
- LLM changelog format: [references/changelog-llm-format.md](references/changelog-llm-format.md)
- NOTICE generation: `.agents/skills/qv-notice-generate/SKILL.md`
- sdk @qvac/inference version: `.agents/skills/qv-sdk-inference-version/SKILL.md`
- Release PR branch naming (org `release-*` push / Merge Guard): `.agents/skills/qv-sdk-pr-create/SKILL.md`
- Documentation versions files: `docs/website/versions/`
