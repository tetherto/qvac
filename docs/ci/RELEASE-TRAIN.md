# Release trains

A release train releases a set of packages that depend on each other, from one
`release-train-<train>-<x.y.z>` branch, behind one npm approval. Every package
in the train moves in every train release, so each release carries the latest
of the whole chain. nx publishes them in dependency order and skips the
dependents of a package that fails.

`.github/release-trains.json` lists the trains.

A single package can still be released on its own (a hotfix) from
`release-<slug>-<x.y.z>` through `publish-npm.yml`, and `tetherto-qvac-sdk`
through `publish-pypi.yml` from `release-sdk-<x.y.z>`. The next train moves it
above that version.

## Configuration

- **`nx.json` `release.groups`** holds the packages. A `fixed` group gives all
  its packages one version; an `independent` group versions each on its own.
  Version settings that differ from the nx default:
  - `versionPlans: true`: bumps come from `.nx/version-plans/`, not commits.
  - `updateDependents: "auto"`: the default (`always`) also bumps dependents
    outside the release groups.
  - `preserveMatchingDependencyRanges: false`: dependents' ranges always move
    to the new version.
  - `adjustSemverBumpsForZeroMajorVersion: false`: a `minor` on `0.x` stays a
    minor.
- **`.github/release-trains.json`** joins groups into a train:
  - `groups`. Two trains may share a group only when one holds every group of
    the other.
  - `anchorGroup`, a fixed group whose version names the branch, or
    `anchorProject`, one package whose version does
  - `githubRelease`: the one package that also gets a GitHub release, on its
    tag. Every package gets a `<slug>-v<version>` tag.
  - `checks`: the check jobs in `release-train.yml` that must pass;
    `package-checks` runs each package's `project.json` targets through
    `sdk-checks.yml`

A train builds, checks and publishes against npm for every workspace package
its packages depend on outside the train, development dependencies included.
`release-train.mjs` reads them from the `package.json` files, so no list is
kept. A workspace copy can hold changes its package has not released, and a
native addon's copy has no prebuilds, so the train never links one (see
[Making a release](#making-a-release)).

## Making a release

1. Bring every range between train packages up to the current workspace
   version (for example the plugins' `@qvac/sdk-tools` and `@qvac/ai-sdk-provider`).
   nx only rewrites a range it can see as a workspace link.
2. Regenerate each package's NOTICE. The generator runs `npm install` in the
   package directory, which fails once the version pass has moved a train
   dependency to a version npm does not have yet. It also replaces the
   package's `node_modules`; run `pnpm install --frozen-lockfile` afterwards.
3. Write `.nx/version-plans/<ticket>.md` with a bump for every train package.
   Keys are group or project names; values are relative bumps (`major`,
   `minor`, `patch`, `pre*`). nx requires a message after the frontmatter.

   ```markdown
   ---
   <fixed group>: minor
   "<package of an independent group>": patch
   ---

   Release the <train> train.
   ```

4. Apply it, after reading the dry run, then delete the plan. nx leaves it in
   place and applies every plan on disk on its next run. Do not pass
   `--groups`, `--projects` or a version specifier.

   ```bash
   pnpm exec nx release version --dry-run
   pnpm exec nx release version
   rm .nx/version-plans/<ticket>.md
   ```

5. Write a changelog section for each package (`qv-sdk-changelog`). The
   `@qvac/sdk` section also carries the Python, Kotlin and Swift clients, which
   have no changelog of their own. The clients are generated from the SDK at
   build time, and the Python and Swift packages take the SDK's version. When the train moves
   `@qvac/sdk`, bring `packages/sdk-kotlin/package.json`'s version and
   `@qvac/sdk` pin to its new version (the `sdk-kotlin` sync of
   `qv-sdk-inference-version`). The `sdk-kotlin` check fails on a Kotlin version
   that does not match, and sdk-kotlin's typecheck in `sdk-checks.yml` checks it
   on both PRs.

   For a train with `sdk-swift`, refresh the [Swift release lock](../../packages/sdk-swift/ci/README.md#refresh-reviewed-dependencies)
   from the repository root after the SDK and inference manifests are final.
   Review the generated manifest and lock and carry both in the release PR and
   backmerge. The train checks the committed files before publishing or tagging.

   ```bash
   npm exec --yes --ignore-scripts --logs-dir=/dev/null --package=npm@11.20.0 -- node packages/sdk-swift/ci/release-dependencies.mjs refresh
   git diff -- packages/sdk-swift/ci/release-dependencies/
   ```

   Take every package outside the train out of the workspace in a separate
   commit. pnpm links a workspace package whenever its version satisfies the
   range, so the train would otherwise build against the workspace copy
   instead of the version on npm. Each of them needs a version on npm that the
   train's range accepts, or the install fails:

   ```bash
   node .github/scripts/release-train.mjs exclude <train>
   pnpm install --lockfile-only
   git add pnpm-workspace.yaml pnpm-lock.yaml
   ```

   When the train moves `@qvac/sdk` to a new minor, regenerate its API summary,
   `packages/sdk/docs/users/reference/api.mdx`, from the source the release
   ships, and carry it in both the release PR and the backmerge. A patch keeps
   the summary of its minor, and the generator refuses a line already released.

   ```bash
   cd docs/website && bun run scripts/generate-api-docs.ts <sdk x.y.z> --force-extract
   git diff --stat -- ../../packages/sdk/docs/users/reference/api.mdx
   ```

   The diff must change the page body, not only its title: a one-line diff
   means TypeDoc did not re-run. The generator also points the line's
   `Release Notes` sidebar entry (`reference/meta.json`) at the new minor's
   GitHub release. When the release PR merges, the documentation pin lands on
   the merge commit (step 6), so the published line carries the new summary.

6. Cut `release-train-<train>-<anchor version>` from `upstream/main`. Open the
   release PR into it from a head not named `release-*`, and the backmerge PR
   into `main` from `backmerge/release-train-<train>-<anchor version>`. The
   backmerge keeps `main`'s `pnpm-workspace.yaml` and regenerates
   `pnpm-lock.yaml` from it.

   The documentation site has one step, and it starts on its own when the
   release PR merges (step 7). That merge brings the new versions onto the
   train branch and starts `docs-pin-update.yml`, which pins the line of each
   package the train moves that has a versions file under
   [`docs/website/versions/`](../website/versions/), and opens one PR into `main` with the edits:
   - a minor release declares its line, `v<x.y>`, first in `lines`, with `ref`
     the train branch and `sha` the merge commit;
   - a patch release moves its minor's existing line to the train branch, and
     declares no line.

   The pin lands on the commit the packages publish from, with the API summary
   the release PR regenerated, and a release PR that is never merged opens no
   pin PR. If the workflow did not run, dispatch it with the train branch.
   Report the PR's URL. The workflow builds the site
   with the new pins before it opens the PR, tags each pinned commit so it
   outlives the train branch, and opens the PR as the docs pin GitHub App, so
   the PR starts its own checks; merge it once approved. Without the App
   configured it opens the PR with `GITHUB_TOKEN`, which starts no checks:
   close and reopen the PR to start them, then merge it once approved.

   No documentation folder is copied, moved, or renamed: the site reads each
   line's pages from its pinned commit at build, and the package's
   documentation folder on `main` stays the next version's, where the coming
   sprint's feature PRs write. The documentation engineer reviews and approves
   the PR; that review is how the documentation side of the release is
   verified, so do not approve or merge it yourself. It lands on `main`; the
   train branch is the release's target, never documentation's. Nothing in
   steps 7 and 8 waits on it, and it touches no package. A documentation fix
   merged into the train branch later moves the pin the same way.

   Skipping this step is the one option that is not available: the version
   would ship with the previous version's documentation. If the documentation
   engineer is unavailable to review, the PR waits — it blocks no other step.
7. Wait for the release PR's `Release Train (nx)` run, the dry run described
   under [Checks](#checks), then merge the release PR. `release-train.yml`
   then:
   1. checks the branch and lists the packages whose version moved
   2. builds and packs the train, and runs the train's checks
   3. publishes the train to npm after the `npm` approval, as `latest`
   4. waits until npm serves it, and runs each package's checks again against
      npm
   5. with the `sdk-python` check, publishes `tetherto-qvac-sdk` after the
      `pypi` approval
   6. tags each package, then creates the `githubRelease` package's GitHub
      release on its tag and, with `sdk-python`, attaches the fat wheels and,
      with `sdk-kotlin`, the Kotlin SDK's Maven zips (`publish-kotlin.yml`)
      and, with `sdk-swift`, the Swift worker profiles and the attested Swift
      package (`publish-swift.yml`), with the client generated from this
      commit's SDK and a `Package.swift` that lists the profiles. The Swift
      package reaches users only through `tetherto/qvac-sdk-swift`, whose
      `release.yml` runs twice from `main`. Once the package is attached, run
      `gh workflow run release.yml --repo tetherto/qvac-sdk-swift --ref main -f version=<version>`.
      The first approved run verifies the package and opens a release PR.
      After the release team merges it, repeat the same dispatch to prepare
      a draft on the merged commit. The release team verifies the commit and
      publishes the draft to create the plain `<version>` tag.
8. Merge the backmerge PR once the push run has published to npm. Before that,
   `main` would name versions that the checks of later PRs cannot install. If
   the run fails before publishing, fix it with a PR into the train branch
   (see [Recovery](#recovery)) and carry the same commit to the backmerge.
9. Promote the documentation to production, once the versions are on npm.
   Verify that tree on staging, then run `promote-docs-production.yml` on the
   merge commit of step 6's PR, reading the content diff its preflight prints.
   Name that commit, never `main`'s tip: promoting before npm would publish
   documentation for a version nobody can install, and promoting a later commit
   would publish whatever else merged into `main` meanwhile — including a change
   that breaks the build or the pages without touching a line at all. The
   procedure is in
   [`docs/website/docs-workflow.md`](../website/docs-workflow.md),
   "Production (manual promotion)".

## Checks

On the release PR (`sdk-checks.yml`'s release-guard job and `release-train.yml`)
and on every push (`release-train.yml`):

- every train package moves, and each anchor package is at the branch version
- every range between train packages accepts the new version of its target
- each moved package has notes under `## [<version>]` in its `CHANGELOG.md`
- no `.nx/version-plans/` file is committed
- every workspace package the train depends on outside itself is left out of
  `pnpm-workspace.yaml`
- on the PR: npm does not have any moved version yet
- on push: a version npm already has was published from this commit (its
  `gitHead`); otherwise the branch has released and the run stops

Before npm publish:

- **`package-checks`**: `sdk-checks.yml` with the train, running each package's
  `build`, `lint`, `typecheck`, `test:unit`, `verify:generated` and
  `verify:deps` targets (format, unit, Bare and e2e tests, and the SDK's
  consumer installs), with every train package installed from a tarball of
  this commit and everything else from npm. The backmerge PR, from
  `backmerge/release-train-<train>-<x.y.z>` into `main`, runs the same checks
  in `sdk-checks.yml` after npm publish: on the commit npm records as the
  anchor package's `gitHead`, with every package from npm. `main` keeps the
  packages outside the train in the workspace, and its copies may hold changes
  npm does not have yet.
- **`shared-runtime-libs`**: `check-shared-runtime-libs.mjs` for inference and
  sdk, as their `verify:deps` targets run it.
- **`sdk-python`**: the Python client generated from this commit's SDK, the
  wheel and source package built at the SDK's version, and `twine check`.
- **`sdk-kotlin`**: `sdk-checks.yml`'s sdk-kotlin checks against the workspace
  `@qvac/sdk` and `@qvac/inference`: version lockstep, the generated client
  compiled for the JVM, and the generator, wire-vocabulary and JVM unit tests.
  `publish-kotlin.yml` builds every runtime profile's Maven zip and attaches
  them to the `@qvac/sdk` GitHub release, with no tests of its own.
- **`sdk-swift`**: `sdk-checks.yml`'s sdk-swift checks on macOS against the
  workspace `@qvac/sdk` and `@qvac/inference`: the generated client built, the
  iOS example built for the simulator, and the client's unit tests.
  `publish-swift.yml` builds the worker profiles from locked dependencies and
  links a local iOS and macOS consumer before the approved publisher attaches
  the verified archives and Swift package to the `@qvac/sdk` GitHub release.
- **`pear-e2e`**: `test-inference-pear-e2e.yml` on the train's
  `@qvac/inference` tarball, as `publish-npm.yml` runs it for an inference release. Pin upstream
  with the `PEAR_E2E_*_VERSION` repository variables.
- after the install, no package outside the train is linked from the
  workspace.

After npm publish, `package-checks` runs again with every package installed
from npm. Tags, the GitHub release, PyPI, the wheels, the Maven zips and the
Swift package wait for it.

On the release PR, outside `release-train.yml`: when the PR touches the SDK or a
client, `sdk-e2e.yml` runs the full e2e suite in every language on Linux, Mac,
Windows, Android and iOS. Python installs the wheel PyPI gets and Kotlin on
Android builds against its Maven package, both built from the PR's commit;
Kotlin on desktop builds its experimental JVM worker host from the checkout,
as users get it. The release is
tested by hand before it ships, so publishing does not wait for this run.

### Dry run

Every PR into a train branch runs `release-train.yml` as a dry run: the checks
above, the build, and `pnpm publish --dry-run`, which also stops on a version
below npm's `latest`. The run measures the train from the merge base with
`main`, so a fix PR after the release PR checks the whole train again. A
`workflow_dispatch` with `dry_run: true` on the train branch does the
same. A dry run publishes, tags and releases nothing, and needs no approval:
`pnpm publish --dry-run` runs in its own job, with no environment and no
`id-token`. Publishing runs only on a push or a dispatch without `dry_run`, in
the job that holds the `npm` environment. Both jobs wait for `checks-passed`
(`Train checks passed`). It fails when the train does not resolve or the run
is not authorized (a draft PR is not), and otherwise requires the build and
every check the train lists. It never ends as skipped, because a required
check that is skipped counts as passed.

## Publishing

- Every version is published as `latest`. A version below npm's `latest` stops
  the run; an older line is released through `publish-npm.yml` from its own
  `release-<slug>-<x.y.z>` branch.
- `gitHead` in each published manifest is the commit it was built from. Each
  tag goes on that commit, the GitHub release's tag included.
- npm's sha of each tarball the run published must match the tarball the build
  job packed, compared once npm serves the version. A version an earlier run
  published is not compared again: a rebuild can pack different bytes.
- A version npm already has from this commit (its `gitHead`) is skipped; one
  from another commit, or with no recorded commit, stops the run.

## Recovery

- **Nothing published yet** (a check failed, or the approval was rejected): fix
  it with a PR into the same branch.
- **Partly published, or a job after publishing failed, transient error**:
  re-run the failed jobs on the same commit, not all jobs: re-running all jobs
  rebuilds the train and no longer compares npm's sha with what was published.
  Versions on npm from that commit are skipped, and every job after publishing
  runs again: it skips tags already at npm's `gitHead` and files PyPI already
  has, updates the notes of an existing GitHub release, and replaces the Maven
  zips on it.
- **Partly published, fix needs a new commit**: the branch can no longer
  publish. Cut a new train with new versions for the packages npm already has;
  the others can keep theirs.
- `workflow_dispatch` with `publish_pypi_only: true` publishes PyPI alone. It
  fails on a file PyPI already has.

## Per-package releases

`publish-npm.yml` and `publish-pypi.yml` ignore `release-train-*` branches.
`publish-npm.yml` checks the branch (`release-check-branch`) and runs the
release merge guard on push, so a release branch publishes only its own
package at its own version.

## Before a train's first release

npm trusted publishing names a workflow file. Add `release-train.yml` as a
trusted publisher for every package in the train on npm, with environment
`npm`, and, for a train with the `sdk-python` check, for `tetherto-qvac-sdk` on
PyPI, with environment `pypi`. A release
PR runs its own copy of `release-train.yml`; binding the publisher to the
environment means only a job that passed that environment's approval gets a
token npm or PyPI accepts. Keep the per-package publishers registered too
(`publish-npm.yml`, `publish-gpr.yml`, and `publish-pypi.yml` for
`tetherto-qvac-sdk`): npm allows up to 10 trusted publishers per package, and a
hotfix still publishes through them.

The `release` ruleset matches `release-train-*` but requires only `Check
Approvals`. A ruleset on `refs/heads/release-train-*` that requires `Train
checks passed` keeps a release PR with a failed dry run from merging. It
cannot go into the `release` ruleset: per-package release PRs never report
that check.
