---
name: qv-fabric-2-publish
description: >-
  Phase 2 of a qvac-fabric rollout. Tags the validated fabric commit, opens the vcpkg
  registry PR, opens the @qvac/fabric version-bump PR, watches the npm release that the
  bump's merge starts automatically up to the human approval gate, and closes the Phase 1
  validation PR. Also handles @qvac/fabric rebuilds with no new fabric tag. Use after
  qv-fabric-1-validate is green, or to publish a @qvac/fabric patch. Manual-only, because
  it pushes a release tag and its bump PR releases to npm when merged.
argument-hint: "<fabric-version> [<fabric-commit>] [--bump-only | --release-only] [--rebuild port-version|ci] [--on-top-of-pr <pr-url>]"
disable-model-invocation: true
---

# Fabric Phase 2 — tag, registry, `@qvac/fabric` release

**Prerequisites** (full run): Phase 1 is green for `<fabric-commit>`, every Phase 1 mobile run has
completed and been read (no exceptions; see Step 1), and `v<VERSION>` does not exist yet. The user may
accept other open Phase 1 items. The other modes start later: the tag exists for `--bump-only`,
`--release-only` and both `--rebuild` modes; `--rebuild port-version` needs a Phase 1 `--registry-pr` run
that is green for the registry PR's head; `--rebuild ci` needs no Phase 1. `<fabric-commit>` is required
only for a full run.

**Golden rule:** never bump `default-registry.baseline`. See `/qv-fabric-rollout`.

| Sub-phase | What | Output |
|---|---|---|
| **2a** | tag `v<VERSION>`, registry PR | the registry publishes `qvac-fabric <VERSION>` when its PR merges |
| **2b** | `@qvac/fabric` bump PR | every vcpkg roster floor and `qvac-fabric` record, the `@qvac/fabric` version, changelog, lockfile |
| **2c** | `@qvac/fabric` npm release, started by the 2b merge; watched to the gate | all platform packages and `@qvac/fabric` on npm `latest`, tag `fabric-v<ver>` |
| **2d** | close the Phase 1 validation PR | — |

## Modes

| Flag | Runs | Use when |
|---|---|---|
| none | 2a → 2b → 2c → 2d | a new fabric version |
| `--bump-only` | 2b → 2c → 2d | the tag exists and the registry has published `<VERSION>` |
| `--release-only` | 2c | the bump PR has merged; watch (or recover) its npm release |
| `--rebuild port-version` | registry rebuild (no tag) → 2b → 2c → 2d | the port recipe changed for the same source; publishes `<VERSION>#<n>` |
| `--rebuild ci` | 2b → 2c | only the build changed (e.g. a CI toolchain fix); no registry change |
| `--on-top-of-pr <url>` | as the mode it combines with, but 2b lands on that PR and **2d is skipped** | Phase 1 ran in that mode — read [../qv-fabric-1-validate/references/on-top-of-pr.md](../qv-fabric-1-validate/references/on-top-of-pr.md) |

A mode skips work, never its checks: each skipped step is verified as done in Step 0.

## Step 0 — Preflight, then ask

Use given values verbatim; the version is bare (`11739.4.0`). If not given, derive in this order and
record the source: this session (a `/qv-fabric-1-validate` run) → the validation branch's
`vcpkg-overlays/ports/qvac-fabric/vcpkg.json` version → the newest `Rollout-Overlay:` trailer on that
branch. Never derive a new version from the registry's latest entry, the newest tag or the current floor.

Resolve read-only and show each result. A row whose mode does not need it shows `n/a (<mode>)`:

| Fact | Command | Expected |
|---|---|---|
| tag | `git ls-remote --tags https://github.com/tetherto/qvac-fabric "v<VERSION>"` | absent (full run); present (every other mode) |
| commit on the release line | `gh api repos/tetherto/qvac-fabric/compare/refs/heads/<release-branch>...<sha> --jq .status`, where `<release-branch>` is `temp-<build>`, or `temp-<build>.<minor>` for a fix-only patch (`/qv-fabric-rollout` § Versions) | `identical` or `behind` (full run) |
| validated ref | the overlay `portfile.cmake`'s fabric `REF` (the `REPO tetherto/qvac-fabric` call, not CUTLASS's) at the Phase 1 branch head, and the branch's **newest** `Rollout-Overlay:` trailer | both equal `<fabric-commit>` (full run). If Phase 1 validated a fabric PR head that was squash- or rebase-merged, the merged commit's tree must equal the validated commit's (`gh api repos/tetherto/qvac-fabric/commits/<sha> --jq .commit.tree.sha` for both); otherwise it was never validated. `--rebuild port-version`: the trailer names the registry PR and its head sha, and that head is unchanged |
| mobile results | every Phase 1 Step 7 mobile run for `<fabric-commit>` (Android and iOS, per consumer), as linked in the validation PR's 🔬 Validation runs. Under `--on-top-of-pr` the feature PR's body carries none: list `gh run list --repo tetherto/qvac --workflow mobile-tests.yml --branch <feature-branch> --event workflow_dispatch --json databaseId,headSha,status,conclusion,createdAt`, keep the runs whose `headSha` contains the overlay commit (`gh api repos/tetherto/qvac/compare/<overlay-sha>...<headSha> --jq .status` is `identical` or `ahead`), and read each one's consumer and platform from its job name (`mobile / <pkg> android-arm64` or `ios-arm64`) | all completed; each passed, or its failure is classified with evidence as not the fabric's (full run). A run still queued or in progress, or not yet read, stops the full run before Step 1 |
| registry published | the command below | lists `<VERSION>` (and `#<n>` for a rebuild) from `--bump-only` on |
| npm | `npm view @qvac/fabric versions --json` and `git -C <repo> show origin/main:packages/fabric/package.json` | before 2b, the `origin/main` version is published; before 2c, it is not (the test the auto-release applies) |
| shipped baseline | `/qv-fabric-rollout` § The shipped baseline: npm `latest` → `fabric-v<ver>` → publish run → `v<SHIPPED>` | every link matches, and it is the same `<SHIPPED>` the validation PR's 🎯 Problem names. If npm moved since Phase 1, the PR list is stale: stop and ask |
| chat-format owners | Phase 1 Step 9's chat-format findings | on a patch (no Phase 3 follows), every **new** finding has a fix PR or ticket before the 2b PR merges; ask if not |
| overlay absent from `main` | `git -C <repo> grep -l "overlay-ports" origin/main -- "**/vcpkg-configuration.json"`, after `git -C <repo> fetch origin main` | no output |

A feature PR can merge a fabric overlay into `main` between Phase 1 and Phase 2. An overlay ignores the
`version>=` floor 2b sets, so the `@qvac/fabric` release would build the overlay's commit. Stop, and
offer to remove it in its own PR before 2b, asking **Proceed** · **Abort** before pushing and opening it: the overlay directory and every `overlay-ports` key, with the result equal to
`main` before the PR that added them (`git -C <wt> diff <merge-commit>~1 -- <paths>` is empty).

```bash
gh api repos/tetherto/qvac-registry-vcpkg/contents/versions/q-/qvac-fabric.json -H "Accept: application/vnd.github.raw" --jq '[.versions[] | "\(.version)#\(.["port-version"])"] | .[0:5]'
```

Present the values with their provenance and every `⚠`, the mode, and where each output will land, then
ask **Proceed** · **Correct a value** · **Abort**.

## Phase 2a — tag and registry

### Step 1 — Tag

Create `v<VERSION>` on `<fabric-commit>` in a local clone of `tetherto/qvac-fabric`, then ask
**Push tag v<VERSION>** · **Abort**. A pushed release tag is permanent.

```bash
git -C <fabric-clone> tag v<VERSION> <fabric-commit>
```

```bash
git -C <fabric-clone> push <fabric-url> v<VERSION>
```

`<fabric-url>` is the new repo's URL, `git@github.com:tetherto/qvac-fabric.git` or
`https://github.com/tetherto/qvac-fabric.git`, never a remote name: a clone made before the rename may
still point its remotes at the old repo.
Release tags are lightweight, as `git tag` above makes them; do not add `-a`.

Then confirm the remote tag points at `<fabric-commit>` before hashing anything:
`git ls-remote --tags https://github.com/tetherto/qvac-fabric "v<VERSION>"`.

Tag only a commit Phase 1 validated, and **always wait for the mobile results**. Do not create the tag,
or offer to push it, until every Phase 1 mobile run (Step 7) has completed and been read:
- each one passed, or its failure has been classified with evidence as not the fabric's: pre-existing,
  known environment, flaky after its one retry, or excluded;
- a green desktop run does not replace this. Mobile is the only Phase 1 CI that runs the Android and iOS
  fabric builds on devices, and a pushed tag is permanent.

While mobile is still running, report its progress and stop. The user may accept other open Phase 1
items; record which were open when they approved.

### Step 2 — SHA512 of the tag tarball

```bash
curl -fsSL https://github.com/tetherto/qvac-fabric/archive/v<VERSION>.tar.gz -o <scratchpad>/fabric-tag-<VERSION>.tgz
```

```bash
vcpkg hash <scratchpad>/fabric-tag-<VERSION>.tgz
```

It differs from the Phase 1 overlay's hash even for the same commit, because the archive's top-level
directory is named after the ref. Do not compare them.

### Steps 3–5 — Registry PR

Follow [references/registry-publish.md](references/registry-publish.md): the edits (Step 3), the
mandatory isolated local build (Step 4), the independent review (Step 4b), and the PR (Step 5). `--rebuild port-version` uses its "Rebuild"
section and skips Steps 1–2; the registry PR it publishes is the one Phase 1 `--registry-pr` validated, at
the validated head.

Wait for the registry PR to merge before 2b's CI can resolve the new floor. The registry PR and any
overlay-removal PR (Step 0) merge on their own schedules, and 2b needs both: prepare and commit the 2b
branch once the registry PR merges, then rebase it on `main` after the overlay removal lands and before
pushing.

## Phase 2b — the `@qvac/fabric` bump PR

Branch `chore/fabric-<ver>` from `origin/main`.

1. **Floor.** Record `<OLD_FLOOR>`, the top-level floor in `packages/fabric/vcpkg.json` on `origin/main`
   before any edit. In every manifest of the vcpkg roster (`/qv-fabric-rollout` § Who consumes fabric),
   set `version>=` on the **top-level `dependencies`** `qvac-fabric` entry to `<VERSION>` (or
   `<VERSION>#<n>`); the entries under `features.*.dependencies` select features and carry no floor. For
   each manifest directly under `packages/<pkg>/`, set `qvac["qvac-fabric"]` in that package's
   `package.json` to the same string; the `qvac-fabric version lockstep` PR check fails otherwise. A
   manifest left behind keeps its tests passing against the previous `qvac-fabric`.
   - **Verify by parsing**, per manifest and per record, that each equals `<VERSION>[#<n>]`:
     `jq -r '[.dependencies[] | objects | select(.name == "qvac-fabric") | .["version>="]] | first' <manifest>`
     and `jq -r '.qvac["qvac-fabric"]' <package.json>`. The lockstep check never reads nested manifests,
     so this is their only check before CI.
   - **Translation source**, only if the branch has `packages/fabric/cmake/translation-source.json`. It pins the
     fabric tag `@qvac/fabric` builds its translation engines from, and the lockstep check requires its `version` to equal the floor
     without `#<n>`. Unless this is `--rebuild port-version` or `--rebuild ci` (same tag, so the pin
     stays), set `version` to `<VERSION>` and `sha512` to the hash from Phase 2a Step 2. That is also the
     `SHA512` in the registry's `ports/qvac-fabric/portfile.cmake` at `<VERSION>`; under `--bump-only`,
     read it from there. CMake fetches the `codeload` tag archive, which should be the same bytes as
     the `/archive/v<VERSION>.tar.gz` Step 2 hashed. Confirm it before committing, since a wrong hash
     fails configure on every platform:
     `curl -fsSL https://codeload.github.com/tetherto/qvac-fabric/tar.gz/refs/tags/v<VERSION> -o <scratchpad>/fabric-translation-<VERSION>.tgz`,
     then `vcpkg hash <scratchpad>/fabric-translation-<VERSION>.tgz` must equal `sha512`.
   - **Then review leftovers** with `git -C <wt> grep -n -F "<OLD_FLOOR>" -- packages ":(exclude)*CHANGELOG.md"`.
     Report each hit outside the files this step edits to the user and change none of them without asking. Under
     `--rebuild port-version`, a hit inside `<VERSION>#<n>` is the new floor, not a stale one. Expected
     hits: `packages/llm-llamacpp/web/source-lock.json`, the web build's own fabric source pin (on a
     minor, Phase 3b moves it; on a patch, step 3 does); and links to fabric source at the old tag in
     comments or docs, which stay correct unless that source changed.
   - `packages/fabric/test/regression/README.md` names the requested version (§ Shared-core packaging,
     and "The current port uses registry" further down) and the commit the port pins; update both. Its
     `v12032.5.0` is the shared core the port carries forward, and changes only if that does.

   `--rebuild ci` leaves the floors and records alone.
2. **Version.** Read `packages/fabric/package.json` on `origin/main` and compare with npm `latest`. Bump
   the **minor** when the fabric changes a struct layout, an exported signature, the RPC protocol version
   or op/type numbering (the Phase 1 ⚠️ list), or when the validation branch carries consumer fixes
   (Phase 1 Step 8) that have not been released; bump the **patch** for a rebuild, or for a new fabric
   version with none of those (see `/qv-fabric-rollout` § Versions). Bump the **minor** as well whenever
   the port changes (a new `<VERSION>` or `#<n>`, so every mode but `--rebuild ci`) while
   `git -C <repo> grep -l qvac_addon_link_fabric_server_context origin/main -- ":(glob)packages/*/CMakeLists.txt"`
   finds a package: it checks the runtime's port exactly when it loads, so a patch would break every
   published release of it on a fresh install. If the `origin/main`
   version is not in `npm view @qvac/fabric versions --json`, a bump is unreleased — ask before adding
   another.
3. **Changelog.** In `packages/fabric/CHANGELOG.md`, a `## [<ver>] - <date>` heading at the top (bracketed,
   the repo's changelog convention). Fold a populated `## [Unreleased]` block into it rather than leaving
   it above. Sections in Keep-a-Changelog order:
   - `### Breaking` — the ABI/API changes, naming each struct or signature and what consumers must do.
   - `### Added` / `### Changed` / `### Fixed` — one line per fabric PR in
     `compare/v<SHIPPED>...v<VERSION>`, linked, crash and correctness fixes first. Use the same list as
     the validation PR. A tag between them that never reached npm adds no heading of its own: its PRs
     are in this release. Read each PR, not just its title.
   - Many fabric PRs change only code the port never builds: engines behind `FABRIC_BUILD_*` options,
     which default off in fabric's `CMakeLists.txt` and the port never sets, backends it does not enable,
     tools, CI, docs. Read the options the registry's `portfile.cmake` does set, and each PR's touched
     paths (`gh api repos/tetherto/qvac-fabric/pulls/<n>/files --paginate`),
     and group those PRs in one line under `### Changed` saying they change nothing in these packages. A PR
     that touches both (an engine plus `common/` or a backend) gets its own line for the built part.
   - The first bullet names the dependency move: `` `qvac-fabric` dependency bumped `<SHIPPED>` -> `<VERSION>` ``.
   - A rebuild says what changed in the build and that the source is the same.

   **On a patch, move llm's web source lock in this PR.** The existing carets link the new workspace
   `@qvac/fabric`, so `packages/llm-llamacpp/scripts/__tests__/web-fabric-pin.test.js` fails until
   `packages/llm-llamacpp/web/source-lock.json` names it. Set `qvacFabric` to `<ver>`, and when
   `<VERSION>` changed, move `version`, `commit`, `url` and `sha256` as `/qv-fabric-3-release` § Phase 3b
   says.

   **On a patch, release each server-context package too** (the step 2 grep), in this PR:
   - bump the patch of its own version;
   - set its `@qvac/fabric` dependency to `^<ver>`. The auto-release then waits until `<ver>` is on npm
     and starts its publish within the hour after, so its publish build installs the patched runtime.
     Leave its `@qvac/fabric-<platform>` ranges: those packages reach npm only in 2c, and their caret
     already admits `<ver>`;
   - add a `## [<its ver>] - <date>` changelog entry naming the `@qvac/fabric` move, worded as Phase 3b's
     first entry (`/qv-fabric-3-release` § Phase 3b).
4. **Lockfile.** Regenerate with `pnpm install --lockfile-only`, as `CONTRIBUTING.md` describes, and
   commit it with the bump. Consumers still on the previous caret then resolve the previous
   `@qvac/fabric` from npm until Phase 3 moves them; that lockfile change is expected. Read the
   `pnpm-lock.yaml` diff: it changes only `@qvac/fabric*` entries and the importers that reference them.
   Anything else re-resolved means stop and report it.
5. **Assert**, before committing, that the staged bump (`git diff --cached --stat HEAD`) is
   `packages/fabric/{package.json,CHANGELOG.md}`, every vcpkg roster manifest, the `package.json` beside
   each roster manifest directly under `packages/<pkg>/`, `packages/fabric/test/regression/README.md`,
   `packages/fabric/cmake/translation-source.json` when it exists (not under `--rebuild port-version` or `--rebuild ci`), and
   `pnpm-lock.yaml` (fewer for `--rebuild ci`; on a patch, also
   `packages/llm-llamacpp/web/source-lock.json` and each server-context package's `package.json` and
   `CHANGELOG.md` from step 3), and that no `vcpkg-configuration.json` changed.
   `HEAD` is the `origin/main` commit the branch started from, or under `--on-top-of-pr` the overlay-removal commit; against `origin/main`
   a feature PR's own files would be counted too. Under `--on-top-of-pr` it may also hold, for each
   consumer whose `@qvac/fabric*` ranges
   [on-top-of-pr.md](../qv-fabric-1-validate/references/on-top-of-pr.md) step 4 moved, its
   `package.json` with only those ranges changed, and its `CHANGELOG.md` with only the dependency-move
   line added under `## [Unreleased]`.

**`workspace-ranges` fails on a minor bump, by design.** `pr-checks.yml` runs
`scripts/ci/check-workspace-ranges.mjs`, which fails while any consumer's `@qvac/fabric*` range excludes
the workspace version — and on a minor bump every consumer stays on the old caret until Phase 3 (the 0.34.0
bump, qvac#6016, merged with it red). Say so in the PR body and at the push prompt; any other red check
gates as usual. A patch bump stays inside the carets and passes.

Commit subject: `chore[notask]: release @qvac/fabric <ver> with qvac-fabric <VERSION>` (the user's ticket
replaces `[notask]`; a rebuild names what was rebuilt instead). Body: one or two lines. PR body: 🎯 Problem
/ 📝 How / 🧪 Tested / ⚠️ Breaking; Tested is one line, a `[CI run](<url>)` link and its commit, for a
`pr-build-test.yml -f packages=fabric` dispatch on this branch. The Phase 1 run does not stand in for it:
it resolved the overlay, so it never read the floors. Before citing the run, check that each
`cpp-tests / fabric <config>` log installs
`qvac-fabric[…]:boundary-x64-{linux,windows}@<VERSION>[#<n>] -- git+https://github.com/tetherto/qvac-registry-vcpkg.git@<git-tree>`,
with no `vcpkg-overlays` path, and that `<git-tree>` is the registry's `git-tree` for that version and
port-version (`<n>`, or `0` without one). With the translation pin, also check that no
`providers / fabric <config>` log has the
`Fabric translation source is pinned to v<old>, but the installed port is <new>` warning: on this branch
the pin and the port must agree, and this run is the first to build the translation engines from
`v<VERSION>`. The warning means the pin was not moved.

```bash
gh api repos/tetherto/qvac-registry-vcpkg/contents/versions/q-/qvac-fabric.json -H "Accept: application/vnd.github.raw" --jq '.versions[] | select(.version == "<VERSION>" and .["port-version"] == <n>) | .["git-tree"]'
```

Do not add a consumer to that dispatch on a minor bump: its range excludes the new version, so it
installs the previous `@qvac/fabric` from npm and tests nothing new.

**On a minor bump, a package that links server-context cannot build until Phase 3.**
`qvac_addon_link_fabric_server_context` (`cmake/qvac-addon/qvac-addon.cmake`) stops at configure unless
the package's own `qvac-fabric` port equals the one its installed `@qvac/fabric` was built from. After
this PR its floor is `<VERSION>`, but its old caret installs the previous `@qvac/fabric` from npm (the
lockfile change in step 4). Find these packages with
`git -C <repo> grep -l qvac_addon_link_fabric_server_context origin/main -- ":(glob)packages/*/CMakeLists.txt"`.
Say so in the PR body: none of them can be built or released between this merge and Phase 3, which
moves their ranges back onto the workspace fabric. On a patch, step 3 releases them in this PR instead.

The PR body also asks reviewers not to merge until 🧪 Tested names that run: it is the only proof
before the release that the floors resolve `<VERSION>` from the registry, and merging starts the
release. Say the same at the push prompt.

Check the PR body as `/qv-fabric-rollout` § PR descriptions says (links, accuracy, concision), show the
diff and texts, then ask **Proceed** · **Abort** before pushing and opening the PR. Recheck the
rendered links once it exists. This skill never merges it. Tell the user that **merging it is the release decision**: the merge starts the
`@qvac/fabric` npm release on its own (2c), which stops only at the `npm` approval gate. Phase 2a's
registry PR must have merged first, or the release builds against a floor the registry cannot resolve.

## Phase 2c — release `@qvac/fabric` to npm

Run after the bump PR has merged. Re-read `packages/fabric/package.json` on `origin/main`; a flag is not
evidence.

**The release starts on its own.** `addon-auto-release.yml` (qvac#5920) runs on every `main` push that
changes a `packages/*/package.json`. For each `ci:addons` package with a `publish` target whose version
went up and is not on npm yet, `.github/scripts/addon-auto-release.mjs` creates `release-<dir>-<ver>` at
the merge commit as `github-actions[bot]` and dispatches `publish-npm.yml -f packages=<dir>` on it.
`@qvac/fabric` qualifies and has no `@qvac/*` dependency to wait for. Its hourly scan only starts release
branches already cut and waiting for a dependency; it never finds a missed bump (that is the recovery
below). **Never push `release-fabric-<ver>` or dispatch `publish-npm.yml` yourself**: a second publish
run of the same commit is a duplicate, and the hourly scan skips a branch it did not cut.

**On a patch, each server-context package 2b bumped releases right behind fabric.** Its row in the same
auto-release run is `wait` (`needs @qvac/fabric@^<ver> on npm first`), and its branch is cut at the merge
commit. The hourly scan starts its publish within the hour after `@qvac/fabric@<ver>` is on npm. Say at
fabric's gate that it follows; then monitor its run to its own `npm` gate (`/qv-fabric-rollout` § CI
runs), hand that gate off the same way, and verify it on npm after approval.

1. **Find the auto-release `push` run** for the merge commit (the full 40-character sha) and read its
   row for `fabric@<ver>`:

   ```bash
   gh run list --repo tetherto/qvac --workflow addon-auto-release.yml --commit <merge-sha> --event push --json databaseId,event,conclusion,url
   ```

   `--event push` matters: hourly `schedule` runs land on the same commit until `main` moves, and
   `gh run list` shows only 20 runs. The log line `fabric@<ver>: <action>` is the plan, printed before
   the branch is cut: `release` (cut the branch and start the publish), `dispatch` (start the publish on
   an existing branch), `wait`, `skip` or `failed`, with its reason. The outcome is the run's step summary
   and any `::error title=Auto-release fabric` line, since a planned `release` can still end as `failed`
   or `skip`; report it.
2. **Confirm the branch and the publish run.** `git -C <repo> ls-remote --heads origin
   "refs/heads/release-fabric-<ver>"` must point at `<merge-sha>`, and
   `gh run list --repo tetherto/qvac --workflow publish-npm.yml --branch release-fabric-<ver>` must show
   one `workflow_dispatch` run on `<merge-sha>`.
   **Recovery** (no auto-release run after ~10 minutes, or its row failed for a transient reason): ask,
   then re-run the auto-release for that commit rather than cutting the branch by hand:

   ```bash
   gh workflow run addon-auto-release.yml --repo tetherto/qvac --ref main -f sha=<merge-sha>
   ```

   A `dry_run=true` input reports what it would do first. Cut the branch and dispatch `publish-npm.yml`
   manually only if the user asks after that.

3. **Monitor to the gate** from a scratchpad polling script, at the gate interval and cap in
   `/qv-fabric-rollout` § CI runs. `publish-npm.yml` owns the job graph; read it from the run's jobs
   rather than assuming one. The run **pauses for approval** at `publish fabric`, in environment
   `npm`; detect the pause with `gh api repos/tetherto/qvac/actions/runs/<id>/pending_deployments`.
   After approval, `create-tag` pushes `fabric-v<ver>`; fabric gets no GitHub Release.
4. **Checks before handing over the gate** — report each:
   - `tarball size fabric` succeeded, and its `<name>@<ver>: <n> bytes packed` lines are each at or under
     the `checkPackageSizes` cap, which the real publish enforces after approval (`/qv-fabric-rollout`
     § Gotchas). The job is advisory: `publish` reaches the gate even when it fails, so a failed or
     over-cap size check is a stop, reported before the gate, never handed over. Its `maxTarballBytes`
     warnings (200,417,383) are not the cap.
   - Each `providers / fabric <config>` log installs
     `qvac-fabric[…]:<triplet>@<VERSION>[#<n>] -- git+https://github.com/tetherto/qvac-registry-vcpkg.git@<git-tree>`,
     the registry `git-tree` from 2b, with no `vcpkg-overlays` path, and (with the translation pin) no
     `Fabric translation source is pinned to` warning. When the bump PR merged before its own CI
     finished, this is the first proof that the release built the registry's port.
   - The android-arm64 provider log's `Compiler found:` line for `arm64-android` is the Android NDK's
     `clang++` (a path under `ndk/`), not the LLVM runtime clang. Anything else means slow Android
     libraries; stop and report.
   - Each slice's packed size is close to the previous release's (`npm view
     @qvac/fabric-<platform>@<prev> dist.unpackedSize` for the unpacked comparison, or the previous run's
     `bytes packed` lines). Flag any platform that moved by more than a few percent without a changelog
     reason.
5. **Hand off the gate.** Print `fabric <ver>: <run url>` and, below it, the checks. Add each
   server-context package's run the same way once it reaches its own gate. **Never approve the
   deployment, and never run `npm publish` or `npm dist-tag` yourself.**
6. **Verify after approval.** The package list is every `Publishing <name>@<ver>` line in the `publish
   fabric` log — the platform packages in `packages/fabric/package.json` **plus** backend packages such
   as `@qvac/fabric-linux-x64-cuda`, which no `package.json` names. For each: `npm view <pkg>@<ver>
   version` and `dist-tags.latest`. Check public access unauthenticated:
   - platform and backend packages, metadata only (most do not install on this host's `os`/`cpu`):
     `bash .agents/skills/_lib/npm-public-check.sh --view <scratchpad>/fabric-public-check <pkg>@<ver> …`;
   - `@qvac/fabric` itself, with a real install (it pulls this host's platform package):
     `bash .agents/skills/_lib/npm-public-check.sh <scratchpad>/fabric-public-install @qvac/fabric@<ver>`.

   Large tarballs can 404 for ~15 minutes after the publish job; poll the `--view` check at the npm
   interval and cap in `/qv-fabric-rollout` § CI runs before calling anything missing. npm answers an
   unauthenticated request for a restricted package with 404 too, so a `MISSING` that outlasts the cap
   can mean the package is not public. Confirm
   `git -C <repo> ls-remote --tags origin "refs/tags/fabric-v<ver>"`. No GitHub Release is created; that
   is expected.

   Report it as one sentence stating the checks that passed (`latest`, public access, the tag), naming
   only the exceptions, then one `<pkg> <ver>` line per published package.

**Partial publish.** Platform packages publish one by one and the run stops at the first failure. The
`checkPackageSizes` check runs before any of them publishes, so an oversized slice stops the run with
nothing published. A rerun of the same run (the flaky rule below) skips each slice already on npm with
identical contents and picks up where it stopped. A new build of the same version is refused, because its
slices would differ from the published ones, and published versions cannot be replaced: report exactly
which packages reached npm, and ship the fix as the next patch through `--rebuild`.

**Flaky failures.** Investigate per `/qv-fabric-rollout` § CI runs. The auto-release never restarts a publish
run that did not succeed. Ask first, then rerun with `gh run rerun <id> --failed` only after the run
completes, at most once per run; it returns to the npm gate.

## Phase 2d — close the validation PR

Skipped under `--on-top-of-pr`: that PR is the feature PR, meant to merge, and its overlay was reverted in
2b; re-run the sweep against `origin/main` after it merges as confirmation instead.

After the registry PR has merged, show the validation PR, whether anyone else commented, and every open
Phase 1 item, then ask **Close PR #<N> and delete its branch** · **Leave it open**. If it is already
closed, say so. If it was merged, the overlay reached `main`: run the overlay sweep from
[../qv-fabric-1-validate/references/on-top-of-pr.md](../qv-fabric-1-validate/references/on-top-of-pr.md)
against `origin/main` and report it as a live problem.

```bash
gh pr close <N> --repo tetherto/qvac --delete-branch --comment "Phase 1 validation for qvac-fabric <VERSION> is complete; the overlay was scaffolding only. Closing unmerged by design."
```

## Hand off

Report: tag, registry PR, bump PR, auto-release and publish runs, the published versions and sizes, and that Phase 3
(`/qv-fabric-3-release`) can start once `@qvac/fabric@<ver>` is public. Print a Slack note if the user wants
one; never post it yourself.

## Shell discipline

No heredocs, `$()`, `&&`/`||`/`;` chaining, pipes or redirects in direct commands (`CLAUDE.md`). Commit
messages and PR bodies are written to scratchpad files and passed with `-F` / `--body-file`. Polling and
log greps go in a scratchpad script run with `bash <file>`.
