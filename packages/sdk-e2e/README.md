# SDK Tests

SDK dogfooding tests built on [`@qvac/test-suite`](../test-suite), the test-orchestration framework
that lives in this monorepo at `packages/test-suite`.
A producer orchestrates a shared queue of tests over MQTT; a consumer runs them on desktop (Node), Electron
(packaged Electron main process), strict Snap, mobile (Bare + React Native), the Python client, the Kotlin
client on Android and on desktop, or the Swift client on macOS and iOS.

## Layout

The package keeps what every SDK client must do apart from how each client does it:

| Path                          | Holds                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [`catalog/`](./catalog)       | The client-neutral catalog: test definitions, platform skips, the resource table, platform policy                        |
| `catalog/resources/`          | The table and policy as JSON for clients that do not read TypeScript, and the recorded skip matrix                       |
| [`runners/js/`](./runners/js) | The JS client: desktop, Electron, Snap and mobile consumers, and their executors                                         |
| `runners/python/`             | The Python client: an interpreter for the declarative bodies, and hand-written bodies for the rest                       |
| `runners/kotlin/`             | The Kotlin client: an Android app and a desktop JVM program that interpret the declarative bodies through the Kotlin SDK |
| `runners/swift/`              | The Swift client: a macOS command and an iOS app that interpret the declarative bodies through the Swift SDK             |
| `assets/`, `fixtures/`        | Data the tests read                                                                                                      |
| `scripts/`                    | Build helpers and the catalog gates                                                                                      |

The catalog imports nothing from a runner or a client. `catalog/tsconfig.json` type-checks it on its own
as part of `npm run typecheck`: an import from `runners/` fails there, and so does one from `@qvac/sdk`,
which resolves to an empty module. The wire shapes the catalog needs — tool dialects, index storages,
decision requests and results — are declared in [`catalog/wire-types.ts`](./catalog/wire-types.ts).
The JS executors that hand them to the SDK are type-checked against its own types, and the tests
using them fail when a value no longer matches the SDK.

## Running locally

```bash
cd packages/sdk-e2e
npm run install:build                # installs deps + builds tests
cp .env.example .env                 # only needed if you want to point at a remote broker

npx qvac-test run:local:desktop
npx qvac-test run:local:electron --filter completion-
npx qvac-test run:local:snap --filter snap-
npx qvac-test run:local:android
npx qvac-test run:local:ios
npx qvac-test run:local:python
npx qvac-test run:local:kotlin-android
npx qvac-test run:local:kotlin-desktop
npx qvac-test run:local:swift-macos
npx qvac-test run:local:swift-ios
```

**MQTT broker.** `run:local:*` requires a broker serving WebSockets on port 8080 and MQTT/TCP on 1883.
If nothing is detected on localhost, the command prompts to install `aedes` + `websocket-stream` globally and
keeps an embedded broker alive while tests are running. Bring your own broker if you prefer — just expose
`ws://...:8080` and `mqtt://...:1883`.

**Muse Glimmer (local only).** The `glimmer-` tests exist only when `QVAC_E2E_GLIMMER_MODEL` names a GGUF, as
a URL or an absolute path, because the model is not in the catalog yet. Without it they are not in the test
list, so CI does not run them. They use about 16 GB of memory with this file:

```bash
QVAC_E2E_GLIMMER_MODEL=https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/main/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf \
  npx qvac-test run:local:desktop --filter glimmer-
```

**Common flags.** All `run:local:*` commands accept `--filter`, `--suite`, `--exclude-suite`,
`--include`, `--runId`. `--suite`, `--exclude-suite` and `--filter` narrow each other;
`--include` takes exact testIds and adds them on top, so it is how you run a suite plus a
specific test. An id it cannot find fails the run rather than being skipped. It needs
`@qvac/test-suite` 0.11.2 or newer.
`--include-file <path>` takes the same testIds from a file, one per line, for a list too long
for the command line.
Mobile and Electron add `--skip-build` (see below). Run `npx qvac-test run:local:<platform> --help` for the
full list.

**Platform prerequisites.**

- iOS: Xcode + connected device trusted in Xcode. Team ID auto-detected; override with `QVAC_IOS_TEAM_ID`.
- Android: `adb` + USB-debuggable device.
- Desktop: Node 22+.
- Python: Node 22+, plus a virtualenv the config expects at
  `packages/sdk-python/.venv` with the wheel installed, as CI builds it:

  ```bash
  python3 -m venv packages/sdk-python/.venv
  packages/sdk-python/.venv/bin/python -m pip install build -e "packages/sdk-python[gen]"
  packages/sdk-python/.venv/bin/python packages/sdk-python/scripts/generate.py
  rm -rf packages/sdk-python/dist
  packages/sdk-python/.venv/bin/python packages/sdk-python/scripts/build_wheel.py
  packages/sdk-python/.venv/bin/python -m pip install --force-reinstall --no-deps packages/sdk-python/dist/*.whl
  ```

  The leg runs the worker bundled in the installed wheel, as a `pip install` user does.
  `build_wheel.py` bundles the built `packages/sdk`, so rebuild the wheel after a change to the SDK or
  the client.

- Kotlin Android: `adb` + a USB-debuggable arm64 device, JDK 17, Python 3, and an Android SDK with NDK
  `29.0.14206865`. The `prepare` step builds the app from this checkout and installs it; `--skip-build`
  reuses the installed one. See [`runners/kotlin/`](./runners/kotlin/README.md).
- Kotlin desktop: JDK 17, Python 3, and an Android SDK (the Gradle build configures the Android modules
  beside the desktop program). The `prepare` step builds the program from this checkout; `--skip-build`
  reuses the last build. See [`runners/kotlin/`](./runners/kotlin/README.md).
- Electron: Node 22+, Electron Forge dependencies, and a desktop runner capable of launching packaged Electron
  apps. The config declares `macos`, `windows`, and `linux`; local runs package the current host target unless
  `--platform` / `--arch` are supplied.
- Snap: Linux with Snapcraft, snapd, a working LXD setup, Xvfb or a graphical session, and permission to
  install local snaps with `sudo snap install --dangerous`.

### Rebuilding after changes

Which rebuild command you run depends on what changed.

| You changed                               | Command                                 | Rebuild packaged apps?                           |
| ----------------------------------------- | --------------------------------------- | ------------------------------------------------ |
| Inference source (`packages/inference/`)  | `npm run install:build:full`            | Yes — `--skip-build` will miss the change        |
| SDK source (`packages/sdk/`)              | `npm run install:build:full`            | Yes — `--skip-build` will miss the change        |
| Test code or assets here                  | `npm run install:build`                 | Yes for mobile and Electron                      |
| Framework source (`packages/test-suite/`) | `npm run sync:test-suite`, then rebuild | Yes — the app copies the framework at build time |
| Only the producer side (filter, suite)    | none                                    | No — use `--skip-build`                          |

- `install:build` = `npm install --install-links && npm run build`. Picks up changes in this package.
- `install:build:sdk` is a faster opt-in shortcut: it builds `packages/sdk/` (`prepare:sdk`, through the
  SDK's workspace link to `packages/inference`), clears the SDK snapshot, reconciles `@qvac/inference` if it
  was previously pinned (see below), then reinstalls and bundles — skipping the inference pack and leaving
  the e2e tree's `@qvac/inference` on its published range. Only reach for it when you know your local
  `packages/inference` matches what's published; when the SDK is ahead of that release, the e2e install
  fails with `ERESOLVE` and `install:build:full` is the way through. CI always builds inference from the
  branch, so anything else can pass here and still fail there.
- `install:build:full` builds the whole local chain — `packages/inference` → `packages/sdk` → this package — and is
  the one to run when in doubt. `packages/sdk` pins `@qvac/inference` to a published range, so the script
  packs the local inference to a tarball, swaps the spec in for the install, and restores the manifest
  afterwards (the working tree stays clean even on failure or Ctrl-C).
- **Mobile needs the same inference pinned separately.** It installs its own npm tree later, after
  `install:build:full` has already restored `packages/sdk/package.json` — so it also writes an
  `@qvac/inference` npm `override` into `@qvac/test-suite`'s consumer template
  (`scripts/pin-consumer-inference.mjs`). Without it, mobile silently gets the published inference and
  crashes at bootstrap (`SyntaxError: ... does not provide an export named ...`) while desktop passes.
  Re-apply or drop with `npm run pin:consumer-inference` / `unpin:consumer-inference`.
- **A second `install:build:full`/`install:build:sdk` run can serve stale inference.** npm doesn't
  re-resolve a cached `file:` dependency just because its spec or tarball content changed.
  `scripts/reconcile-e2e-inference.mjs` forces a fresh resolve before each install — unconditionally in
  `install:build:full`, only when needed in `install:build:sdk`.
- **Mobile requires a fresh APK/IPA** to pick up either SDK or test-code changes — the baked app bundle
  contains the compiled test executors and the SDK. Omit `--skip-build` to rebuild.
- **Electron requires a fresh Forge package** to pick up SDK, test-code, or `fixtures/qvac.config.electron.json`
  changes. Omit `--skip-build` to rebuild.
- **Snap requires a fresh strict Snap** after SDK, test, Electron package, or `snap/snapcraft.yaml` changes.
- **`--skip-build` is for fast iteration that doesn't touch compiled code**: re-running the same build with
  a different `--filter` or `--suite`, or just re-running to debug flakiness. The producer reads
  definitions fresh each run, so filter / suite changes are picked up without rebuilding.

### Resetting the local tree

`clean:*` scripts are split by what they throw away, so a routine reset doesn't cost you more than it needs
to:

| Script               | Removes                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `clean:build`        | `dist`, `build`, `out`, `qvac`, `.sdk-e2e`, the generated `snap/*` build dirs, and the mobile consumer pin (it names a tarball in `.sdk-e2e`) |
| `clean:config`       | Generated `qvac.config*.json`                                                                                                                 |
| `clean:cache`        | `.qvac-cache` (downloaded models), `.qvac-worker-backup`                                                                                      |
| `clean:dependencies` | `node_modules` / lockfiles here, in `packages/sdk`, and in `packages/inference`                                                               |
| `clean:all`          | All of the above                                                                                                                              |

**`clean:cache` and `clean:all` discard downloaded models.** If `cacheDirectory` is configured to a local
path (CI always does this; see `packages/sdk/ci/e2e.mjs`), that's where `run:bootstrap:*`
pre-downloads them — running a bootstrap step and then `clean:cache`/`clean:all`, or the reverse, throws
that work away. Reach for `clean:build` alone for a routine "rebuild my scripts" reset.

### Electron local smoke

Electron e2e packages this directory as an Electron Forge app (`forge.config.cjs`), starts the configured
consumer entry from the Electron main process, and uses `@qvac/sdk/electron-forge` to bundle the SDK plugins
declared in `fixtures/qvac.config.electron.json`.

```bash
npm run install:build:full
npx qvac-test run:local:electron --filter completion-
```

The Electron consumer registers the desktop/shared executor set, so standard filters such as `completion-`,
`embedding-`, `translation-`, or `model-` route through the same test definitions used by desktop.

The full Electron pass intentionally skips `diffusion-`, `finetune-`, `no-lingering-bare-`, and
`vla-` tests. These suites are resource-heavy or depend on process/lifecycle behavior that is not stable inside
the packaged Electron worker model: diffusion and VLA require heavyweight model execution, finetune can monopolize
the worker during long-running operations, and
no-lingering Bare tests intentionally spawn and terminate standalone Bare workers that conflict with the packaged
Electron worker's cache lock.

`classification-` runs in Electron through the shared Node executor with the `MOBILENETV3_3CLASS_V3_FP16`
registry model, pre-downloaded like the other models.

### Strict Snap e2e

The Snap target wraps the Linux Electron package in `snap/snapcraft.yaml` with strict confinement. Test code,
the SDK worker, addons, fixtures, and assets are included under the read-only `$SNAP` mount. Generated config,
models, Corestore state, and the cache lock use writable `$SNAP_USER_COMMON`.

Electron is deliberately used as the packaging vehicle because the affected Workbench runtime is Electron and
Electron Forge produces a self-contained application containing the SDK worker and native addons. The desktop
Node consumer runs from the host checkout and depends on the host Node.js installation, so wrapping it would
create an artificial package that does not exercise the production addon-packaging boundary. Snap remains a
separate test-framework consumer for installation, confinement, environment, and refresh behavior, while reusing
the same model/addon test surface and skip policy as the regular Electron consumer.

```bash
npm run install:build:full
npx qvac-test run:local:snap --filter snap-
```

`snap-storage-common-root` verifies that strict Snap rewrites `HOME` to revision-specific
`SNAP_USER_DATA` while the SDK worker creates `.qvac/.cache.lock` under `SNAP_USER_COMMON`. Desktop,
mobile, and non-Snap Electron consumers skip this platform-only test.

CI additionally builds two distinct local Snap artifacts and runs `scripts/run-snap-refresh-test.mjs`.
The first revision records its home/common paths and creates SDK registry Corestore data; the second revision
must have a different revision home while preserving and reopening those SDK-owned files from common storage.
After that preflight, the normal MQTT consumer runs the Electron-supported SDK model and addon tests inside the
installed Snap.

GPU inference uses Canonical's `graphics-core22` content interface and wrapper, with `mesa-core22` as the default
userspace driver provider. The refresh harness and CI explicitly connect this provider for locally built,
unsigned Snaps before launching them; the `opengl` plug alone exposes device access but does not supply the
matching Vulkan userspace drivers required by the native inference backends.

Use `QVAC_TEST_SNAP_SUDO=0` when snap administration does not require `sudo`. Set
`QVAC_TEST_SNAP_KEEP_INSTALLED=1` to preserve the package and common data after refresh diagnostics.

### Custom plugin bundling

[`fixtures/echo-plugin/`](./fixtures/echo-plugin) is a pure-JS custom plugin (no native addon) used to exercise
the SDK plugin system end-to-end: `qvac.config.*` → `bundleSdk` → worker registration → `invokePlugin` /
`invokePluginStream`. It's declared as a `custom-echo-plugin` dependency (`file:./fixtures/echo-plugin`) and
listed in the `plugins` array of `fixtures/qvac.config.e2e.json` and
`fixtures/qvac.config.electron.json`,
the same way a real app would add a third-party or in-repo custom plugin. `PluginExecutor`
([`runners/js/shared/executors/plugin-executor.ts`](./runners/js/shared/executors/plugin-executor.ts)) calls the plugin's
own client wrapper (`custom-echo-plugin/client`) for the happy-path tests, mirroring how a real consumer would
use a custom plugin rather than calling `invokePlugin` directly.

[`plugins/rag/`](./plugins/rag) (`rag-e2e-plugin`) runs `@qvac/rag` inside the worker for the
`qvac-rag-*` tests. Its `ops.js` is the one place the suite calls `@qvac/rag`. The plugin serves those ops on Bare,
embedding in-process on the model the client loaded. The `ragLocal` step binding serves the same ops in the
desktop and Electron consumers on Node, with an embeddings port over `embed()`. Each case runs on both
(`qvac-rag-<case>-bare` and `-node`). `@qvac/rag` installs from `packages/rag` (`file:../rag`), which
`npm run prepare:rag` builds first; `install:build` runs it. The mobile config leaves this plugin out, since
mobile skips every `qvac-rag-*` case. It sits outside `fixtures/` because the mobile build
`require()`s every file there as an asset.

Both `qvac.config.*` files list built-in plugins explicitly, not just `custom-echo-plugin/plugin`: an empty
or missing `plugins` array bundles all built-ins by default, but as soon as it's non-empty only the listed
plugins are included (see `resolvePluginSpecifiers` in `@qvac/sdk/commands/bundle`). Omitting the built-ins here
would silently drop LLM/whisper/OCR/etc. plugin registration from the workers. The Electron config intentionally
omits `sdcpp-generation` and `ggml-vla` because those addons are skipped by both the regular Electron and Snap
consumers.

Each platform bundles the worker with the plugin included through its normal build path:

- **Desktop** — `npm run bundle:sdk` (folded into `install:build:full`) calls `bundleSdk` programmatically
  for the machine's own host (equivalent to `qvac sdk bundle --host <host>`, without requiring
  `@qvac/cli` as a dependency) and writes the worker entry `qvac/worker.entry.mjs` and the bundled worker
  `qvac/worker/` at the project root, which the SDK client starts.
- **Electron** — `forge.config.cjs` configures `@qvac/sdk/electron-forge` with
  `configPath: fixtures/qvac.config.electron.json`; the Forge plugin runs `bundleSdk` automatically during
  `electron-forge package`. Snap reuses this packaged Linux application and plugin set.
- **Mobile** — `qvac-test.config.js` sets `consumers.mobile.qvacConfig` to `fixtures/qvac.config.e2e.mobile.json`,
  the desktop config without `rag-e2e-plugin`.
  `qvac-test build:consumer:mobile` copies that file into the generated Expo project root as `qvac.config.json`
  before `expo prebuild`, so the SDK's `withMobileBundle` Expo plugin discovers it and bundles the same plugin
  set as desktop, minus the rag plugin.

**A second worker.** [`runners/js/shared/second-worker/worker.js`](./runners/js/shared/second-worker/worker.js)
is a Bare worker of the test app that loads `@qvac/fabric`, the runtime the SDK's addons load too. The desktop
consumer stows it beside the SDK worker for the `native-packaging-*` tests. A mobile app built with
`QVAC_E2E_EXPO_BARE_KIT=1` lists it with expo-bare-kit, through
[`runners/js/mobile/expo/with-second-worker.cjs`](./runners/js/mobile/expo/with-second-worker.cjs), so
expo-bare-kit links its addons in the module that holds the SDK worker's; the SDK's own linker takes one worker.

**Checking the built mobile app.** After `qvac-test build:consumer:android` or `build:consumer:ios`,
`node scripts/check-mobile-artifact.mjs <android|ios>` reads `consumer.apk` or `consumer.ipa` with
`checkNativeArtifact` and fails when a native addon a worker links, or a library such an addon ships beside it, has
no file in the app. With `QVAC_E2E_EXPO_BARE_KIT=1` it also fails when the second worker shares no addon package
with the SDK worker or the two ship one library with different contents. The `test:mobile` build phase runs it
before the app goes to a device.

**Local sequencing:** desktop and Electron share `qvac/` (the worker entry and bundle) and `qvac.config.json` at
the project root. `forge.config.cjs` snapshots whatever's there before Electron overwrites it and restores it in
`postPackage`, so `run:local:desktop` and `run:local:electron` can run in any order without clobbering each
other's bundle.

## Running in CI

The suite runs on the package CI contract (`docs/ci/workflow-standard.md`) through `sdk-e2e.yml`: the
`test:integration` configurations of the sdk, sdk-python, sdk-kotlin and sdk-swift on desktop, and the `test:mobile`
of the sdk, sdk-kotlin and sdk-swift on Device Farm. The steps live in `packages/sdk/ci/`: `e2e.mjs` runs one desktop
leg, `mobile.mjs` builds a mobile consumer app and drives it.

### Desktop legs, by label

Each configuration names the labels that run it in `ci.labels`, and the suite each passes:

| Configurations                                                 | Runs on                                          | Started by                                                                                                                                      |
| -------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `linux-x64-gpu`, `darwin-arm64-gpu`, `win32-x64-gpu` (desktop) | the three GPU hosts                              | `test-e2e-smoke` (smoke suite), `test-e2e-full` (full catalog), `test-e2e-rerun-failed`, and every push to a PR into `release-*` (full catalog) |
| `sdk-python`'s `linux-x64`, `darwin-arm64`, `win32-x64`        | the same hosts                                   | the same labels as the desktop rows, when the run takes Python (see below)                                                                      |
| `sdk-kotlin`'s `linux-x64`, `darwin-arm64`, `win32-x64`        | the same hosts                                   | the same labels as the desktop rows, when the run takes Kotlin (see below)                                                                      |
| `sdk-swift`'s `darwin-arm64`                                   | the macOS GPU host                               | the same labels as the desktop rows, when the run takes Swift (see below)                                                                       |
| `*-electron`                                                   | the same hosts, the macOS one with a GUI session | a dispatch of `sdk-e2e.yml` naming `electron` in `platforms`                                                                                    |
| `linux-x64-snap` (strict Snap)                                 | the Linux GPU host                               | a dispatch of `sdk-e2e.yml` naming `snap` in `platforms`                                                                                        |

### A run by hand

Each e2e configuration is one language on one platform: the language is its package (`sdk` is JS, `sdk-python` is
Python, `sdk-kotlin` is Kotlin, `sdk-swift` is Swift) and the platform is the configuration (Linux, Mac, Windows,
Android, iOS, Electron, Snap). A dispatch of `sdk-e2e.yml` takes:

- `languages`: comma-separated `js`, `python`, `kotlin`, `swift`. Default all four.
- `platforms`: comma-separated `linux`, `mac`, `windows`, `android`, `ios`, `electron`, `snap`. Default the first
  five.
- `suite`: `full` or `smoke`, plus `exclude-suite`, `include`, `filter` and `inference-version`, for every leg.
- `pool` and `billing` for the Device Farm legs.

It runs every configuration whose language and platform it names. Every leg builds `packages/inference` and
`packages/test-suite` from the checkout and tests them together with the client, restores its models from the model
cache, and uploads its reports as `<package>-results-<configuration>`. The job summary compares them with the newest
dispatch run's on the base branch; a failed test fails the leg. The Python leg installs the client from the wheel it
builds, the same wheel PyPI gets, and runs on the worker bundled in it. The Kotlin desktop leg builds the client and
its experimental JVM worker host from the checkout, as users get them. The Swift leg runs on Mac only: it generates
the client, bundles the worker and builds the `swift-macos` bridge from the checkout.

```bash
gh workflow run sdk-e2e.yml --ref <branch> -f languages=python -f platforms=mac -f suite=smoke
gh workflow run sdk-e2e.yml --ref <branch> -f languages=js,kotlin -f platforms=android
```

### Model cache

A leg restores only the models its own tests need, one cache entry per model. Every language's
`test:integration` sets `metadata.modelCache.plan`, so `_desktop.yml` runs it twice:

1. With `CI_MODELS_PHASE=plan`, `e2e.mjs` installs and builds, then `scripts/model-cache-plan.mjs` resolves
   the leg's tests (suite, filter, impacted ids), their model deps and each model's files in
   `.qvac-cache`.
2. `.github/actions/sdk-e2e-model-cache` restores those entries and checks every file against its
   registry checksum.
3. The run reuses the install and `scripts/model-cache-bootstrap.mjs` downloads only the models the
   restore missed. A failed plan leaves the run to download every model itself.

Test legs never write the cache. `on-merge-sdk-e2e-model-cache.yml` fills it on `main` (`node
packages/sdk/ci/e2e.mjs seed` plans every family per OS), when the catalog, the registry or the cache
scripts change, and every two days so the cache server keeps the entries. A new model in a pull request
downloads in every run until that pull request merges and the seed runs.

`scripts/impacted-tests.mjs` lists the testIds a change touches
(`node scripts/impacted-tests.mjs --base main --head HEAD`); CI does not add them to a run.

On a pull request, `sdk-e2e.yml`'s `plan` job (`packages/sdk/ci/e2e-report.mjs`) routes the run and its `report` job
closes it:

- `test-e2e-smoke` and `test-e2e-full` are base runs on Linux, Mac, Windows, Android and iOS. Full runs every
  language. Smoke runs JS and each client whose own folder or runner under `runners/` the PR changed. It runs every client when the PR changed
  what they are generated from or talk to, or carries `test-e2e-clients`. A base run posts one comment
  per leg that the report fills in with its failed tests, and record the failures in a hidden PR comment. A base run
  green on every leg sets `e2e-tested`.
- `test-e2e-rerun-failed` reruns only the recorded failures, on the legs where they failed. The label removes itself,
  so add it again for each attempt; it starts nothing while the base run is still going or when the base is green.
- Every language's legs post their comments and record their failures the same way, so a rerun and `e2e-tested` cover
  them all.

### Mobile

A dispatch naming `android` or `ios` in `platforms` runs the JS app on both, the Kotlin app on Android and the Swift
app on iOS. The run builds
the consumer APK or IPA with the run id and broker baked in, starts it on a Device Farm pool from
`SDK_ANDROID_DEVICE_FARM_POOLS` or `SDK_IOS_DEVICE_FARM_POOLS` (the dispatch's `pool` names one pool; empty prefers an
available private pool), drives the catalog over MQTT once the device runs, and fails on any failed test. `filter`
narrows it to comma-separated categories or testId prefixes. On a pull request, the base runs and
`test-e2e-rerun-failed` run the apps the same way, with the label's suite.

## Developing new tests

- **Definitions** live in [`catalog/<feature>-tests.ts`](./catalog), aggregated in
  [`catalog/test-definitions.ts`](./catalog/test-definitions.ts). Each entry is a `TestDefinition` with `testId`,
  `params`, `expectation`, optional `suites`, and `metadata`.
- **Prefer a declarative body.** A definition with `steps` is run by the shared
  step interpreter, so the Python client runs the same body as the JS one. A JS
  consumer runs it only when its entry sets `executor.stepBindings`; on any other
  the definition goes to the executors. Mobile has no interpreter, because the
  bindings import `node:*`, so a step-only test needs a mobile executor or a
  `mobile` skip. The operations and what a client must do with them are specified in
  [`@qvac/test-suite`'s conformance spec](../test-suite/docs/conformance.md);
  the per-platform naming is in [`catalog/platform-vocabulary.md`](./catalog/platform-vocabulary.md)
  and the suite tags in [`catalog/suite-tags.md`](./catalog/suite-tags.md). An
  executor stays the right answer only for bodies that cannot be data.
- **Which model a key means** is in [`catalog/resource-table.ts`](./catalog/resource-table.ts),
  not in the consumer entries. Regenerate the JSON copy with `npm run emit:resource-table`.
- **Before pushing**, run the cheap gates:

  ```bash
  npm run format        # fix with format:fix
  npm run typecheck     # includes the catalog on its own
  npm run check:catalog # builds the catalog alone and runs every catalog gate
  ```

  The SDK pod checks run `format` and `check:catalog` here. `check:catalog` needs
  no SDK build: it runs `check:resource-table`, `check:step-dependencies`,
  `check:skip-matrix` and `qvac-test catalog:validate`, each of
  which also runs on its own after `npm run build:catalog`.

  `check:skip-matrix` compares the platform policy against the recorded set in
  [`catalog/resources/skip-matrix.json`](./catalog/resources/skip-matrix.json). A
  deliberate change is recorded with `node scripts/check-skip-matrix.mjs --write`
  and committed alongside the rule that caused it.

- **Working on the framework too?** `package.json` pins `@qvac/test-suite` to a
  published range, and a build resolves that range — which is what you want
  unless the change under test is in `packages/test-suite` itself. For that case
  run `npm run sync:test-suite` by hand; nothing calls it for you. It updates
  this checkout only — a packaged app takes its own copy when it is built, so a
  sync alone changes nothing on a phone or in an Electron bundle. The order is
  sync first, then rebuild the consumer without `--skip-build`: the mobile build
  installs the published package into `build/consumers/<platform>` and then
  overwrites it from here (`adoptHostFramework`). An install or a rebuild of
  this package puts the published framework back, so re-run the sync after
  either. CI makes the same choice through the `test-suite-source` input, which
  is `branch` for the SDK e2e PR runs. The sync keeps the mobile
  `@qvac/inference` pin if one is set.
- **Executors — pick one of three locations based on runtime requirements:**
  - [`runners/js/shared/executors/`](./runners/js/shared/executors) — **default**. Pure SDK API calls, no Node stdlib,
    no RN APIs. Runs on both desktop and mobile. Example:
    [`completion-executor.ts`](./runners/js/shared/executors/completion-executor.ts).
  - [`runners/js/shared/executors/node/`](./runners/js/shared/executors/node) — needs `node:fs`, `node:path`, `process.cwd()`,
    or other Node-only APIs. Example: [`classification-executor.ts`](./runners/js/shared/executors/node/classification-executor.ts) reads
    images from disk.
  - [`runners/js/mobile/executors/`](./runners/js/mobile/executors) — needs React Native-specific asset loading
    (`Platform`, bundled assets). Example:
    [`mobile/executors/ocr-executor.ts`](./runners/js/mobile/executors/ocr-executor.ts).
- Register new executors in [`runners/js/desktop/consumer.ts`](./runners/js/desktop/consumer.ts),
  [`runners/js/mobile/consumer.ts`](./runners/js/mobile/consumer.ts), and/or reuse those executors from
  [`runners/js/electron/consumer.ts`](./runners/js/electron/consumer.ts) as applicable; the Snap runs the Electron
  consumer. Platform skips are data in [`catalog/platform-skips.ts`](./catalog/platform-skips.ts), not
  executors.
- **Smoke suite policy.** If a new feature introduces core functionality that has no existing smoke coverage,
  tag **1-2** tests with `suites: ["smoke"]` — preferring the most representative, fastest, least-flaky test.
  Verify it passes predictably on both desktop and mobile before tagging. Smoke must stay focused and fast; do
  not tag additional tests for a feature that is already covered.
- Assets go under [`assets/`](./assets). Update [`qvac-test.config.js`](./qvac-test.config.js)
  `consumers.mobile.assets.patterns` if the new files aren't covered by existing globs.
- One-time setup (model pre-download, warmup) goes in the exported `bootstrap()` function of each consumer
  entry.

## Troubleshooting

- **No device detected** — `adb devices` (Android) or `xcrun devicectl list devices` (iOS). USB
  trust/debugging must be enabled.
- **Electron packaged app missing** — rerun without `--skip-build`, or pass the exact host target:
  `npx qvac-test run:local:electron --platform macos --arch arm64 --filter completion-`.
- **iOS signing errors** — open [`build/consumers/ios/ios/QVACTestConsumer.xcworkspace`](./) in Xcode once and
  set the Team under Signing & Capabilities, or export `QVAC_IOS_TEAM_ID`. If Xcode keeps failing, change
  `QVAC_IOS_BUNDLE_ID` to a suffix unique to your Apple account.
- **MQTT broker unreachable** — the embedded broker needs `aedes` + `websocket-stream`. `run:local:*` offers
  to install them globally; accept, or run `npm install -g aedes websocket-stream` yourself.
- **Manual iOS build fallback** — when the automated flow fails, build from the generated Xcode workspace
  manually:

  ```bash
  npx qvac-test build:consumer:ios --runId <run-id> --config .
  cd build/consumers/ios/ios
  xcodebuild \
    -workspace QVACTestConsumer.xcworkspace \
    -scheme QVACTestConsumer \
    -configuration Release \
    -destination 'id=<device-udid>'
  ios-deploy --bundle ~/Library/Developer/Xcode/DerivedData/<derived-data-dir>/Build/Products/Release-iphoneos/QVACTestConsumer.app
  npx qvac-test run:producer --runId <run-id> --config .
  ```
