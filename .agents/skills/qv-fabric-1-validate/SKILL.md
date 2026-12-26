---
name: qv-fabric-1-validate
description: >-
  Phase 1 of a qvac-fabric rollout. Pins a vcpkg overlay port of qvac-fabric at an
  untagged fabric ref on every vcpkg roster manifest, opens a DO NOT MERGE validation PR, and runs
  desktop and mobile CI for every @qvac/fabric consumer on the fabric prebuild built
  from that ref, before the version is tagged or published. Use when validating a
  fabric release branch or fabric PR head against the monorepo consumers, or a
  registry PR that rebuilds a tagged version with a new recipe (--registry-pr).
argument-hint: "<fabric-version> <fabric-ref> [--exclude <pkg>[,<pkg>...]] [--on-top-of-pr <pr-url>] [--registry-pr <registry-pr-url>]"
disable-model-invocation: true
---

# Fabric Phase 1 — overlay validation

**Prerequisites:** the fabric change is merged to its `temp-<build>` release branch (or open as a
same-repo fabric PR); `v<VERSION>` does **not** exist yet. Under `--registry-pr` the opposite holds: the
tag exists, and what is validated is a registry PR's new recipe for it.

**Golden rule:** never bump `default-registry.baseline` in any `vcpkg-configuration.json`. See
`/qv-fabric-rollout`.

## How a consumer meets the new fabric

| Who | How |
|---|---|
| every manifest the **vcpkg roster** lists | `overlay-ports` in the `vcpkg-configuration.json` beside each manifest → its build compiles `qvac-fabric` from the overlay's pinned ref |
| every **npm consumer** of `@qvac/fabric` | `pr-build-test.yml` builds `fabric` as a provider in the same run and links its prebuild into each consumer's build (`link:platform`); mobile installs the `prebuilds-fabric` bundle |

Derive both rosters as `/qv-fabric-rollout` shows. Overlay only the vcpkg roster: an `overlay-ports` key in a
package whose `vcpkg.json` has no `qvac-fabric` dependency is never consulted.

## Modes

| Invocation | Where the overlay lands |
|---|---|
| default | a new validation branch `tmp-fabric-<VERSION>-validate` and a `DO NOT MERGE` validation PR |
| `--on-top-of-pr <pr-url>` | one revertable commit on an open feature PR that needs the new fabric — read [references/on-top-of-pr.md](references/on-top-of-pr.md) **before Step 0**; it overrides Steps 0, 2, 4 and 5 |
| `--registry-pr <url>` | combines with either row above. Validates a `tetherto/qvac-registry-vcpkg` PR that rebuilds an already-tagged `<VERSION>` with a new recipe (`<VERSION>#<n>`, for `/qv-fabric-2-publish --rebuild port-version`). Changes Steps 0–2 as marked |

The validation PR is never merged. `/qv-fabric-2-publish` closes it once the registry has published the
version.

## Step 0 — Preflight, then ask

Nothing below runs until the user approves.

**Values.** Use `<fabric-version>` and `<fabric-ref>` verbatim when given. The version is bare
(`11739.4.0`, not `v11739.4.0`); a `v`-prefixed value is malformed — say so and ask. When a value is not
given, derive it, first hit wins, and record the source:

1. This session — a version or ref the user stated.
2. The release branch the Fabric Nightly tracks: `branch` in `.github/fabric-nightly.json` on
   `origin/main`, when no `v<build>.*` tag is at its head (a tagged head is already released). The ref is
   that branch's HEAD. Propose the version from the previous tag on that branch
   (bump the minor for new fabric changes) and ask.
3. Only when that file is missing: the newest `temp-<build>` branch in `tetherto/qvac-fabric` with no
   `v<build>.*` tag at its head, and only if it contains the previous release tag
   (`compare/v<SHIPPED>...<candidate>` is `ahead`, with `<SHIPPED>` resolved as **What consumers ship
   today** below says). An upstream-sync branch has a higher build number, no tags and no fabric work; a
   candidate whose head is an upstream `(#NNNNN)` commit is not a release.

If none of these yields a value (for example, the nightly's branch head is already tagged), propose
nothing and ask the user for the version and ref.

A fix-only patch (`/qv-fabric-rollout` § Versions) is never derived: its version and its
`temp-<build>.<minor>` branch come from the user.

Never derive a version from the registry's latest entry, the newest `v*` tag or the current `version>=`
floor — all three hold the previous version.

**Check the Fabric Nightly before settling the ref.** `fabric-nightly.yml` runs desktop and C++ CI each
night on the release branch's untagged head. Follow
[references/nightly-start.md](references/nightly-start.md):

- find the newest nightly that built;
- classify its failures;
- compare its fabric sha with the proposed ref.

When it qualifies, ask **Start from the nightly's commit** · **Validate `<ref>` instead** · **Abort**
before the summary below. Starting from it pins the nightly's sha and reuses its run as the Step 6
desktop run, under the conditions that file lists. Skip this under `--registry-pr` and
`--on-top-of-pr`, and for a fix-only patch. The nightly built `main`'s consumers, so it never tested a
feature branch's consumer changes.

**Resolve read-only** (the fabric repo is public; no token):

| Fact | Command |
|---|---|
| ref → sha | a branch: `git ls-remote https://github.com/tetherto/qvac-fabric "refs/heads/<branch>"` (a bare name can match a tag too: `temp-12032` is both, at different commits). A sha: `gh api repos/tetherto/qvac-fabric/commits/<sha> --jq .sha` (`ls-remote` matches ref names only) |
| `v<VERSION>` absent | `git ls-remote --tags https://github.com/tetherto/qvac-fabric "v<VERSION>"` |
| origin of the commit | its release branch, `temp-<build>`, or `temp-<build>.<minor>` for a fix-only patch: `gh api repos/tetherto/qvac-fabric/compare/refs/heads/<release-branch>...<sha> --jq .status` is `identical` or `behind`. A fabric PR: `gh pr view <n> --repo tetherto/qvac-fabric --json isCrossRepository,headRefOid` shows `false` and that sha |

**Refuse a commit that is not on a `tetherto/qvac-fabric` branch.** GitHub serves a fork's
commits from the parent repo's `/archive/<sha>.tar.gz` too, so a fork PR head would build, and the fabric
provider job runs with the `release` environment's credentials and a read-write vcpkg binary cache that
release builds restore from. Never pin a fork commit, whatever the user's reason; ask for it to be pushed
to a same-repo branch instead.

**A PR head is validated as that sha only.** If the PR is squash- or rebase-merged, the merged commit is a
different sha. Phase 2 accepts it only when its tree equals the validated one
(`gh api repos/tetherto/qvac-fabric/commits/<sha> --jq .commit.tree.sha` matches for both);
otherwise re-validate the merged commit. Say so at the prompt when the ref is a PR head.

**`--registry-pr`:** read the PR with `gh pr view <n> --repo tetherto/qvac-registry-vcpkg --json state,headRefOid,isCrossRepository,files`.
Stop unless it is open, same-repo, and touches `ports/qvac-fabric/` (its versions DB may still be
pending). `v<VERSION>` must **exist** and its port `vcpkg.json` must carry `"version": "<VERSION>"` with a
`port-version` one above the registry's latest entry. The fabric ref is the tag; its compare and PR rows
above do not apply.

**What consumers ship today.** Resolve the latest `@qvac/fabric` on npm and the fabric tag it was
built from, `v<SHIPPED>`, as `/qv-fabric-rollout` § The shipped baseline says.

- Check that every link matches: npm `gitHead`, the `fabric-v<ver>` tag, the floor, the publish run's
  built version, and the fabric tag. On a mismatch, stop and ask.
- Every change list below starts from `v<SHIPPED>`, not the newest tag on the branch. The newest tag
  only sets the proposed version.
- Name any tag between `v<SHIPPED>` and the ref that was never published (`v12032.3.0` in the 12032.4.0
  rollout). Its changes are in the list, because consumers never received them.

Under `--registry-pr` the tag is `v<VERSION>` itself, so the compare below does not apply.

What changed since the shipped tag:

```bash
gh api repos/tetherto/qvac-fabric/compare/v<SHIPPED>...<sha> --paginate --jq '.commits[] | "\(.sha[0:9]) \(.commit.message | split("\n")[0])"'
```

Do not compare against `master`; it tracks upstream, not the release line. `--paginate` matters: each
page holds 250 commits, and a new upstream base brings over a thousand. (The compare's file list is
capped at 300 and is not paginated; the chat-format check lists files with `git diff` instead.)

Map the changed commits to their fabric PRs (`gh api repos/tetherto/qvac-fabric/commits/<sha>/pulls`)
and read each PR for **API/ABI changes** (struct fields, signatures, RPC protocol, op/type numbers) and
**behaviour changes a consumer can observe**. That list becomes the PR's ⚠️ section, the Phase 2b
version decision and the Phase 3 changelogs.

**Chat formats.** List the changed chat-format files (parsers, auto-parser, Jinja, vocab, architectures)
as [references/chat-format-check.md](references/chat-format-check.md) § New chat formats shows. Name every
new format and the GGUF Step 6b will audit it with; a new format with no GGUF is asked about here.

**Translation engines.** Only if `origin/main` has `packages/fabric/cmake/translation-source.json`: `@qvac/fabric`
builds its translation engines from the tag in that file, not from the overlay, so Phase 1 compiles the
last released `engines/translation` against the new ggml. Show
`git -C <fabric-clone> diff --stat v<SHIPPED> <sha> -- engines/translation` (the commits-only clone of
Step 6b). If it is not empty, the candidate's engine changes are first built after the tag is permanent:
say so in the PR's ⚠️ section, list it as an open item, and ask how to build them before Phase 2 tags (a
local build of `packages/fabric` configured with `-DFETCHCONTENT_SOURCE_DIR_QVAC_TRANSLATION=<dir>`, where
`<dir>` is a full checkout of `<sha>`, needs no tag). Never move the pin in Phase 1: `v<VERSION>` does not exist yet.

**Excluded consumers.** `model-fit` is always left out of CI (desktop and mobile), whether or not
`--exclude` names it; include it only when the user explicitly asks in this run. Its failures, in any run
that builds it anyway, are ignored. `--exclude` names further npm-roster packages to leave out. Validate
every name against the derived roster; an unknown name is a hard error.

**Present, then ask.** Label every value `(as given)` or `(derived: <source>)`:

```
Phase 1 — confirm before proceeding:

  fabric version   11739.4.0    (derived: temp-11739 head is untagged)
  validating ref   2aa8dbece    (derived: temp-11739 HEAD)  "<subject>"  <date>
  fabric nightly   <run> built 2aa8dbece: 269 of 276 passed; desktop run reused (user chose the nightly)
  origin           on temp-11739 (compare: identical) ✓
  tag v11739.4.0   does not exist yet ✓
  shipped on npm   @qvac/fabric 0.30.1 (latest; gitHead = fabric-v0.30.1) = qvac-fabric 11739.3.0#1
                   (floor 11739.3.0; publish run <id> built @11739.3.0#1) → tag v11739.3.0 ✓
  since v11739.3.0 10 merged fabric PRs: #429 #525 …   (unpublished tags in between: none)
  API/ABI          common_params_speculative_draft gains n_auto (#525); RPC protocol unchanged
  chat formats     new: none; changed: none
  translation      engines/translation unchanged since v11739.3.0   (only with the translation pin)
  overlay on       <each vcpkg roster manifest's directory>   (derived: vcpkg roster)
  CI consumers     <n>: <the npm roster minus excluded>
  excluded         model-fit (default)
  target           validation branch + DO NOT MERGE validation PR
```

Then ask with exactly **Proceed** · **Correct a value** · **Abort**. Silence is not consent.

## Step 1 — SHA512 of the ref's tarball

Use the `/archive/` URL, which is what vcpkg fetches; `gh api …/tarball/` has a different top-level
directory and a different hash. One command per call, files in the session scratchpad:

```bash
curl -fsSL https://github.com/tetherto/qvac-fabric/archive/<sha>.tar.gz -o <scratchpad>/fabric-<VERSION>.tgz
```

```bash
vcpkg hash <scratchpad>/fabric-<VERSION>.tgz
```

`vcpkg hash` is the only accepted method. Do not seed a placeholder hash and read the real one off a
failed CI fetch. An HTTP 429 from the download is GitHub rate limiting: wait a minute and retry.

Skip this step under `--registry-pr`: the tag tarball and its `SHA512` are already in the registry port.

## Step 2 — Overlay port

Branch from `origin/main` (`tmp-fabric-<VERSION>-validate`); under `--on-top-of-pr`, do not branch —
work on the checked-out PR head. Record the registry's default-branch commit, then copy **every file**
in its `ports/qvac-fabric/` at that commit into `vcpkg-overlays/ports/qvac-fabric/`, and record the
list — Step 4 counts it. Phase 2a checks the registry port has not changed since that commit, and the PR's
📝 How names it:

```bash
gh api repos/tetherto/qvac-registry-vcpkg/commits/HEAD --jq .sha
```

```bash
gh api "repos/tetherto/qvac-registry-vcpkg/contents/ports/qvac-fabric?ref=<registry-sha>" --jq '.[].name'
```

Then make these edits, and nothing else:

- `portfile.cmake`: in the `vcpkg_from_github` with `REPO tetherto/qvac-fabric`, `REF <sha>`
  (the tag does not exist yet) and `SHA512 <hash>`. Keep the rest of that call as the registry has it;
  do not add a `HEAD_REF`. The CUDA block's `vcpkg_from_github` (`REPO NVIDIA/cutlass`) has its own
  `REF` and `SHA512`; leave it alone.
- `vcpkg.json`: `"version": "<VERSION>"`, and drop any `port-version`.

Then check the pins the copied recipe holds against fabric at `<sha>`, before anything is pushed:

- the CUTLASS `GIT_TAG` in fabric's `ggml/src/ggml-cuda/CMakeLists.txt` equals the port's
  `QVAC_CUTLASS_REF`. The port stops the CUDA providers with `FATAL_ERROR` on a mismatch, hours into CI;
- the flash-attention and CUTLASS commits in the port's `spark-attention.cmake` equal those in fabric's
  `ggml/src/ggml-cuda/spark-flash/sources.cmake`. Nothing checks these two.

A mismatch means the recipe itself must change, which is a registry change (validated afterwards with
`--registry-pr`): stop and report it.

**`--registry-pr`:** copy the files from the registry PR's head sha instead (`?ref=<headRefOid>` on the
contents call), byte for byte, and edit nothing — `REF v${VERSION}`, the `SHA512` and the
`port-version` stay, so the provider log shows `@<VERSION>#<n>`. Check each copied file's git blob sha
against the PR head's tree. Record the registry PR's head sha: a push to that PR voids the validation like
a re-pin (Step 8).

`vcpkg-overlays/` already holds `triplets/` and `toolchains/`; if it is absent on `origin/main`, stop —
the overlay path below would be wrong.

## Step 3 — Point the vcpkg roster at it

In the `vcpkg-configuration.json` beside each vcpkg roster manifest, add the overlay path relative to that
file's directory:

```json
"overlay-ports": ["../../vcpkg-overlays/ports"]
```

That is the path from a config directly under `packages/<pkg>/`. Add one `../` per directory deeper: a
config two levels further down (`packages/<pkg>/test/native/`) needs `"../../../../vcpkg-overlays/ports"`.
A manifest without the key builds and tests the registry's `qvac-fabric` instead of the overlay.

Change nothing else: no baseline, no `version>=`. The overlay bypasses version resolution, so only the
overlay's own version matters. A wrong path errors nowhere — Step 6 checks that the overlay was used.

## Step 4 — Assert the diff

Stage the change (`git -C <wt> add vcpkg-overlays/ports/qvac-fabric` plus each Step 3 `vcpkg-configuration.json`),
then `git -C <wt> diff --cached --stat origin/main` must show exactly `<v> + <p>` files: `<v>` configs from
Step 3 and `<p>` port files from Step 2. An unstaged `git diff` leaves out the new port files, which are
untracked. State the expected number, then compare. More means something was swept in; fewer means a file
was missed. Then `git -C <wt> status --short` must list nothing else: a helper's output left in the
worktree is invisible to the staged count. Write every helper output to the scratchpad. Under `--on-top-of-pr`, compare against `HEAD` instead (`git -C <wt> diff --cached --stat
HEAD`): against `origin/main` the feature PR's own files would be counted too.

## Step 5 — Commit, push, open the PR

Write the commit message and PR body with the file-writing tool into the scratchpad and pass them with
`-F` / `--body-file`. Commit subject:

```
chore[notask]: DO NOT MERGE, overlay-validate fabric against qvac-fabric <VERSION>
```

Use the ticket the user gave in place of `[notask]` (`QVAC-123 chore: …`); never copy a ticket from a
related PR. End the message with the trailer `/qv-fabric-2-publish` greps for:

```
Rollout-Overlay: qvac-fabric <VERSION> ref=<fabric-ref> sha=<fabric-sha>
```

Every later re-pin commit carries a fresh trailer for its new pin; Phase 2 reads the newest one and
cross-checks it against the overlay `portfile.cmake`'s fabric `REF` (the `REPO tetherto/qvac-fabric`
call) at the branch head. Under `--registry-pr`
the trailer is `Rollout-Overlay: qvac-fabric <VERSION>#<n> ref=v<VERSION> registry-pr=<n>@<head-sha>`.

PR body, in this order:

1. `## DO NOT MERGE` — validation scaffolding, closed unmerged by Phase 2.
2. `## 🎯 Problem` — the release branch and the pinned sha. Then:
   - the latest `@qvac/fabric` on npm and the fabric tag it ships: `` `@qvac/fabric` <ver> (npm
     `latest`) ships qvac-fabric `<SHIPPED>` ([`v<SHIPPED>`](<url>)) ``, the pair checked in Step 0;
   - how many commits and fabric PRs the ref is past `v<SHIPPED>`, with every PR listed and linked;
   - any unpublished tag in between, named.
3. `## 📝 How` — the overlay (copied from which registry port version and registry commit, what differs), which configs point
   at it, the derived rosters, and that `version>=` and the baseline are untouched.
4. `## 🧪 Tested` — one line: a `[CI run](<url>)` link and the commit it ran at, filled in as soon as
   Step 6's run starts.
5. `## 🔬 Validation runs` — filled in at Step 9.
6. `## ⚠️ Breaking` — the API/ABI and behaviour changes from Step 0, and "None in this PR."

Check the body as `/qv-fabric-rollout` § PR descriptions says: every link goes to the intended repo,
every claim is true at the pinned commits, and it is concise. Then show the diff stat, commit, branch,
title and body, and ask **Proceed** · **Abort** before pushing and creating the PR. Create it
**without labels** and not as a draft; CI is dispatched in Step 6. Recheck the rendered links once it
exists.

### Run links and results go into the body automatically

Once the validation PR exists, keep its body current without asking. At each point below, edit the
body file in the scratchpad and apply it with `gh pr edit --body-file`:

- **Step 6's run starts:**
  - the 🧪 Tested line becomes `` [CI run](<url>) at `<sha9>` ``;
  - the **Desktop** line names the run and says it is in progress.
- **Step 6's run completes**, with every failure classified: fill in the **Desktop**, provenance,
  **Not attributable** and **Not run** lines.
- **Step 7's mobile runs start:** the **Mobile** line names the device per platform. Under it goes one
  sub-bullet per consumer with its Android and iOS run links, marked in progress.
- **Each mobile run completes** and its `test-results.json` has been read: that consumer's sub-bullet
  shows its result as `<pkg> (<Android tests> / <iOS tests>): [Android](<url>), [iOS](<url>)`.
  Note a failure's classification, and anything that is not on the PR's builds (a helper package from
  npm, for example).
- **Step 6b finishes:** fill in the **Chat formats** line.
- **A retry, a re-test or a re-pin:** replace the affected links. A re-pin also rewrites the Tested line
  and marks the earlier results void.

Recent `gh` prints the run's URL on dispatch. Either way, confirm it with
`gh run list --workflow <file> --branch <branch> --event workflow_dispatch --json databaseId,headSha,createdAt`:
take the run created after the dispatch, and check its `headSha` is the pushed commit.

Before each edit, run the `/qv-fabric-rollout` § PR descriptions checks. After it, recheck the rendered
links and report the edit in chat in one line.

Only Step 5's first body, and any later change to 🎯 Problem, 📝 How or ⚠️ Breaking, need **Proceed** ·
**Abort**. Under `--on-top-of-pr` the PR is someone else's feature PR: never edit its body; report the
runs in chat instead.

## Step 6 — Desktop and C++ CI

**Started from the nightly** (Step 0): the nightly's `pr-build-test` run is this step's run. Prove
provenance and check consumer drift as [references/nightly-start.md](references/nightly-start.md) says,
and dispatch only the packages it lists for a re-test.

Otherwise dispatch one run on the validation branch:

```bash
gh workflow run pr-build-test.yml --repo tetherto/qvac --ref <branch> -f packages=fabric,<consumer>,<consumer>,...
```

- `packages` takes bare directory names (`llm-llamacpp`, not `packages/llm-llamacpp`); a path selects
  nothing. Include `fabric` so its bundle is uploaded for mobile.
- A dispatch routes every stage on; the PR event alone routes by labels and does not build the consumers.
  Do not add CI labels.
- `fabric` builds first as a provider, once per platform configuration; each consumer's build downloads
  that `prebuild-fabric-<config>` artifact and links it.
- Opening the validation PR also starts a `pr-build-test.yml` run through `workflow_run`, listed on `main`
  and titled `PR build and test <sha>`. It is routed by labels and paths, shares the runners, and is not
  the validation: read results only from the dispatched run.
- One failed build leg skips every test job and the `merge` job. Until the rerun, nothing was tested:
  never report the green build jobs as results.

**Prove provenance before trusting any result** — from the logs first:

- with the translation pin, a `Fabric translation source is pinned to v<old>, but the installed port is <new>`
  warning in the fabric provider log is expected in every Phase 1 and Fabric Nightly run (the pin still
  names the last release); it is not a failure;
- the fabric provider log shows `Building qvac-fabric[…]:<triplet>@<VERSION>` (`@<VERSION>#<n>` under
  `--registry-pr`) resolved from the overlay (not `Restored … from the binary cache` for an older
  version). A `providers / reuse fabric <config>` job has no build line: follow it to the run it reused
  and check the line there;
- each `cpp-tests / fabric <config>` log shows the boundary tests' own install,
  `qvac-fabric[…]:boundary-x64-{linux,windows}@<VERSION> -- <path>` (`@<VERSION>#<n>` under
  `--registry-pr`), where `<path>` ends in `vcpkg-overlays/ports/qvac-fabric` (Windows prints
  `vcpkg-overlays/ports\qvac-fabric`). It builds from
  `packages/fabric/test/native`, not from the provider's prebuild;
- each consumer's build log shows the same run's `prebuild-fabric-<config>` downloaded and linked. A
  `build / reuse <pkg> <config>` job instead downloads `prebuild-cache-<pkg>-<config>-<hash>` from another
  run: check that run is on the same branch with the same overlay `REF` (an earlier commit is fine when
  the cache key matched);
- test jobs (`desktop / …`, `cpp-tests / …`) download only the consumer's
  `prebuild-<pkg>-<platform>-<arch>` artifact (a `linux-x64-gpu` test leg takes `…-linux-x64`), which bundles fabric as `packages/fabric/prebuilds/<host>/qvac__fabric-<host>.bare`. When the
  logs leave a failing job's fabric in doubt, download that artifact once per platform configuration (every
  consumer on a config bundles the same fabric) and search the binary for the source tree it was compiled
  from, from a scratchpad script: `grep -a -o -m1 'buildtrees/qvac-fabric/src/[^/]*' <file>`. Never print
  `strings` of the binary; it is 100–250 MB. vcpkg names `<dir>` after the last 10 characters of the port's
  `REF`, so a sha pin shows those characters and a tag shows `v<VERSION>`.

**Size check** — `pr-build-test.yml` never packs the npm platform packages, so an over-size fabric is
otherwise found only in the release run, after the bump has merged: `tarball size fabric` reports it
before the npm gate, and the publish fails it after approval (see `/qv-fabric-rollout` § Gotchas). Once
the providers finish, always run it, from a scratchpad script in a fresh scratchpad directory (several
hundred MB of downloads):

1. `gh run download <run> --repo tetherto/qvac --pattern 'prebuild-fabric-*' --dir <dl>`, then copy every
   artifact directory's contents into one root, as the publish job's merged download does. The staging
   directory is `<root>/packages/fabric/prebuilds`.
2. Export `packages/fabric`, tracked files only:
   `git -C <wt> archive --output=<scratch>/fabric.tar HEAD packages/fabric`, then
   `tar -xf <scratch>/fabric.tar -C <x>`. `<fabric-dir>` is `<x>/packages/fabric`.
3. Read `<extra-dirs>`: the `prebuildExtraDirs` array in `packages/fabric/project.json`, joined with spaces.
4. Place the prebuilds as the publish job does: run `.github/actions/prebuilds-place/prebuilds-place.mjs`
   with `STAGING=<staging>`, `WORKDIR=<fabric-dir>` and `EXTRA_DIRS="<extra-dirs>"` in its environment.
5. `node scripts/ci/slice-platform-packages.mjs --workdir <fabric-dir> --out-dir <slices-dir> --keep-dirs "<extra-dirs>"`,
   then `npm pack --dry-run --json --ignore-scripts` in each slice.

Run both `node` scripts from `<wt>` with `env -u NPM_TOKEN -u HF_TOKEN -u GH_TOKEN -u GITHUB_TOKEN` in front: under
`--on-top-of-pr` they come from a feature branch. Under `--on-top-of-pr`, first check they are `main`'s
(`git -C <wt> diff --exit-code origin/main -- .github/actions/prebuilds-place scripts/ci/slice-platform-packages.mjs`),
and ask before running a changed one.

Report every slice's packed bytes and its headroom against the `checkPackageSizes` cap, read from that
file each time (`/qv-fabric-rollout` § Gotchas). A slice over the cap blocks the release: report it in
Step 9 before anything is tagged.

**Monitor, investigate, retry once** — follow `/qv-fabric-rollout` § CI runs:

- Poll in the background; stop first when the fabric provider jobs complete and prove provenance (above)
  before reading any consumer result, then poll on to the run's completion.
- Triage `fabric` first: it is the runtime every consumer links, so a break there explains the rest.
- Investigate every failed job from its log's first error and classify it (fabric, consumer,
  pre-existing, known environment, flaky, excluded) with evidence.
- Once the run completes, rerun flaky failures once with `gh run rerun <id> --failed`; a job that fails
  again is a real failure. No second rerun, and a new dispatch only if the user asks.

As soon as the run appears, put it in the PR body's 🧪 Tested and **Desktop** lines. Fill in the
results when it completes. Both edits are automatic (Step 5 § Run links and results).

## Step 6b — Chat-format check

Consumer tests run only the models they use, so a new or changed chat format can pass all of CI and
still lose its markers in the llm addon or reach the SDK with no tool dialect (Inkling 2 in 12032.2.0:
qvac#6055). While Step 6 runs, follow [references/chat-format-check.md](references/chat-format-check.md):
install the overlay port with vcpkg, run `scripts/chat_format_audit.cpp` built against it on every llm
registry model hosted on Hugging Face (the others are listed under **Not run**) and every new format's
model (metadata only, no weights), and judge the result with
`scripts/chat_format_report.py` against `origin/main`.

- Every `LOST`, `TAG-DROPPED` and `NO-DIALECT` finding is classified **new** or **pre-existing** by
  re-running at `v<SHIPPED>` (what consumers run today), and every new one gets an owner (fix PR or ticket) before consumers can
  pick up this fabric: before Phase 3's PR merges on a minor, before the Phase 2b bump PR merges on a
  patch (no Phase 3 follows; the existing carets pick the patch up). They do not block the tag;
  present them at Step 9.
- A `NOT-AUDITED` model goes through the same-vocabulary fallback, or is listed under **Not run**.
- Re-run the check after a re-pin, like Steps 6–7.
- **Skip it under `--registry-pr`** unless the registry PR adds or changes source patches (a `PATCHES`
  entry in `portfile.cmake`, or a `.patch` file): a port-version rebuild otherwise compiles the tag's own
  source, so the chat layer is the one already shipped and every finding would be pre-existing. List it
  under **Not run** with that reason.

## Step 7 — Mobile CI

Mobile mechanics — inputs, test filters, devices, reading results — are owned by
`/qv-mobile-test-dispatch` and `docs/ci/MOBILE-ON-DEMAND.md`. Started from the nightly, the run ids and
`ref` come from [references/nightly-start.md](references/nightly-start.md) § Step 7. What a rollout adds:

1. **The device must get this ref's fabric and the consumer's bundle.** Fabric comes from a
   `prebuilds-fabric` artifact, taken from `dependency_prebuild_run_id`, else from the `prebuild_run_id`
   run; the consumer comes from that run's `prebuilds-<dir>`. Check the Step 6 run has both for every
   consumer you will dispatch:

   ```bash
   gh api "repos/tetherto/qvac/actions/runs/<run-id>/artifacts?per_page=100" --paginate --jq '.artifacts[].name'
   ```

   Without `per_page` and `--paginate` the API returns only the first 30 of the run's artifacts (a full
   run has over 300).

   The `merge` job that uploads every `prebuilds-*` bundle runs only when **every** build leg succeeded,
   so one failed leg removes all of them. Fix that first: the run's one `rerun --failed` (after it
   completes) rebuilds the failed legs and the bundles. If the leg fails again for a consumer reason,
   ask, then dispatch `pr-build-test.yml -f packages=fabric,<the consumers that built>` on the same branch, once
   the first run has completed (same-ref dispatches cancel each other), and pass it as both run ids.
   `-f packages=fabric` alone uploads per-config artifacts only.
2. **Dispatch per consumer and platform**, after that consumer passed desktop on at least one platform:

   ```bash
   gh workflow run mobile-tests.yml --repo tetherto/qvac --ref <branch> -f packages=<dir> -f platform=Android -f device="<device>" -f prebuild_run_id=<step-6-run> -f dependency_prebuild_run_id=<bundle-run>
   ```

   Pick the device from the `device` choice list in `.github/workflows/mobile-tests.yml`;
   `devices_custom` is only for a model the list lacks, and a typo there fails on Device Farm. One supported device per platform unless the user asks for more. Device Farm bills per device
   minute — say so before a large fan-out. A second dispatch of the same ref, package and platform
   cancels the first. The group includes the platform, so the Android and iOS runs of a package, and
   every package, can be dispatched together; `docs/ci/MOBILE-ON-DEMAND.md` still says to dispatch them
   one after the other, which no longer matches the workflow.
   Every npm consumer has a `test:mobile` target (`ggml-rpc-server` included), so the full set is
   2 × the CI consumer count.
   Every run is titled `Mobile tests`, so neither the title nor the API names its package or platform.
   Dispatch from a scratchpad script in a fixed order and save a run map (run id → package and platform),
   confirmed from each run's job name (`mobile / <pkg> android-arm64` or `ios-arm64`); every later step reads it.
   On a branch with an open PR, the workflow itself posts and updates one bot comment per package and
   platform. That is not the agent posting; add no comments of your own, and keep the PR body as the
   summary.
3. **Prove provenance in every mobile log**: `Installed @qvac/fabric-<platform>@… from @qvac/fabric's
   prebuilds`. `… from the registry` means the run tested the published runtime: cancel it, fix the
   bundle, re-dispatch. Never report it as a result. The version in that line is the branch's unbumped
   `packages/fabric/package.json` version; the phrase `from @qvac/fabric's prebuilds` is the proof. GitHub
   serves a job's log only once the job completes, so check it as each run finishes.
4. **A device-queue timeout is not a failure.** Re-run only the groups that never ran, with `tests=` and,
   if the queue persists, another supported device. Do not `rerun --failed` a run whose passed shards
   would repeat. That re-dispatch is the run's one retry.
5. Read the verdict from `test-results.json`, not the workflow conclusion. It is inside the run's
   `console-logs-<pkg>-<platform>` artifact as `<device>/…_test-results.json`, one file per Device Farm
   group: add the groups up. The job
   log's `PASSED (n/n …)` lines count Device Farm steps, not tests.
6. Monitor, investigate and retry per `/qv-fabric-rollout` § CI runs: every failed test is classified from
   its log, and a flaky one gets one retry at most.
7. Put each run's link in the PR body's **Mobile** line as soon as it starts, and its result once read.
   Both edits are automatic (Step 5 § Run links and results).

## Step 8 — Fix, or prove it is not the fabric

- **Consumer breaks** (API drift, new failure modes): fix the specific lines in the consumer on the
  validation branch, as separate commits. They move into Phase 3's PR later, which makes the
  `@qvac/fabric` release a minor (`/qv-fabric-rollout` § Versions has the one exception).
- **Timeouts**: calibrate with a comment saying why. Never skip, disable or weaken a test.
- **A failure you believe is pre-existing** must be shown, not asserted. First check when the failing test
  was added (`/qv-fabric-rollout` § CI runs, pre-existing): no run older than the test can be its baseline.
  Then show the same job failing in a run of
  `main` itself (for `pr-build-test.yml`, a `workflow_dispatch` run on `main` titled
  `PR build and test main` — see `/qv-fabric-rollout` § CI runs), or an A/B against the previous fabric under the same CI (two runs that differ only in the
  overlay ref). If both sides fail alike, it is not the fabric.
  - When `main` has no recent run of the job, the A/B is `pr-build-test.yml --ref main -f packages=fabric,<pkg>,...`:
    `main` builds the published fabric from the registry under the same CI.
  - Put every package under suspicion in **one** dispatch. Runs of `pr-build-test.yml` on the same ref share a
    concurrency group, so a second dispatch on `main` cancels the first.
  - The A/B is a new CI run: ask before dispatching it. If the user declines, record the failure in the PR
    as unclassified with no `main` baseline, give it an owner (below), and list it as an open item at
    hand-off. It is not pre-existing and not green.
- **Every failure that is not the fabric's still gets an owner** before hand-off: either a fix PR, opened
  for review (on the validation branch for a consumer break, or its own PR against `main` for a bug that
  predates this fabric), or an issue or ticket raised to the package's owner. Ask before opening or posting
  either. List each with its link in the PR's **Not attributable** line and at hand-off.

A re-pin (new `REF`/`SHA512`, or under `--registry-pr` a new registry PR head) voids every earlier
result. Commit it with a fresh `Rollout-Overlay:` trailer (Step 5), re-run Steps 6, 6b and 7 and say so
in the PR.

## Step 9 — Record the validation in the PR

"Green" means every consumer in the CI set passed desktop, C++ and mobile on both platforms, on this ref,
with provenance proven and every platform package within the size cap (Step 6), and the chat-format
check (Step 6b) has no new finding without an owner — or each exception is cited as pre-existing
(Step 8) or listed as not run.

Update the validation PR body's `## 🔬 Validation runs`:

- one line on provenance: which run's fabric desktop linked, which run's bundle mobile installed (the
  nightly's runs, when Step 0 started from it);
- **Desktop**: the run, the platforms, and any failure with why it is not attributable;
- **Mobile**: per consumer, the Android and iOS run links, the device, and the groups each covered;
- **Chat formats**: models audited (registry sweep plus each new format's GGUF), the llm and SDK
  revision judged against, and each finding with its classification and owner;
- **Not attributable to this fabric**, with the evidence; **Not run**, with the reason (including
  changed translation engines that this run could not build, from Step 0).

Steps 6, 6b and 7 have written most of this already. Finish it the same automatic way (Step 5 § Run
links and results): run the checks, edit the body, recheck the links, and report the edit in chat.

## Step 10 — Hand off

Report the validation PR, the fabric ref and every open item, chat-format findings included. If the user
wants a Slack note, print it for
them to post:

```
qvac-fabric <VERSION> validated: https://github.com/tetherto/qvac/pull/<N> (DO NOT MERGE — overlay
validation; runs are in its description). Next: tag v<VERSION> and publish the port.
```

Then stop. `/qv-fabric-2-publish` takes over once every mobile run (Step 7) has completed and been read,
and the user confirms the ref to tag. Never hand off for tagging while a mobile run is still in progress.

## Shell discipline

No heredocs, `$()`, `&&`/`||`/`;` chaining, pipes or redirects in direct commands (`CLAUDE.md`). Use
`git -C <path>` and `gh --repo <repo>`. Loops (polling runs, grepping logs) go in a scratchpad script run
with `bash <file>`. `--jq` inside `gh api` is jq filtering, not a shell pipe.
