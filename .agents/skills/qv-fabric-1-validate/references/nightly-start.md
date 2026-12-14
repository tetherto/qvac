# Starting Phase 1 from a Fabric Nightly run

`fabric-nightly.yml` runs on `main` on the schedule it declares. When the release branch named in
`.github/fabric-nightly.json` has a new untagged head, the nightly:

- pins a `qvac-fabric` overlay at that head on a short-lived `ci/fabric-nightly-<run>-<attempt>` branch;
- dispatches one `pr-build-test.yml` run for `fabric` and every `link:platform` consumer except
  `model-fit`;
- deletes the branch when the run ends.

That run has no mobile tests, chat-format check or size check. Its desktop and C++ results are the
same jobs as Phase 1 Step 6, built from the same kind of overlay, except the boundary tests (see
"What starting from it changes"). Step 0 therefore checks the nightly
first and asks whether to start from the commit it built instead of validating a different one.

## Find the newest nightly that built

```bash
gh api "repos/tetherto/qvac/actions/workflows/fabric-nightly.yml/runs?branch=main&per_page=10" --jq '.workflow_runs[] | select((.event == "schedule" or .event == "workflow_dispatch") and .path == ".github/workflows/fabric-nightly.yml" and .head_repository.full_name == "tetherto/qvac") | [.id, .event, .status, .conclusion, .created_at] | @tsv'
gh run view <nightly-run> --repo tetherto/qvac --json jobs --jq '.jobs[] | [.databaseId, .name, .conclusion] | @tsv'
```

Only this repo's own `schedule` and `workflow_dispatch` runs count. A fork's `pull_request` run can
carry an edited copy of the workflow on a branch named `main`, and its log lines would then pick the
commit Step 7 checks out with release secrets.

Take the newest completed run whose `prepare` job succeeded. A run whose `prepare` was skipped built
nothing, because its gate found no new commits. Save the `gate` and `prepare` logs to the scratchpad
(`gh api --allow-escape-sequences repos/tetherto/qvac/actions/jobs/<job-id>/logs`) and read these lines
from them:

- **gate:** `<branch> <sha9> (latest tag <tag>): run=true, <reason>`, plus one
  `… is tetherto/qvac-fabric-llm.cpp#<n> … approved by <login>` line per PR in the chain. A
  `forced (…)` reason means someone dispatched the nightly with `force: true`.
- **prepare:**
  - `qvac-fabric port <label> from tetherto/qvac-registry-vcpkg@<reg9>`: the registry commit whose
    port files it copied;
  - `REF <fabric-sha>`: the fabric commit it built;
  - `packages: fabric,…`: the consumers it tested;
  - `pr-build-test: …/runs/<child-run>`: the run that holds the results.

Then read the child run itself:

```bash
gh api repos/tetherto/qvac/actions/runs/<child-run> --jq '[.event, .path, .head_repository.full_name, .head_branch, .head_sha, .status, .conclusion] | @tsv'
gh api repos/tetherto/qvac/commits/<child-head-sha> --jq '.parents[0].sha'
```

The child run counts only as a `workflow_dispatch` of `.github/workflows/pr-build-test.yml` in
`tetherto/qvac` on a branch starting `ci/fabric-nightly-<nightly-run>-`. Otherwise do not offer the
nightly.

The parent is the `main` commit the nightly built its consumers from, the **nightly base** below. The
child's head commit stays readable by sha after the branch is deleted.

## When to offer it

Offer the nightly only when all of these hold. Otherwise say which one fails and go on with Step 0
as usual.

- Phase 1 runs neither `--on-top-of-pr` nor `--registry-pr`. The nightly built `main`'s consumers
  from the registry's port, so it never tested a feature branch's consumer changes or a registry PR's
  recipe.
- The gate's branch is the release branch Step 0 resolved. A fix-only patch's `temp-<build>.<minor>`
  branch is never the nightly's.
- The child run has completed.
- `v<VERSION>` does not exist, and the nightly's fabric sha is on the release branch:
  `compare/refs/heads/<branch>...<sha>` is `identical` or `behind`.
- The `packages:` line is `fabric` plus the npm roster minus `model-fit`. When a roster consumer is
  missing from it, the nightly can still be offered, but that consumer needs a Step 6 dispatch (below).
- The registry's `ports/qvac-fabric/` has not changed since the nightly's registry commit, so the nightly
  built the recipe Phase 2 publishes. Resolve `<reg-sha>` with
  `gh api repos/tetherto/qvac-registry-vcpkg/commits/<reg9> --jq .sha`; then
  `gh api repos/tetherto/qvac-registry-vcpkg/compare/<reg-sha>...HEAD --jq '[.files[].filename | select(startswith("ports/qvac-fabric/"))]'`
  must be empty.
- The portfile reads `${VERSION}` only in the fabric `REF` line. The nightly keeps the registry's
  version label while Step 2 writes `<VERSION>`, so the label must not reach the build.

## What to present, and the question

Show, beside the Step 0 summary:

```
  fabric nightly   <nightly-run> (<date> UTC) built <branch> <sha9>, pr-build-test <child-run>
                   <passed> of <total> build and test jobs passed; failed: <job> (<classification>: <first error>)
                   vs proposed ref: identical | <n> commits behind <ref9> | <n> commits ahead of <ref9>
```

- **Classify the failures first.** Classify every failed job per `/qv-fabric-rollout` § CI runs, from
  its first error, before showing the summary. "The nightly is red" is not a classification.
- **The proposed ref differs from the nightly's sha.** List the commits between them
  (`compare/<nightly-sha>...<ref>`). That is what the nightly did not test, or what it tested beyond
  the ref.

Then ask, with exactly:

- **Start from the nightly's commit**: `<fabric-ref>` becomes the nightly's sha, and its run stands in
  for the Step 6 desktop run (below);
- **Validate `<ref>` instead**: Phase 1 as usual, with a fresh Step 6 run;
- **Abort**.

Silence is not consent. The answer fixes the ref, and the regular Step 0 **Proceed** prompt follows.

## What starting from it changes

**Steps 1–5 are unchanged** and pin the nightly's sha. Step 2's port files from the registry's HEAD are
the ones the nightly built, since the offer requires them unchanged. The `Rollout-Overlay:` trailer
names the sha, so Phase 2 tags it.

**Step 6:** the child run is the desktop run, after these checks:

1. **Provenance**, as Step 6 says, from the child run's logs. The provider log shows
   `@<registry label>`, not `@<VERSION>`. Check instead that it installs from the overlay
   (`installing overlay port from here`) and downloads `…/archive/<sha>.tar.gz` for the pinned sha.
   The nightly adds the overlay to `packages/fabric/vcpkg-configuration.json` only
   (`fabric-nightly.yml`), so every other vcpkg roster manifest, the boundary tests' included, built the
   registry's `qvac-fabric` in the child run. Those packages are re-tested (below).
2. **Consumer drift.** Fetch first (the shared `.git` is shallow), then list what changed on `main`
   since the nightly base:

   ```bash
   git -C <repo> diff --stat <nightly-base> origin/main -- packages/fabric packages/<consumer> ...
   ```

   ```bash
   git -C <repo> diff --stat <nightly-base> origin/main -- .github scripts/ci vcpkg-overlays cmake pnpm-lock.yaml pnpm-workspace.yaml nx.json
   ```

   - **A consumer that changed** (first diff) is re-tested on the validation branch.
   - **Changes to CI and shared build inputs** (second diff) are listed for the user, who decides
     whether they need a re-run.
3. **Failures.** The child run cannot be rerun: `rerun --failed` gets `startup_failure` because its
   branch is gone. A flaky failure's one retry is therefore a re-test of that package on the
   validation branch.
4. **Size check** on the child run's `prebuild-fabric-<config>` artifacts.

Put every package that needs a re-test (drift, a retry, a roster consumer the nightly did not test, and
`fabric` plus each package owning a vcpkg roster manifest the nightly did not overlay) in **one**
dispatch:

```bash
gh workflow run pr-build-test.yml --repo tetherto/qvac --ref <validation-branch> -f packages=fabric,<pkg>,...
```

Monitor it per Step 6, including its `cpp-tests / fabric <config>` provenance. The dispatch always
runs, because the boundary tests never ran on the overlay in the child run.

**Step 6b:** unchanged; the nightly does not run it.

**Step 7:** the nightly ran no mobile tests, but its `merge` jobs uploaded every `prebuilds-*` bundle,
kept for 90 days (check `expired` in the artifacts listing). Dispatch on the validation branch with
the nightly's head commit as the checkout ref, so the test app matches the bundles:

```bash
gh workflow run mobile-tests.yml --repo tetherto/qvac --ref <validation-branch> -f ref=<child-head-sha> -f packages=<dir> -f platform=<Android|iOS> -f devices_custom="<device>" -f prebuild_run_id=<child-run> -f dependency_prebuild_run_id=<child-run>
```

- **If the checkout of that sha fails**, use the validation branch head as `ref`, but only for
  consumers the drift check found unchanged.
- **A consumer re-tested in the Step 6 dispatch** takes that run as both run ids, with the
  validation branch as `ref`.
- **Provenance** is proven in every mobile log as Step 7 says.

**Step 9:**

- **Provenance line:** desktop ran in the nightly's child run at fabric `<sha>`, plus the re-test run,
  which holds the boundary tests on the overlay.
- **Desktop line:** links the nightly run, the child run, and the re-test run.
- **Tested line:** the child run, `` [CI run](<url>) at `<child-head-sha9>` `` with the child run's URL. The run
  already exists, so Step 5's first body carries this line and the **Desktop** line.

A re-pin voids the nightly's results like any other: run Steps 6, 6b and 7 on the new pin.
