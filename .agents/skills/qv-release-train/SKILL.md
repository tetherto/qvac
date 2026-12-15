---
name: qv-release-train
description: Release the packages of a release train (.github/release-trains.json) together from one branch and one publish run. Use when releasing a set of packages that ship as a train, writing a version plan, or invoking /qv-release-train.
---

# Release train

Follow `docs/ci/RELEASE-TRAIN.md`. It holds the procedure, the configuration
and the checks CI runs. `.github/release-trains.json` lists the trains. This
skill adds what an agent does differently.

## When to use

- The user asks to release a train, or invokes `/qv-release-train`.

A hotfix of one train package, and any package outside every train, stays on
the per-package flow in `docs/gitflow.md`.

## Agent rules

- Pick the smallest train that holds every package needing a release, and show
  the user why. For agent-stack packages, run `/qv-agent-stack-sync --plan`
  and show its table; its `Train` column names the train. Every train package
  moves; ask the user for the bump of each when the plan and the work do not
  make it clear.
- Before the version pass, set every range between train packages to the
  current workspace version, then run `pnpm install --lockfile-only`.
- Generate the NOTICE files (the NOTICE step of `qv-sdk-changelog`) before
  the version pass; "Making a release" in `docs/ci/RELEASE-TRAIN.md` says why.
- Show the user the `nx release version --dry-run` output before applying it.
- When the train moves `@qvac/sdk`, skip "Point the SDK at that version" in
  `/qv-sdk-inference-version`: the version pass writes the `@qvac/inference`
  range. Its `sdk-python` and `sdk-kotlin` syncs still apply.
- For a train with `sdk-swift`, after finalizing the SDK and inference manifests,
  run `npm exec --yes --ignore-scripts --logs-dir=/dev/null --package=npm@11.20.0 -- node packages/sdk-swift/ci/release-dependencies.mjs refresh`
  from the repository root. Review both generated files under
  `packages/sdk-swift/ci/release-dependencies/` and include them in the release
  PR and backmerge. Verify the commit with
  `node packages/sdk-swift/ci/release-dependencies.mjs check`.
- Make the workspace exclusion of the packages outside the train its own
  commit in the release PR ("Making a release" in `docs/ci/RELEASE-TRAIN.md`),
  and leave it out of the backmerge.
- When the train moves `@qvac/sdk` to a new minor, regenerate its API summary
  into the release PR and the backmerge (step 5 of `docs/ci/RELEASE-TRAIN.md`),
  and confirm the page body changed, not only its title.
- Open both PRs with `qv-sdk-pr-create`: one release PR, one backmerge, for the
  whole train.
- Do not open the documentation pin PR yourself. Merging the release PR
  (step 7) starts `docs-pin-update.yml`, which opens it into `main` for each
  package the train moves that has a versions file under
  `docs/website/versions/`. Report its URL. If it did not open, report the
  workflow run, and dispatch it with the train branch. Nothing in steps 7 and
  8 waits on it.
- Do not approve or merge the documentation PR. The documentation engineer
  reviews, approves, and merges it — that review is the only gate on the
  documentation side of the release.
- Tell the user, at step 9, that the merged documentation commit is what goes
  to `promote-docs-production.yml`, and only once the versions are on npm.
  Promoting earlier publishes documentation for packages nobody can install.
- Never approve the `npm` or `pypi` deployment; tell the user when each waits.
- When the train has the `sdk-swift` check, tell the user once the run's
  "Attach the Swift package" job has finished. Offer the first `release.yml`
  dispatch from `main` in `tetherto/qvac-sdk-swift` to open a PR. After the
  release team merges it, offer the second dispatch for the same version to
  draft the release on the merged commit. Follow step 7 of
  `docs/ci/RELEASE-TRAIN.md`. Never approve either deployment, merge the PR,
  publish the draft or create the tag yourself.
- On a failed run, report it. Do not publish a package by hand and do not move
  or delete a tag.
