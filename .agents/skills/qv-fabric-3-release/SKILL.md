---
name: qv-fabric-3-release
description: >-
  Phase 3 of a qvac-fabric rollout. After a new @qvac/fabric minor is public on npm,
  opens one PR moving every consumer's @qvac/fabric ranges (with changelog entries,
  dated or unreleased), then watches the consumer npm releases that merging a version
  bump starts automatically, up to the human approval gate. Supports --exclude and
  --release-only. Use after qv-fabric-2-publish has released @qvac/fabric.
argument-hint: "[base-branch] [--exclude <pkg>[,<pkg>...]] [--changelog dated|unreleased] [--release-only]"
disable-model-invocation: true
---

# Fabric Phase 3 — move and release the consumers

`/qv-fabric-1-validate` proved the consumers against the new fabric; `/qv-fabric-2-publish` put `@qvac/fabric`
on npm. On `0.x` a caret locks the minor, so the consumers keep resolving the previous fabric until their
ranges move. This skill moves them (3b) and watches their releases (3c).

`@qvac/fabric` itself is released by `/qv-fabric-2-publish` Phase 2c, not here.

**Placeholders in this skill:** `<fabric-ver>` is the `@qvac/fabric` npm version 3a confirmed (the
index's `<ver>`); `<ver>` is each consumer's own version, as in `release-<pkg>-<ver>` and
`<tagPrefix>-v<ver>`.

**Merging a version bump releases it.** `addon-auto-release.yml` (qvac#5920) runs on every `main` push
that changes a `packages/*/package.json`. For each `ci:addons` package whose version went up and is not
on npm, it cuts `release-<dir>-<ver>` at the merge commit as `github-actions[bot]` and dispatches
`publish-npm.yml -f packages=<dir>`; each run stops at the `npm` gate. A package whose `@qvac/*`
dependency range is not on npm yet gets its branch and waits; the hourly scan starts such waiting
branches once the dependency publishes, and does nothing else (a missed bump needs the 3c recovery). So
the merge of a PR that bumps versions is the release decision, and this skill
never pushes release branches or dispatches `publish-npm.yml` itself.

## Usage

```
/qv-fabric-3-release                                   # 3a + 3b: open the range-bump PR
/qv-fabric-3-release --changelog unreleased            # 3b entries under [Unreleased], no version bumps
/qv-fabric-3-release --release-only                    # 3c: watch (or recover) the releases of what the merged PR bumped
```

- `[base-branch]` — default `main`, and the only base that releases: `addon-auto-release.yml` runs on
  `main` pushes only, and its recovery dispatch rejects a commit off `main`'s first-parent line. For any
  other base, stop in 3a and ask how the user wants that line released.
- `--exclude <pkg>[,<pkg>...]` — further `packages/` directory names to hold back, on top of `model-fit`
  (see below). Validate each against the derived roster before touching anything; an unknown name, or
  excluding everything, is a hard error.
- `--changelog dated|unreleased` — how 3b writes changelogs (see 3b). If absent, use `dated`: this
  phase exists to release the consumers onto the new fabric. Offer `unreleased` only for a stated reason
  (a release freeze, or a consumer whose release must wait for other work), and name the reason when
  offering it.
- `--release-only` — skip 3b; watch the releases of packages whose bump has already merged. Verify on
  `origin/<base-branch>`, not from the flag.

## The roster — derived, never recalled

```bash
git -C <repo> fetch origin <base-branch>
```

```bash
git -C <repo> grep -l "\"@qvac/fabric\":" origin/<base-branch> -- "packages/*/package.json" ":(exclude)packages/fabric/test/**"
```

The pathspec drops fabric's own test harness. The rest is the roster; print it and its count `<N>` in 3a.

**`model-fit` is always excluded** from the release set and from 3b's CI dispatch, whether or not
`--exclude` names it; include it only when the user explicitly asks in this run. 3b still moves its
`@qvac/fabric*` ranges with the others, with its changelog entry under `## [Unreleased]` and no version
bump, so the workspace never resolves two fabric minors.

**Per-package release facts come from the package, not from this file:**

```bash
git -C <repo> show origin/<base-branch>:packages/<pkg>/project.json
```

Read `.targets.publish.metadata.publish.tagPrefix` (a top-level `.metadata` has none, and reading it
gives `null`); the git tag is `<tagPrefix>-v<ver>`. Several prefixes differ from the
directory name (`llamacpp-llm`, `llamacpp-embed`, `vla`), so never derive one by pattern.

## Phase 3a — preconditions (hard stop on any failure)

1. **The target `@qvac/fabric` is public.** Read the target from
   `origin/<base-branch>:packages/fabric/package.json`. `npm view @qvac/fabric versions --json` must
   contain it and `dist-tags.latest` must equal it; every platform package named in that `package.json`,
   and the backend packages no `package.json` names (`@qvac/fabric-linux-x64-cuda`; the release run's
   `Publishing …` lines list them all), must resolve the same version. If not, `/qv-fabric-2-publish` 2c is unfinished (often parked at its npm
   gate) — stop and say so. Opening the bump PR early makes its CI red for an unrelated reason.
2. **No unreleased bump is pending** for any package in the release set: `origin/<base-branch>`'s version
   should equal npm `latest`. If `origin` is ahead, that package already has an unreleased bump — release
   it with `--release-only` rather than bumping again. A renumbered package (npm `latest` numerically ahead
   on another line) is fine; `origin/<base-branch>` is the authority.
3. **No stale release branch**: `git -C <repo> ls-remote --heads origin "refs/heads/release-<pkg>-<ver>"`
   is empty for each. The auto-release skips a package whose release branch already exists at another
   commit.
4. **Unreleased work.** `git -C <repo> log --oneline <tagPrefix>-v<npm-latest>..origin/<base-branch> --
   packages/<pkg>` lists what this release would also ship. Match each user-facing commit to an entry in
   the changelog; a fix or feature can merge without one, and 3b adds what is missing. CI-only and
   test-only commits need none. The shared clone is shallow and may not have the tag:
   `git -C <repo> fetch origin tag <tagPrefix>-v<npm-latest>` first.
5. **Chat-format owners.** Every **new** chat-format finding from Phase 1 Step 9 has a fix PR or a
   ticket before this phase's PR merges (`qv-fabric-1-validate/references/chat-format-check.md`
   § Classifying findings). If one has neither, say so and ask.
6. **Consumers that depend on each other.** List every roster package whose `package.json` names another
   roster package, in any dependency section:

   ```bash
   git -C <repo> grep -n -E "\"@qvac/(<roster names joined by |>)\":" origin/<base-branch> -- packages/<roster pkg>/package.json packages/<roster pkg>/package.json ...
   ```

   The pathspec lists only the roster's own `package.json` files: packages outside the roster (the SDK,
   for one) name roster packages too, and Phase 3 does not move their ranges. A hit under
   `peerDependenciesMeta` is a key with an object value, not a range. 3b moves each such range; 3c
   releases the dependent after its dependency. Per mode:
   - `--changelog unreleased`: no version moves, so these ranges move in the later version-bump PR, with
     the same check.
   - `--release-only`: run it anyway. 3c needs the pairs to order the releases, and each range must
     already name the dependency's new version on `origin/<base-branch>`.
   - A dependency that is excluded, or gets no version bump, has no new release to move to. Its dependent
     would install the dependency's current release, which peers the previous `@qvac/fabric-*`, and its
     publish would fail with `ERESOLVE`. Stop and ask: release both, or exclude both.

**Under `--release-only`** the bump has merged, so checks 2 and 3 invert: each package in the release
set must have an unpublished version on `origin/<base-branch>` (not in
`npm view @qvac/<pkg> versions --json`, the test the auto-release applies, so a renumbered package
passes too; one already published has nothing to release). A `release-<pkg>-<ver>` branch, if it
exists, must point at the merge commit that bumped it — the auto-release cut it there (3c step 2). A
branch at another commit is still a hard stop.

Present the release set, the excluded packages with reasons, each package's current → new version, the
fabric target, the changelog mode, and the 3b mobile fan-out (one Android and one iOS run per package in
the CI set, billed per device minute), and that merging a PR with version bumps starts those releases,
then ask **Proceed** · **Correct a value** · **Abort**.

## Phase 3b — one PR moving every range

Skipped under `--release-only`. Branch `chore/fabric-consumers-<fabric-ver>` from `origin/<base-branch>`.

**Ranges.** In each package's `package.json`, change **every** `@qvac/fabric*` entry — the runtime
dependency, the desktop platform-package optionalDependencies and the mobile `@qvac/fabric-android-arm64` /
`@qvac/fabric-ios` dev and peer dependencies — to `^<fabric-ver>`, the version 3a confirmed. Edit only
string values under `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies`;
`peerDependenciesMeta` has `@qvac/fabric-*` keys whose values are objects and stay as they are. Leave no
entry on the old minor; mixed minors resolve two runtimes. Excluded packages move too, always:
`workspace-ranges` in `pr-checks.yml` fails while any range excludes the workspace `@qvac/fabric`. The PR
says why they are not released.

After a minor bump, a package that links server-context has not been able to build since the 2b merge
(`/qv-fabric-2-publish` 2b). This PR's range move is what fixes it, so open it soon after 2c, and keep
each such package in the CI dispatch below even when it is not released.

**Ranges between consumers.** Move each range 3a check 6 found to the dependency's new version
(`^<ver>`), in the same PR. PR CI can pass with an old range: pnpm links the workspace package only
when the range admits it (or an override in `pnpm-workspace.yaml` forces it, as
`"@qvac/tts-ggml>@qvac/asr-ggml": "workspace:*"` did), and otherwise installs the previous release and
only warns about its peers. The publish build's plain `npm install` installs the previous release, which
peers the previous `@qvac/fabric-*`, and fails with `ERESOLVE` (tts-ggml 0.18.0, fixed by
[#6115](https://github.com/tetherto/qvac/pull/6115) and a re-cut of its release branch; tts-ggml 0.19.0
again). Under `--changelog unreleased` no version moves, so these ranges move in the later bump PR.

**Consumer code.** Bring any consumer fix from Phase 1's validation branch, line by line with the editor,
never by checking out whole files. A behaviour change the fabric forces on a consumer (e.g. an API that
must now invalidate state) belongs here, with its test.

**Changelogs** — `--changelog` decides:

- `dated` — bump the minor of each package's `0.x` version in its `package.json`, unless the user
  explicitly asks for another bump (a patch, or a different version for one package). 3a shows every
  current → new version, so the user can correct one. Then add
  `## [<ver>] - <date>` at the top, folding any populated `## [Unreleased]` into it. Merging the PR
  starts every bumped package's release.
- `unreleased` — no version changes; add the entries under `## [Unreleased]` → `### Changed`, creating
  the heading if missing. Merging releases nothing; the releases start when a separate version-bump PR
  merges, watched with `--release-only`.

Never bump the version of an excluded package (`model-fit` or an `--exclude` name): the bump alone
releases it on merge. Its entry goes under `## [Unreleased]`.

A consumer whose ranges already moved has its dependency-move line already: a `--on-top-of-pr` Phase 2
moved them (`qv-fabric-1-validate/references/on-top-of-pr.md` step 4), or a feature PR did after 2c,
before or while this PR is open. Do not add a second one: under `dated`, fold the existing
`[Unreleased]` entry into the new heading like any other; under `unreleased`, leave it. When a rebase
conflicts on such a changelog, keep the line already on `<base-branch>`, drop the duplicate, and
regenerate the lockfile from `<base-branch>`'s rather than keeping git's merge of it. Before a force-push,
inspect every commit someone else pushed to the branch, show it, and ask **Force-push** · **Abort**; then
pin `--force-with-lease=<branch>:<their sha>`.

**Pins that move with the ranges.** In both changelog modes, move
`packages/llm-llamacpp/web/source-lock.json`: its `fabric` entry pins the fabric source the browser build
compiles, and `packages/llm-llamacpp/scripts/__tests__/web-fabric-pin.test.js` fails once the installed `@qvac/fabric` differs
from its `qvacFabric`. Point it at `v<VERSION>` as `packages/llm-llamacpp/AGENTS.md` says: `version`,
`commit`, the `codeload` tag `url`, the `sha256` of that tarball (`shasum -a 256` of the downloaded file),
and `qvacFabric`.

**Pins keyed on a consumer's version.** Under `dated`, move these with the version:

- A package that pins its own platform packages to its exact version (diffusion-cpp) also has
  `pnpm-workspace.yaml` selectors keyed on that version (`"@qvac/<pkg>@<ver>>@qvac/<pkg>-<platform>"`;
  find them with `git -C <repo> grep -n "@qvac/<pkg>@<old ver>>" origin/<base-branch> -- pnpm-workspace.yaml`).
  Move both the pins and the selectors, or the lockfile installs the previous release's platform packages
  for the workspace addon. Platform pins the publish slicer overwrites (asr-ggml, audiogen-ggml,
  tts-ggml) have no selectors; leave them.

Each entry carries, in this order:

1. `` `@qvac/fabric` dependency bumped `^<old>` -> `^<new>`, which carries `qvac-fabric` `<SHIPPED>` -> `<VERSION>` ``.
   It links the fabric bump PR and gives a one-line summary of what that fabric brings; the mobile dev
   and peer dependencies move with it.
   - `<SHIPPED>` is the qvac-fabric inside the `@qvac/fabric` `<old>` the consumers were on: the
     validation PR's 🎯 Problem names it.
   - Check it against `<old>`'s chain, as `/qv-fabric-rollout` § The shipped baseline says. It is never
     simply the newest tag before `<VERSION>`.
   - The summary covers every fabric PR since `v<SHIPPED>`.
2. The compatibility note when the minor broke ABI: which structs changed, that every addon loaded in one
   process must resolve the same `@qvac/fabric` minor, and that mobile apps move `@qvac/fabric` and its
   platform package together. State the RPC protocol version if it did not move.
3. Either "This package needed no code change for the new fabric." or the package's own change, with any
   behaviour a caller can observe.

**Lockfile.** `pnpm install --lockfile-only` (see `CONTRIBUTING.md`); the consumers should now link the
workspace `packages/fabric` again. Run `node scripts/ci/check-workspace-ranges.mjs` and report its result.
Under `dated`, packages outside the roster whose ranges do not admit the new consumer versions (the SDK and
`inference`) now install the previous consumer releases from npm until they move; that is expected. Check
that the only packages the lockfile adds are `@qvac/*` ones and that no third-party version changed.

**PR texts.** Title `chore[bc|notask]: move the fabric consumers to @qvac/fabric ^<fabric-ver>` (`[bc]` when the
minor broke ABI or a consumer's behaviour changed; the user's ticket replaces `notask`). Body: 🎯 Problem /
📝 How / 🧪 Tested / ⚠️ Breaking; Tested is the CI run below as a `[CI run](<url>)` line with its
commit, then the **Mobile** block below. If it bumps versions, say that merging it starts the npm release of every package it bumps, each
stopping at the `npm` gate.

Assert the diff touches only the roster's `package.json` and `CHANGELOG.md`, the consumer-fix files,
`packages/llm-llamacpp/web/source-lock.json`, the version-keyed `pnpm-workspace.yaml` selectors, and
`pnpm-lock.yaml`. Check the PR body as `/qv-fabric-rollout` § PR descriptions says (links, accuracy,
concision). Show the diff and the texts, then ask **Proceed** · **Abort** before committing, pushing and
opening the PR.

**CI.** After the push, one dispatch on the pushed branch for the whole set, bare directory names, any
excluded-from-CI packages left out:

```bash
gh workflow run pr-build-test.yml --repo tetherto/qvac --ref <branch> -f packages=<pkg>,<pkg>,...
gh run list --repo tetherto/qvac --workflow pr-build-test.yml --branch <branch> --event workflow_dispatch --limit 1 --json databaseId,headSha,url
```

The run's `headSha` must be the pushed commit; otherwise it tested something else. Open the PR with that
run in the Tested line and recheck the rendered links. Monitor the run to completion, investigate every
failed job and retry flaky ones at most once, per `/qv-fabric-rollout` § CI runs. Never merge the PR.

**Mobile.** Once the run's `merge` job has uploaded the `prebuilds-<dir>` bundles (it needs every build
leg green; `/qv-fabric-1-validate` Step 7 item 1), dispatch `mobile-tests.yml` for each package in the CI
set and each platform, one device per platform, with `prebuild_run_id=<this run>` and no
`dependency_prebuild_run_id`. Say first that Device Farm bills per device minute. This run uploads no
`prebuilds-fabric` bundle (`fabric` is not in `packages=`), so the phones install the published `@qvac/fabric` the new caret resolves, which is what the
releases ship against: each log must say `Installed @qvac/fabric-<platform>@<fabric-ver> from the
registry`. Keep a run map, read results from `test-results.json` and retry as `/qv-fabric-1-validate`
Step 7 says.

**Keep 🧪 Tested current without asking**, as `/qv-fabric-1-validate` Step 5 § Run links and results does:
the CI run line when it starts; then a **Mobile** block naming the devices and the fabric the phones
installed, with one line per package,
`<pkg> (<Android passed>/<total> / <iOS passed>/<total>): [Android](<url>), [iOS](<url>)`, filled in as
each run's results are read, and a retry's links replacing the old ones. Run the PR-description checks
before each edit and report each edit in one line.

**If the PR merges with jobs still queued or running**, say at once which platforms and packages have not
run, and keep monitoring the run: a failure there after the merge needs an owner before the `npm` gates
are approved.

## Phase 3c — release

After the bump merged; the merge already started the releases. For each package in the release set,
re-read its version on `origin/<base-branch>` and confirm npm does not have it yet: it is not in
`npm view @qvac/<pkg> versions --json`. (`npm view @qvac/<pkg>@<ver> version` exits 1 with `E404` for an
unpublished version on npm 11, the same error a mistyped name gives.)

**Ordering.** The auto-release starts every bumped package in parallel. When the RPC protocol version
moved, `llm-llamacpp` and `ggml-rpc-server` must both reach `latest`; until both gates are approved,
`latest` pairs mismatched protocols. Say so at the gate.

A dependent from 3a check 6 publishes only after its dependency is on npm. The auto-release waits on
`dependencies`, `peerDependencies` and `optionalDependencies`, not `devDependencies`, so a dependent that
names its dependency only in `devDependencies` starts its publish beside the dependency's, and its
`npm install` fails with `ETARGET` (no `^<ver>` on npm yet). Expect it, and say so at the gate. Once the
dependent's run has completed and `<ver>` is in `npm view @qvac/<dependency> versions --json`, ask, then
`gh run rerun <id> --failed` it: the release branch already has the new range, so the rerun installs the
published dependency and returns to the gate.

1. **Find the auto-release `push` run** for the merge commit (full 40-character sha) and print its row
   for every package:

   ```bash
   gh run list --repo tetherto/qvac --workflow addon-auto-release.yml --commit <merge-sha> --event push --json databaseId,event,conclusion,url
   ```

   `--event push` matters: hourly `schedule` runs land on the same commit until `main` moves, and
   `gh run list` shows only 20 runs. Its log prints the plan, `<dir>@<ver>: <action> (<reason>)`, before
   any branch is cut. `release` plans to cut the branch and start the publish; `dispatch` plans to start
   the publish on an existing branch. `wait` means a `@qvac/*` dependency range is not on npm yet; the
   hourly scan starts it once the dependency publishes. `skip` and `failed` carry their reason. The
   outcome is the run's step summary and any `::error title=Auto-release <dir>` line, since a planned
   `release` can still end as `failed` or `skip`. Print
   `package | version | action | release branch | publish run | tag`, and the excluded packages with
   reasons; a row for an excluded package means it was bumped by mistake, so stop and report it.
2. **Confirm each branch and publish run.** `release-<pkg>-<ver>` must point at `<merge-sha>`, and
   `gh run list --repo tetherto/qvac --workflow publish-npm.yml --branch release-<pkg>-<ver>` must show one
   `workflow_dispatch` run on it. **Never push a release branch or dispatch `publish-npm.yml` yourself**:
   a duplicate publish run of the same commit races the first.
   **Recovery** (no run after ~10 minutes, or a transient `failed` row): ask, then re-run the auto-release
   for the commit (`-f dry_run=true` previews it):

   ```bash
   gh workflow run addon-auto-release.yml --repo tetherto/qvac --ref main -f sha=<merge-sha>
   ```

   Cut a branch and dispatch `publish-npm.yml` by hand only if the user asks after that.
3. **Monitor to the gate** with a scratchpad polling script, at the gate interval and cap in
   `/qv-fabric-rollout` § CI runs; on the cap, report every run's state and stop. Once a run is
   `awaiting gate`, stop polling it. The gated job is `publish <pkg>` in environment `npm`; detect it
   with `gh api repos/tetherto/qvac/actions/runs/<id>/pending_deployments`, never by job name.
4. **Hand off** one line per package at its gate, in roster order, with no status:

   ```
   <pkg> <ver>: https://github.com/tetherto/qvac/actions/runs/<id>
   ```

   Below the list, one line for each package not at its gate (`waiting for <dependency>`, `failed`,
   `skipped: <reason>`), so the hand-off is never partial.

   **Never approve the deployment, and never run `npm publish` or `npm dist-tag`.**
5. **Failures.** Investigate per `/qv-fabric-rollout` § CI runs. The auto-release never restarts a publish
   run that did not succeed. Rerun with `gh run rerun <id> --failed` only after the run completes (it
   returns to the gate), at most once per run. A publish `E404` with an
   identical setup to a package that succeeded is a token/registry fault; a `--failed` rerun is the fix.
   Ask before rerunning.

## Verify and report

For each released package, after approval:

```bash
npm view @qvac/<pkg>@<ver> version dist-tags.latest dependencies
```

- `latest` is `<ver>` and `dependencies["@qvac/fabric"]` is `^<fabric-ver>` — the point of the pass.
- `bash .agents/skills/_lib/npm-public-check.sh <scratchpad>/fabric-3-public-check @qvac/<pkg>@<ver>`
  installs it without credentials; `PRIVATE` or `MISSING` after the npm cap in `/qv-fabric-rollout`
  § CI runs is a real problem (npm answers a restricted package with 404, so `MISSING` can mean not
  public). Use `--view` (metadata only) for a package with platform slices that do not
  match this host.
- `git -C <repo> ls-remote --tags origin "refs/tags/<tagPrefix>-v<ver>"` exists. No GitHub Release is
  created; that is expected.

Report it as one sentence stating the checks that passed for every package (`latest`, the
`^<fabric-ver>` fabric range, the tag, public access), naming only the exceptions, then one `<pkg> <ver>`
line per released package, in roster order. Name every excluded package and why. Release branches never merge back; offer to delete them.

## Shell discipline

No heredocs, `$()`, `&&`/`||`/`;` chaining, pipes or redirects in direct commands (`CLAUDE.md`). Range
edits and changelog entries across many packages go through a scratchpad script run with
`python3 -I <file>` or `bash <file>`; PR bodies and commit messages are scratchpad files passed with
`--body-file` / `-F`.
