# Package CI contract

Packages on the contract carry one group tag in their `project.json`: `ci:addons` for the addons, or `ci:sdk` for the SDK pod. The packages of a group share one set of workflows, the groups. A group never knows a package by name: it asks Nx which packages changed, reads their targets and configurations, and runs `nx run-many` on each configuration's runner. How a package builds, tests and publishes lives in that package's `project.json`, its `ci/` directory and its model manifest.

List the packages on the contract:

```bash
pnpm exec nx show projects --projects tag:ci:addons,tag:ci:sdk
```

A package without the tag runs the workflows it names itself, such as the registry server's `publish-registry-server.yml`. Change CI on the side the package is on.

## Groups

| Group | Runs on | Targets it runs |
|---|---|---|
| `pr-checks.yml` | every pull request; no secrets. A label event runs no jobs: it only starts the two workflows below | `lint`, `typecheck`, `test:unit`, `verify:generated`, `verify:deps`, and the range and dependency checks below |
| `pr-build-test.yml` | `workflow_run` when `pr-checks.yml` starts on a pull request, after fork approval and trust; dispatch | `build`, `cpp:lint`, `cpp:build`, `cpp:tests`, `test:integration`, `test:backend` |
| `mobile-tests.yml` | dispatch | `test:mobile` |
| `benchmarks.yml` | dispatch; weekly for the perf report | `build`, `benchmark`, `test:mobile` |
| `cache-warm.yml` | push to `main` on cache inputs, schedule, dispatch | `cache:models`, `build`, `cpp:tests` |
| `publish-npm.yml` | push to `release-<slug>-<x.y.z>`, dispatch (`dry_run`) | `build`, `verify:generated`, `verify:deps`, `publish:pre`, `publish`, `publish:post` |
| `addon-auto-release.yml` | push to `main` that changes a `ci:addons` version; hourly; dispatch (`sha`, `dry_run`) | cuts `release-<slug>-<x.y.z>` and dispatches `publish-npm.yml` there, starting a waiting release once its `@qvac/*` dependency is on npm |
| `publish-gpr.yml` | dispatch | `build`, `verify:generated`, `verify:deps`, `publish:pre`, `publish` |

Each group names the tags it serves in `_select-projects.yml`'s `tags`. `pr-checks.yml`, `pr-build-test.yml` and `mobile-tests.yml` serve `ci:addons`; the publish groups also serve `ci:libs`, the JavaScript libraries that run no other group; the SDK pod's two workflows serve `ci:sdk`: `sdk-checks.yml` runs their check targets in each package's own install, with the pod's release guard and PR rules, and `release-train.yml` calls it for a train; `sdk-e2e.yml` routes each run through its `plan` job (`packages/sdk/ci/e2e-report.mjs`): their labelled `test:integration` configurations through `_desktop.yml`, each language's Device Farm app on the same labels or by dispatch, then a `report` job that comments every language's results on the PR. The publish, benchmark and cache groups serve both tags.

Three registries have one workflow each outside the groups: `publish-pypi.yml` releases `tetherto-qvac-sdk` from `release-sdk-<x.y.z>` once npm serves `@qvac/sdk` at that version, then attaches the fat wheels to the `sdk-v<version>` release; `publish-kotlin.yml` publishes the Kotlin SDK's Maven artifacts from an `sdk-kotlin-v<version>` tag; `publish-swift.yml`, which `publish-npm.yml` and `release-train.yml` call once the `sdk-v<version>` release exists, attaches the Swift SDK's worker profile zips and its attested package to that release, which `tetherto/qvac-sdk-swift`'s release workflow verifies and publishes under the plain `<version>` tag. `sdk-scheduled-checks.yml` holds the scheduled checks of what users install from npm: daily install and agent smokes, and a weekly comparison of the models.dev QVAC model list with `@qvac/ai-sdk-provider`. `sdk-perf.yml` holds the nightly performance check of the SDK against its latest release, which `sdk-e2e.yml` also dispatches for an SDK release PR once its desktop e2e has finished (`packages/sdk-e2e/perf/README.md`).

Each group calls `_select-projects.yml` for its rows, then the templates `_build.yml`, `_cpp-lint.yml`, `_cpp-tests.yml`, `_desktop.yml` and `_mobile.yml` run them. `.github/scripts/select-projects.mjs` is the only code that reads a package's CI settings. A group that builds calls `_build.yml` twice: first for its providers' rows (see [Native dependencies](#native-dependencies)), then for the packages' own.

In `pr-build-test.yml`, stages beyond `cpp:lint` run on labels: `prebuilds` builds, `run-cpp-addon-tests` adds C++ tests, and `run-desktop-addon-tests` adds desktop tests. Both test labels build too. Mobile runs only by dispatch (`docs/ci/MOBILE-ON-DEMAND.md`).

## project.json

### Targets

A package on the contract declares only these targets:

| Target | What it does | Configurations |
|---|---|---|
| `lint`, `typecheck`, `test:unit`, `verify:generated` | JavaScript checks, one job per package; `verify:generated` checks generated files are up to date | no |
| `verify:deps` | Checks that the package's dependencies resolve as one version where they must, such as the shared runtime libraries or the speech addons' ggml build | no |
| `ci:setup` | Prepares the checkout, for example registry configuration | no |
| `ci:system` | Installs the system packages a configuration needs; idempotent | named like the build's, `commands` only |
| `build` | Builds the native prebuilds; with no configurations, it is a JavaScript build: no build row and no prebuilds, and the publish groups run it before packing | yes, or none |
| `link:platform` | Links a native dependency's prebuilds into `node_modules` | no |
| `cpp:lint` | Lints the C++ the change touched; with `--generate "<command>"`, `cpp-lint-changed.mjs` generates and lints only when the change touched a C/C++ file in the package | yes |
| `cpp:build`, `cpp:tests` | Builds and runs the C++ test binary | yes |
| `test:integration`, `test:backend` | Desktop tests | yes |
| `test:mobile` | Prepares the Device Farm test package | yes |
| `cache:models` | Marks the package for model cache warming; `nx:noop`, or the command that fills its `modelCache` directory | no |
| `benchmark` | Runs the package's benchmarks; its `report` configuration then reads every configuration's results | yes, plus `report` |
| `publish:pre` | A check the release must pass before it publishes, which the publish groups run in their verify job, e.g. a library's own install and tests | no |
| `publish` | Marks the package as publishable: `nx:noop`, or a command `publish-gpr.yml` runs before packing a JavaScript build, with `PUBLISH_REGISTRY=gpr` and the run's `PUBLISH_PROJECTS` | no |
| `publish:post` | What runs once the release is published and tagged. Its own command runs in `publish-npm.yml`; each target in its `dependsOn` (`benchmark`, `test:integration`, `test:backend`, `test:mobile`) is dispatched to the workflow that owns it, at the release tag | names the platforms its dependencies run on; none means all |

Every package command is a target command. A group's step runs `nx run-many`, never `bare-make`, a `ci/` script or a package script directly. Tooling stays in the groups' steps: checkout, toolchain setup, artifacts, Device Farm, and packing and publishing to a registry. `ci:setup` and `ci:system` set `options.forwardAllArgs: false`, so an argument meant for a later target never reaches their commands.

### Configurations

Each platform a target runs on is an Nx configuration of that target, named `<platform>-<arch>[-<variant>]`: `linux-x64`, `linux-x64-gpu`, `ios-arm64-simulator`. A configuration holds only:

- `args`: appended to the target's commands that set `forwardAllArgs: true`. Put the platform flags here, so the commands stay written once.
- `commands`: replaces the target's commands on this platform, when the step itself differs.
- `ci.runner`: the runner key from `reusable-runner-names.yml`.
- `ci.setup`: extra host toolkits: `cuda` or `rocm`; `cuda-jetson`, the CUDA 12 toolkit for Jetson beside the host's CUDA 13, exported only as `QVAC_CUDA_JETSON_PATH` for the commands that read it; `python` for Python 3.10, `java` for JDK 17, `android` for the Android SDK on a desktop leg, or `node22` for Node 22 in place of the LTS.
- `ci.labels` (`test:integration` only): the PR labels that run this configuration, each mapped to the suite its command reads as `CI_SUITE` (`""` for the full suite); a key `base:<branch>`, with an optional trailing `*`, runs it on a PR into that branch. A label runs it only on the event that applied it, and a base key on a PR's opening and pushes. `sdk-e2e.yml` runs these configurations, never `pr-build-test.yml`. A key `dispatch:<name>` runs the configuration only on a dispatch that names `<name>`, never on a PR, as the sdk's Electron and Snap legs do. A dispatch of `sdk-e2e.yml` selects every configuration and keeps the languages and platforms its `languages` and `platforms` name.

`benchmark` may also define `report`, the one configuration not named for a platform. `benchmarks.yml` runs it once on Linux after every other configuration and the mobile runs finish, with their results downloaded under `<dir>/benchmarks/results/`. `report` also gets `BENCHMARK_ROWS`, the desktop rows the run benchmarked. A benchmark command writes its own results there, and reads `BENCHMARK_ARGS`, `QVAC_PERF_RUNS` and `QVAC_PERF_WARMUP_RUNS` when the dispatch sets them. A desktop or producer run uploads what its command leaves in `<package>/test/results/e2e` as `<slug>-results-<configuration>`, kept 90 days on `main` and 30 elsewhere. Every desktop command also gets `CI_RUNNER_LABEL`, the runner label its configuration resolves to, so results can name their host without repeating it in `args`. Whatever markdown `report` writes to `<dir>/benchmarks/report/` is also posted on the dispatched branch's open PR, one comment per package.

`benchmarks.yml`'s `perf-report` job measures nothing itself: every Monday, or on a dispatch with `perf_report`, `scripts/perf-report/run-reports.js` aggregates the `<slug>-perf-*` artifacts of the latest `PR build and test`, `Mobile tests` and `Benchmarks` runs into one report per addon, scores nmtcpp's translations with COMET, and uploads `performance-reports-<run number>`. A dispatch with an empty `packages` runs only this job.

`nx run-many -c <configuration>` passes the configuration to the target's dependencies that define it, so `ci:system` and the build of a native dependency run with the same configuration.

### Metadata

| Key | Target | Meaning |
|---|---|---|
| `timeoutMinutes` | any | the job's timeout |
| `toolchain` | `build` | toolchain pins; set once in `nx.json`'s build `targetDefaults` |
| `workspaceInstall` | `build` | Extra workspace package names by platform. Build and desktop jobs install these packages and their workspace dependencies. Standalone release installs use the package manifest. |
| `mobile` | `test:mobile` | `devicefarmProject`, `enablesPerf`, `mochaTimeoutMs`, `waitforTimeoutMs`, `perTestTimeoutMinutes`, `jobTimeoutMinutes` (the Device Farm job timeout, 120 by default), `perfReport`; for a producer, `mode: producer`, `projectArnVar` (the repository variable holding its Device Farm project ARN) and `devicePoolsVar` (`{Android, iOS}`, the variables holding its pool lists) in place of `devicefarmProject` |
| `publish` | `publish` | `tagPrefix` for the release tag; `platformPackages: true` publishes one npm package per platform before the meta; `nameTransform: rename-prefix` renames the `qvac_` prebuild files and `binding.js` references to `tetherto_` in the GitHub Packages build; `githubRelease` names the GitHub release created after the npm publish; `releaseGuard: true` runs the release merge guard and the CHANGELOG section check on the package's release PR; `releaseNotes: true` needs the version's CHANGELOG section before the npm publish; `maxTarballBytes` (with `platformPackages`) warns, before the `npm` approval and again at publish, on a platform package whose packed tarball is over that many bytes, and publishes those first, largest first |
| `prebuildExtraDirs` | `publish` | prebuild directories besides the platform ones that the meta package ships, such as fabric's `include` and `share` |
| `secrets` | `test:integration`, `test:backend`, `benchmark`, `test:mobile`, `cpp:tests`, `cache:models` | secrets the command reads from its environment, from `SECRETS` in `select-projects.mjs` (`QASE_API_TOKEN`, `HF_TOKEN`, `MODEL_S3_BUCKET`, `GITHUB_TOKEN` (the job's token), and the six `MQTT_*` broker secrets, which also bring the `MQTT_PROTOCOL` and `MQTT_PORT` variables) |
| `modelCache` | `test:integration` | models no manifest lists: `path`, the one directory they land in, relative to the package, and either `keyFiles` or `plan: true`. With `keyFiles`, whose contents key the cache, the desktop job restores the directory and sets `MODELS_CACHE_HIT` to `true` on an exact hit; on a miss, `cache-warm.yml` runs the package's `cache:models` to fill it, then saves it. With `plan: true`, the target restores only what it runs: the desktop job runs it first with `CI_MODELS_PHASE=plan`, which writes a per-model plan's path to the step output `plan`, restores the plan's entries with `.github/actions/sdk-e2e-model-cache`, then runs it with `MODELS_PLAN`, `MODELS_COMPLETE` and `MODELS_MISSING`; `cache-warm.yml` skips the target, and `on-merge-sdk-e2e-model-cache.yml` seeds the entries on `main` |
| `setup` | `lint`, `typecheck`, `test:unit`, `verify:generated`, `verify:deps` | toolkits the package's checks job installs: `python`, `java`, `android-ndk` (`nx.json`'s NDK), `bare` (the Bare runtime on PATH) |
| `runner` | `lint`, `typecheck`, `test:unit`, `verify:generated`, `verify:deps` | the runner key (`reusable-runner-names.yml`) the package's checks job runs on instead of `ubuntu-latest`, such as `macos_26` for sdk-swift, which only Apple's toolchain builds; every check target that names one names the same |
| `sources` | `test:unit` | how the checks install the package instead of the pnpm workspace: `npm` (alone, as a consumer would), `workspace` (its `sdk-source:workspace` script) or `self` (nothing; its targets install what they need, as sdk-kotlin's checks build and install this commit's SDK); `published` also checks it against npm's ranges on its own `release-<slug>-*` PRs and on a dispatch. The publish groups use the same install |

`test:mobile` may set step outputs for its run: `test-groups`, `device-env`, `mocha-timeout-ms`, `per-test-timeout-minutes`, `enables-perf` (`true` turns on the perf report for a run whose metadata leaves `enablesPerf` off), `after-hook-pulls` (a JSON list of `{device_path, artifact_name}` copied off the device into the run's logs), and `workdir` (the directory of the addon the test app bundles, when it is not the package's own).

`_mobile.yml` schedules one Device Farm run per test spec and device with `.github/scripts/devicefarm-schedule-unmetered.mjs`. Each run goes `UNMETERED` first, on the shared slots the account already pays for; a run that has not reached `PREPARING` or `RUNNING` within 3 minutes is stopped and scheduled again `METERED` on the same device. A caller's `billing_method: METERED` skips the slot check.

A producer row (`mobile.mode: producer`, the SDK's) brings its own app instead of `qvac-test-addon-mobile`'s, and runs in `sdk-e2e.yml`'s mobile job, not `_mobile.yml`, which runs its `test:mobile` twice. The first run builds the app and sets `app-path`, `app-type`, `app-name`, `test-package` (a stub the device runs) and `specs` (a JSON list of `{name, file}`); the group uploads them and schedules one run on a pool from the row's variable: the one the dispatch's `pool` names, else an available private pool, else a random public one. `.github/scripts/devicefarm-pool-run.mjs` then runs the package's `test:mobile` again with `MOBILE_PHASE=produce`, `RUN_ARNS` and the dispatch's `filter`, which waits for the device, drives the tests over MQTT and fails on a failed test; the group then stops the run, downloads its logs and uploads `<package>/test/results/e2e` as `<slug>-results-<configuration>`.

### Models

The jobs that run a target fetch its models first, from the package's one manifest, `test/integration/models.manifest.json`; a package without it has no models, unless its `test:integration` names a `modelCache` directory (see the metadata table). Package tools that read the same file skip the entries that are not theirs. Each entry names one source:

- `s3Path`: one object, into `dest`.
- `s3Prefix`: a directory, synced into `dest`, skipping the `exclude` globs.
- `urls`: pinned mirrors, into `dest`, by default `test/model/<name>`; `sha256` and `bytes` are checked when set.

`targets` lists the targets that need the entry, by default `test:integration` only; `skip` lists `<platform>-<arch>` hosts that never need it; `warm: false` leaves it to the tests.

`nx.json`'s build `toolchain` pins the toolkit versions (`cuda` 13.0.3 and `cudaJetson` 12.6.3 among them; `setup-cuda`'s default is the same CUDA 13 pin), and its `hostSetup` names the toolkits each host installs for build and C++ lint jobs, whose native dependencies' exported CMake configs may look for them.

Compilation jobs set `QVAC_SETUP_MSVC=true` on the locked Bare toolchain
installer to activate the Microsoft toolset and
Release CRT pinned in [windows.json](../../.github/bare-toolchain/windows.json)
on Windows, including consumers that do not compile CUDA. Desktop tests that
only load prebuilds use the packaged CRT and do not require those versions
installed; a desktop configuration requesting CUDA toolkit setup opts in to
the pinned host compiler too. Compilation and toolchain validation runners
must have those versions installed; selection never falls back to a
newer Visual Studio installation. The pin names the CRT's actual DLL file
version, which can differ from its installation directory name. CMake uses
`QVAC_MSVC_REDIST_DIR` for both packaging and consumer checks, and the vcpkg
fingerprint includes the selected compiler and CRT versions. Update the pins
together after provisioning the runners and validating CUDA compatibility;
servicing updates require rebuilding the runtime owner and its consumers.

### Native dependencies

A package that links another package's native build depends on that package's `link:platform` by name, not on `^build`:

```json
"dependsOn": [{ "projects": ["@qvac/fabric"], "target": "link:platform" }]
```

`link:platform` depends on the dependency's `build`; `^build` would also build every workspace package below it.

A dependency on the contract is a **provider**. Selection finds providers from these `dependsOn` entries, never by name, and returns them as their own build rows (`build:providers`), one per configuration that the selected `build` and `cpp:lint` rows use. A configuration the provider does not define fails selection, naming the provider, the package and the configuration. A selected provider's own build rows join its provider rows, so each configuration builds once per run.

The provider rows build first. A package's build and C++ lint jobs then restore `prebuild-<provider>-<configuration>`, run the provider's `link:platform`, and run their target with `--exclude-task-dependencies`, so they never compile the provider. When a provider leg fails, no package build leg runs in that run, and every selected package's `status <package>` job fails. A provider gets its own `status` job and `prebuilds-<slug>` bundle only from a run that selected it.

`publish-npm.yml` selects with `released-providers`, so a consumer's release builds against the provider release its users install: selection returns no provider rows for it, and its build job installs it alone from npm (`scripts/ci/checks-source.mjs install published`), and runs its `build` with `--exclude-task-dependencies`. The build job sets `pnpm_config_verify_deps_before_run=false` so subsequent pnpm commands preserve that npm installation instead of reinstalling workspace dependencies. Linux Fabric ABI checks resolve the provider platform from the installed Fabric package, falling back to the consumer's dependency tree, just as the CMake build does. A provider's own release builds its rows as above.

A dependency off the contract is built inside each job that needs it, through the target's own dependencies.

`pr-checks.yml` fails a pull request when a workspace package's range on a provider, or on one of the provider's `#host-addon` platform packages, excludes the provider's workspace version (`scripts/ci/check-workspace-ranges.mjs`): pnpm would install the old release from npm instead of linking the workspace provider. Bump a provider's dependents' ranges with it.

### Names and Merge Guard keys

A package's slug, in its release branches, tags and artifact names, is its directory under `packages/`, else its unscoped npm name: `plugins/opencode` releases from `release-opencode-plugin-<x.y.z>`.

## Prebuilds

- Each build job uploads `prebuild-<slug>-<configuration>`, holding `packages/<dir>/prebuilds` for every package it built or restored, providers included.
- A build leg is reused when its row, the package's and its providers' native files and the build inputs are unchanged. `.github/scripts/prebuild-reuse.mjs` keys the legs: native files include the linker maps, export lists and CMake config templates, and the `ci/build-*` and `ci/verify-*` scripts a build target runs; build inputs include every file of the shared CMake and vcpkg code, `pnpm-lock.yaml`, the Bare toolchain, `scripts/ci`, `.github/actions` and `_build.yml`. A branch's build counts only from a `push`, `schedule` or `workflow_dispatch` run on that branch or the default branch (where `cache-warm.yml` builds them). A pull request's legs are named `prebuild-cache-pr<number>-…`, so only that PR's later runs reuse them; it also reuses the default branch's. A fork PR builds every leg. The publish groups build without reuse.
- `pr-build-test.yml`'s merge job folds each package's own folder into `prebuilds-<slug>`, the bundle mobile tests install. The publish groups place only the package's own folder, so a dependency never ships inside it.
- C++ and desktop test jobs restore `prebuild-<slug>-<platform>-<arch>`, run `link:platform` on what they restored, and run their target with `--exclude-task-dependencies`. Every platform and architecture a test configuration uses needs a build configuration.
- A package without a `build` target restores no prebuilds: its C++, desktop and mobile rows run against the installed workspace and the package itself.
- A mobile run given a `prebuild_run_id` installs the provider's `prebuilds-<provider>` bundle from that run when the run has one; `dependency_prebuild_run_id` names another run to take it from. Otherwise the device uses the published provider runtime.

## Trust

`pr-build-test.yml` and `sdk-e2e.yml` run on `workflow_run` when `PR checks` is requested, so the default branch's copy of each builds every pull request, and a PR cannot change the workflow that builds it. A PR that changes them runs its own copy only through `workflow_dispatch` on its branch.

- **What they read from the trigger:** only `workflow_run.head_sha`, `head_repository`, `head_branch` and, through the API, the triggering run's name. Their `context` job (`.github/actions/workflow-run-pr`) finds the one open PR with that head through the API, and skips the run unless its head SHA still matches, its head repository matches and its base branch is one they build. The PR's number, base, labels, draft state and whether it is a fork all come from the API; `PR checks`' result, outputs and artifacts are never read. `GITHUB_SHA` and `GITHUB_REF` are the default branch's, so every PR checkout takes the `context` job's SHA and repository.
- **Fork PRs:** `fork-approval` waits on the `fork-ci` environment for a fork, as the API reports it. The run summary lists the PR's changed files before the approval. A fork PR that changes anything under `.github/` is refused, and its status says so, until someone with write access reviews it and comments `/merge-guard accept <sha>` with its full head SHA; see [`MERGE-GUARD.md`](MERGE-GUARD.md). PR-code checkouts of a fork set `allow-unsafe-pr-checkout`, pinned to the SHA, without persisted credentials.
- **Gating:** every job that holds secrets, OIDC or runs pull-request code needs `trust` and runs only when `needs.trust.outputs.allowed == 'true'`; `trust` needs `fork-approval`.
- **Permissions:** both workflows set `permissions: {}` and `cache-mode: read`. Jobs that run PR code get `contents: read`, plus `id-token: write` where they use AWS. Only jobs that run no PR code post statuses or start Merge Guard (`actions: write`).
- **Environments:** IAM tells the AWS roles apart only by the OIDC subject, `repo:tetherto/qvac:environment:<name>`, so the environment decides the role. Jobs that run PR or branch code use `ci-dev`: `_cpp-lint.yml`, `_desktop.yml`, `_mobile.yml`, the `mobile` job of `sdk-e2e.yml`, and every `_build.yml` or `_cpp-tests.yml` run that is not trusted. Those two use `release` only when their `env.TRUSTED` holds: the caller passes `trusted: true` (`cache-warm.yml`, `publish-npm.yml`, `publish-gpr.yml`), there is no caller `ref` or `repository`, the event is not a pull request or `workflow_run`, and the branch is the default branch, or a `release-*` branch for `_build.yml`. Only a trusted run writes the vcpkg cache and the Vulkan SDK archive in `MODEL_S3_BUCKET`, which release builds restore from; a `ci-dev` run reads them and writes its own to `CI_CACHE_S3_BUCKET`. `ci-dev` and its secrets are declared in `tetherto/github-ops`.
- **Results:** `qvac/pr-build-test` and `qvac/sdk-e2e` on the PR head link to the run, and the Merge Guard summary links each required job. The build jobs do not appear in the PR's Checks tab.
- **Labels:** applying a label starts `PR checks` again, which starts both. `PR checks` names each run `[<action>] <title>`, or `[labeled: <label>] <title>`, and the `context` job reads that name from the triggering run through the API. A label counts only while it is still on the PR, and a fork's run counts as a push unless it names such a label.
- **Re-runs:** re-running `PR checks` does not start them again; re-run the workflow itself.
- **Perf:** for an SDK release PR from this repository, once its desktop e2e has finished (passed or failed), `sdk-e2e.yml`'s `perf` job dispatches the default branch's `sdk-perf.yml` with the PR's head SHA, which that run checks out; `sdk-perf.yml` posts `qvac/sdk-perf`.

`pr-checks.yml` holds no secrets; its checks job reads `@tetherto` packages from GitHub Packages with the job token (`packages: read`). `pr-gate-merge.yml` runs the default branch's copy when `PR checks`, `SDK checks` or `Security baseline` completes and when `PR build and test` starts it, and posts the required `qvac-merge-guard / validate-pr` as a commit status from the job results `.github/merge-rules.yml` requires; see [`MERGE-GUARD.md`](MERGE-GUARD.md). `check-approvals.yml` runs the default branch's copy when `PR events` is requested (on main's events, a retarget's `edited` included), for fork PRs too, with the App key. It finds the PR through the API the same way, checks out nothing, and reports the required `Check Approvals` as a commit status on the PR head; a `review` comment on the PR runs it again.

## Shared CI changes

A pull request that changes only the groups, `select-projects.mjs` or an action they call selects no package. See `docs/ci/MERGE-GUARD.md` for what Merge Guard requires then, and how to run `pr-build-test.yml` for one package.

## Checks

- `.github/scripts/test/ci-contract-standard.test.mjs` checks every tagged package against this standard: target names, configurations, metadata, runner keys, `forwardAllArgs` on the host targets, and a build configuration for every configuration that restores one. It also checks that the groups request only standard targets.
- `select-projects.mjs` applies the same rules when it builds rows, and rejects a request for a target outside the standard.
- `ci-trust-policy.test.mjs` checks the trust gate in `pr-build-test.yml` and that every check in `.github/merge-rules.yml` names a job its producer defines and a producer Merge Guard listens to.
- `scripts/ci/check-workspace-ranges.mjs` runs in `pr-checks.yml` on every pull request, as does `scripts/ci/check-disallowed-deps.mjs`: no git URLs and no `-dev` or `-tmp` prerelease pins outside `@tetherto/*` in a contract package's dependencies. So does `verify-qvac-fabric-lockstep`: every `packages/*/vcpkg.json` that lists `qvac-fabric` pins the same `version>=`, and its `package.json` records it as `qvac["qvac-fabric"]`.
- On a PR into `release-*`, `sdk-checks.yml`'s release-guard job checks a release train's versions against npm, or a package's release branch, version bump and CHANGELOG section when its publish metadata sets `releaseGuard`.
- On a PR that changes a path `.github/teams/sdk.json` owns, `sdk-checks.yml`'s pod-rules job checks the title and description with `packages/sdk/ci/validator.cjs`, and reruns on edits.
- With a `train` input, `sdk-checks.yml` resolves the train (`scripts/ci/checks-source.mjs`), packs its packages once, and checks each against the train's tarballs, or against npm for `source: published`; a `backmerge/release-train-*` PR into the default branch does the same.
