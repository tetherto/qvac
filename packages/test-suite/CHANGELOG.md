# Changelog

## [0.16.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.16.0

External clients can now choose who samples their app memory, so desktop programs that speak MQTT themselves get memory in the report. iOS mobile consumers collect app memory again, and a run that collects none says why in the CI job log.

---

## New APIs

### Choose who samples an external client's memory

External consumer entries take an optional `memory: 'process' | 'client'` option.

- `process`: the framework samples the RSS of its process tree, client included. Set it on an `mqtt` client that runs on the same machine, such as a desktop program.
- `client`: the client publishes `qvac/app-memory` itself, as an app on a device must.

The default is `process` for `bridge` clients and `client` for `mqtt` clients, so entries without the option behave as on 0.15.1.

```js
// qvac-test.config.js
consumers: {
  external: [
    {
      name: 'kotlin-desktop',
      platform: 'desktop-kotlin',
      mode: 'mqtt',
      memory: 'process',
      interpreter: 'node',
      args: ['runners/kotlin/scripts/desktop.mjs', 'run']
    }
  ]
}
```

---

## Bug Fixes

- iOS mobile consumers collect app memory again. The mobile consumer template pins `react-native-nitro-modules` to `0.37.2`, through npm overrides too. Version `0.35.4` never installed on React Native 0.88, so `react-native-performance-toolkit` could not load.
- The mobile consumer logs why `react-native-performance-toolkit` failed to load instead of skipping memory silently.
- When a run collects no app memory on GitHub Actions, the report step raises a `No app memory collected` warning with the reason.

## [0.15.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.15.1

Step-based tests that load models themselves no longer leave them in the worker. A runner can now release what a test acquired once the test ends.

---

## New APIs

### Release what a test acquired with `StepBindings.endTest()`

`StepBindings` takes an optional `endTest()` hook. `StepInterpreter` calls it once per test, after the test's teardown has run and the calls it started have settled, whether the test passed, failed or threw. A runner uses it to unload the models a test loaded through its own `loadModel` calls, which the resource manager does not own.

```typescript
const bindings: StepBindings = {
  // ...
  async endTest() {
    await resources.releaseTestScope()
  }
}
```

A failing `endTest()` fails a test that otherwise passed, with `end-of-test release failed: <message>`; a test that already failed keeps its own diagnosis. The hook is skipped for a run that a newer run replaced after a timeout, so it cannot unload the newer test's models. Runners without the hook behave as on 0.15.0.

---

## Changes

- The runner conformance guide (`docs/conformance.md`) now requires a runner to unload the models a test loaded itself, and to forget an unloaded model's id under every resource key.

## [0.15.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.15.0

This release follows the SDK's move of its worker to bare-stow. The generated mobile consumer now targets Expo SDK 58, and external clients resolve their own Bare runtime.

---

## Breaking Changes

### The generated mobile consumer targets Expo SDK 58

`build:consumer:mobile` generates the app from the mobile consumer template, which now pins Expo SDK 58: `expo` `~58.0.23`, `react-native` `0.88.1`, `react` `19.3.0`, `react-native-bare-kit` `^0.17.1` and `react-native-worklets` `0.13.0`. `bare-runtime` is no longer a dependency of the app. Build mobile consumers against an `@qvac/sdk` that runs its worker on bare-stow; a project on an earlier SDK stays on `@qvac/test-suite` 0.14.x.

### External clients resolve their own Bare runtime

`BridgeExecutor` no longer resolves `bare-runtime-<platform>-<arch>` and no longer sets `QVAC_BARE_PATH` for the client it starts, and the `resolveBareFrom` option is removed from `BridgeExecutorOptions`. A client that needs a specific Bare binary gets it from its own SDK, or from `QVAC_BARE_PATH` set in the entry's `env`.

```typescript
// Before
new BridgeExecutor({
  interpreter,
  args,
  cwd,
  env,
  testDefinitions,
  log,
  resolveBareFrom: configDir
})

// After
new BridgeExecutor({ interpreter, args, cwd, env, testDefinitions, log })
```

---

## Changes

- The iOS build of the mobile consumer takes the Xcode scheme from the name of the workspace `expo prebuild` writes, instead of the first scheme `xcodebuild -list` prints. Local Swift packages the app links no longer get picked as the scheme.
- The Android memory worklet talks to the app over `Bare.IPC`, as `react-native-bare-kit` 0.17 provides it.

## [0.14.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.14.0

A step that runs before a consumer leg starts can now ask which tests that leg will execute, and a long list of test ids can be passed to the producer through a file instead of the command line.

---

## New APIs

### Resolve the tests a leg will run with `selectRunTests`

`selectRunTests(catalog, { ...selectionOptions, platform })` returns the tests one consumer leg executes, without starting a producer. It applies the same `suite`, `excludeSuite`, `filter` and `include` rules the producer queues from, leaves out tests skipped on every platform, and drops the tests platform policy skips on that leg. The dropped ids come back in `platformSkippedTestIds`. Use it to prepare a leg ahead of the run, for example to restore only the models it needs from a cache.

```typescript
import { loadConfig, loadTests, selectRunTests } from '@qvac/test-suite'

const config = await loadConfig(configDir)
const { tests, platformSkippedTestIds } = selectRunTests(await loadTests(config, configDir), {
  suite: 'smoke',
  platform: 'desktop-macos'
})
```

`selectTests` (the producer's selection alone), `matchesPlatform`, `getPlatformSkipReason` and the selection types are exported from the Node entry as well. The mobile entry is unchanged.

### Pass test ids from a file with `--include-file`

`run:producer` and the `run:local:*` commands take `--include-file <path>`, a file of test ids one per line, combined with `--include`. A long impacted-test list no longer has to fit on the command line, which on Windows is limited to 8,191 characters. An id the catalog does not contain still fails the run.

```bash
npx qvac-test run:producer --suite=smoke --include-file=include-tests.txt
```

Both additions are additive: existing configurations and commands run exactly as on 0.13.0.

## [0.13.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.13.0

External consumers can now be clients that are not driven over stdin — an app on a phone, for example. They talk to the producer over MQTT directly, get a prepare step that runs before the producer's registration window opens, and each one gets its own `run:local:<name>` command.

---

## New APIs

### External consumers in MQTT mode

`consumers.external` already accepted `mode: 'mqtt'`, but the framework rejected it at startup, so a client that cannot be driven over stdin had no way to run. It now works: the framework starts the client with the run in its environment — `QVAC_RUN_ID`, `QVAC_TEST_PLATFORM` and the `QVAC_MQTT_*` connection settings — and the client speaks the consumer protocol itself.

```js
// qvac-test.config.js
consumers: {
  external: [
    {
      name: 'kotlin-android',
      platform: 'kotlin-android',
      mode: 'mqtt',
      prepare: { interpreter: 'node', args: ['runners/kotlin/scripts/device.mjs', 'prepare'] },
      interpreter: 'node',
      args: ['runners/kotlin/scripts/device.mjs', 'run']
    }
  ]
}
```

### A prepare step that runs before the producer starts

Building and installing an app does not fit in the producer's 30-second registration window. An external entry can now declare `prepare`, which runs to completion before the producer starts. Pass `--skip-build` to skip it when the client is already built and installed.

### `run:local:<name>` for any external consumer

Each external client used to need its own hardcoded `run:local:*` alias. `run:local:<name>` now runs the `consumers.external` entry with that name:

```bash
npx qvac-test run:local:kotlin-android   # same as run:local:external --name=kotlin-android
```

An unknown name fails before anything starts. `run:local:python` behaves as before.

Existing configurations are unaffected: a config that does not use `mode: 'mqtt'` or `prepare` runs exactly as on 0.12.2.

## [0.12.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.12.2

Generated mobile consumers move to react-native-bare-kit 0.16, and a test skipped by several platform rules now tells each leg only its own reason.

The bare-kit move is a breaking change for anyone generating a mobile consumer: it needs an `@qvac/sdk` whose Expo plugin links addons itself.

---

## Breaking Changes

### Mobile consumers need react-native-bare-kit 0.16

The mobile consumer template now declares `react-native-bare-kit` `^0.16.0`, up from `^0.12.3`.

react-native-bare-kit 0.16 removed `link.mjs`, its bare-link dependency, the Gradle link task and the podspec `prepare_command`, so apps now link native addons themselves. `@qvac/sdk`'s Expo plugin does that with bare-link 4 during `expo prebuild`, linking only the addons the worker bundle loads. A consumer generated by this release therefore has to pair with an `@qvac/sdk` that ships that linker; an older SDK on bare-kit 0.16 links no addons at all.

**Before:**

```json
{ "dependencies": { "react-native-bare-kit": "^0.12.3" } }
```

**After:**

```json
{ "dependencies": { "react-native-bare-kit": "^0.16.0" } }
```

Prebuild links the addons, and reinstalling packages clears them, so run `npx expo prebuild` again after an install.

## New APIs

### Each leg reports only its own skip reason

When several platform-skip rules match one test, the catalog merges them into one skip whose `reason` joins every rule's reason. Every leg then reported the whole string — an Android leg showed the Electron, Snap and iOS reasons next to its own, which made skip lists noisy and hard to read.

`SkipInfo` gains an optional `reasons` list of `{ platforms, reason }` groups, in both the Zod schema and `schema/test-definition.schema.json`:

```typescript
const skip: SkipInfo = {
  reason: 'electron, snap: too slow for the packaged pass | mobile: OOM on device',
  platforms: ['electron', 'snap', 'mobile'],
  reasons: [
    { platforms: ['electron', 'snap'], reason: 'too slow for the packaged pass' },
    { platforms: ['mobile'], reason: 'OOM on device' }
  ]
}
// a mobile-android leg reports: "OOM on device"
```

Whether a test is skipped is still decided by `platforms` alone; `reasons` only changes what is reported, so a group can never widen a skip. When several groups match a leg they are joined the same way `reason` is, for example `too slow for the packaged pass | OOM on device`. The field is optional: catalogs without it, or where no group matches, fall back to `reason`, and older consumers ignore it and keep showing the merged string.

## [0.12.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.12.1

Two fixes that close blind spots in what a run reports. Per-OS skip rules now reach the desktop and Electron legs they were written for, and a test that stops running is no longer allowed to vanish from a report comparison.

Both make a run stricter rather than quieter, so expect visible changes after upgrading: some tests that ran on Linux and Windows legs will now report as skipped, and a comparison that previously passed can now fail.

---

## Bug Fixes

### Per-OS skip rules apply to desktop and Electron legs

`skip.platforms` matches by segment and widens over the OS only, so a leg that registers the bare family name — `desktop` or `electron` — never reached a per-OS rule. Every JavaScript consumer did exactly that: `--platform` defaulted to `desktop`, and the Electron command passed `electron`. Mobile, Snap and Python legs already named their OS.

The per-OS rules were therefore inert on five legs. A test recorded as skipped for `desktop-linux`, `desktop-windows`, `electron-linux` and `electron-windows` ran on all four anyway.

Each JavaScript consumer now registers as `<family>-<os>` — for example `desktop-linux` or `electron-windows` — through one shared helper. The `--platform` CLI default is gone, so the runner's own fallback decides. The desktop runner also publishes the label it registered with in `QVAC_TEST_PLATFORM`, as the Electron path already did, so a consumer entry can apply its resource table against the same string the leg registered with instead of deriving a second one that may disagree.

macOS legs behave the same either way. The change lands on Linux and Windows, where tests covered by a per-OS skip rule now report as skipped instead of running.

### A test that stops running fails the comparison

`report:compare` classified every test as passed or failed, but a run records four outcomes. A test that passed in the baseline and now reported `incomplete` or `skipped` fell into neither list — it disappeared from the comparison and the check stayed green. Removing a step binding, or no longer wiring an SDK method into a client, silently shrank coverage on every affected test with nothing reacting to it.

The two ways a test stops running are now kept apart, because only one of them is the client's doing:

- **Passed, now `incomplete`** is a coverage regression and **fails** the comparison. Incomplete means the client has no body or binding for the test, which no property of the machine can cause.
- **Passed, now `skipped`** is reported on its own line and stays non-fatal. Skips also come from the runner's own limits — the number of eligible GPUs, a reachable LAN server, an opt-in environment flag — which legitimately differ between the baseline machine and the one running the change.

A test that was already incomplete or skipped in the baseline is the status quo and stays quiet, so adopting this release does not fail a comparison on its own. Both lists reach the PR comment through `report:format`, and the summary now states how many tests the success rate left out.

The HTML report had the same gap: its summary listed passed, failed and skipped, so a run with incomplete tests did not add up. It now has an Incomplete card, and the per-consumer strip reports all four states and computes its rate over the tests that ran.

## [0.12.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.12.0

The headline is that a test body can now be data instead of JavaScript, so a client written in another language runs the same catalog rather than a translated copy of it. Alongside that, mobile consumers stop hand-pinning addon platform packages, and one dead config field is gone.

---

## Breaking Changes

### The `runIdStrategy` config field is removed

`defineConfig` required `runIdStrategy`, and it selected nothing at runtime — the field was inert. It is gone, and a config that still sets it no longer compiles.

**Before:**

```typescript
export default defineConfig({
  testDir: './dist/tests',
  runIdStrategy: 'auto',
  consumers: { desktop: { entry: './consumer.js' } }
})
```

**After:**

```typescript
export default defineConfig({
  testDir: './dist/tests',
  consumers: { desktop: { entry: './consumer.js' } }
})
```

Delete the line; nothing replaces it. A run that needs a specific id passes `--runId`, which is what CI already does.

## New APIs

### A test body can be described as data

Until now every test body was a JavaScript function, so a generated client in another language could not run any of it. Equivalence between clients was argued by reading code rather than demonstrated by running the same tests.

A test can now be written as a sequence of steps — `useModel`, `modelSource`, `asset`, `call`, `callError`, `start`, `settle`, `repeat`, `project`, `assert`, `compare`. Each step names data rather than holding an object, so a client whose session or handle type differs still runs the same body. `settle.withinMs` puts a deadline on a started call, so a wedged call fails with its own message instead of the consumer's generic test timeout.

A client becomes drivable by implementing one interface, `StepBindings`:

```typescript
import {
  StepInterpreter,
  StepIncompleteError,
  type StepBindings,
  type TestDefinition
} from '@qvac/test-suite'

const bindings: StepBindings = {
  useModel: async (deps) => [await resources.ensureLoaded(deps[0]!)],
  call: async (method) => {
    throw new StepIncompleteError(`${method} has no run handle on this client yet`)
  }
  // ...asset, modelSource, assertions, comparisons, evictAllExcept
}

const result = await new StepInterpreter(bindings).run(definition)
```

A non-JavaScript client does not have to reimplement the MQTT state machine either. An NDJSON bridge over stdin/stdout plus `BridgeExecutor` reuses the existing registration, queue, heartbeats, retry and reporting.

Two things keep this honest. `schema/test-definition.schema.json` is the language-neutral copy of the vocabulary, and `catalog:validate` fails when the two copies disagree on operation names or fields. And results gained a fourth outcome, `incomplete`, which carries a required reason: `skipped` is a statement about the platform, `incomplete` is a statement about the client, so a gap shows up as visible debt instead of a hidden pass. `report:matrix` renders the testId × client grid and diffs the value each client asserted on — two clients can both return a string and still disagree about what they built from the same stream.

Existing tests are unaffected: a definition without `steps` routes to its executor exactly as before. `docs/conformance.md` describes what a runner must do with a legal definition, which a schema alone cannot say.

## Changes

### Mobile consumer manifests no longer pin addon platform packages

Mobile consumer manifests no longer declare the per-platform packages of split native addons — `@qvac/<addon>-android-arm64`, `@qvac/<addon>-ios`. The SDK owns that now: `ensureHostPrebuilds` adds the packages the addons need for mobile hosts, pinned to each addon's exact version, and `bundleSdk` and the Expo plugin can run it.

Pass `installMissingPrebuilds` to the SDK plugin in `expoPlugins` to install them during `expo prebuild`:

```js
expoPlugins: [['@qvac/sdk/expo-plugin', { installMissingPrebuilds: true }]]
```

The alternative is declaring them in the config directory's dependencies. The option needs an `@qvac/sdk` whose Expo plugin supports it.

### Fabric 0.18.0 for npm consumers

Consumers move to addon versions built against `@qvac/fabric` 0.18.0 — for example `@qvac/llm-llamacpp` `^0.55.0` together with `@qvac/fabric-android-arm64` `0.18.0`.

## [0.11.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.11.3

Mobile consumer builds are fixed. Building for one platform no longer fails on the other platform's binaries, and split native addons now arrive with the binary they need instead of silently shipping without it.

---

## Bug Fixes

### Mobile builds only look at the platform being built

`withMobileBundle` passed the combined Android and iOS host list to both the bundler and the verifier, so an Android prebuild failed when iOS binaries were absent, and an iOS prebuild failed the same way in reverse. Each step now selects the hosts for the platform it is building: `android-arm64` for Android, and `ios-arm64` plus the two simulator hosts for iOS.

Only verification is scoped this way. The worker bundle is a single artifact both platforms import, so it is still built for every mobile host — building it per platform made a dual-platform `expo prebuild` overwrite the first platform's bundle with the second's.

### Split native addons ship their binary again

Mobile consumer manifests declared only the meta addon packages, which ship JavaScript and no binaries. Since those addons were split per platform, the actual binaries live in cross-built packages that no install host ever matches, so neither `os`/`cpu`-filtered `optionalDependencies` nor the package manager running on the build host could ever select them. Every mobile consumer therefore installed the addon without its binary and failed bundle verification.

The generator now reads the installed tree for packages that route their native binding through a `#host-addon` imports map, resolves the package that map names for the platform being built, and declares it directly — an Android build gets `@qvac/<addon>-android-arm64`, an iOS build gets `@qvac/<addon>-ios`, and neither downloads the other's binaries. Reading each addon's own imports map rather than a hardcoded roster keeps the selection in step with the publish-time slicer and skips pre-split versions, which carry no such map. The addon and its prebuild package are pinned to the same exact version.

A related gap closed with it: `bare-link` emits a binary only for a package marked `addon: true` and reads it from that package's own `prebuilds/` directory. After the split, the meta package kept the marker but shipped no prebuilds, so verification passed while the linker emitted nothing and a clean build shipped no native addon at all. The linker now resolves each addon's platform package through the same imports map and links that directory directly, keeping the emitted library's pre-split name.

Three cases are deliberately left untouched: an addon the consumer pins itself — to a range, a `file:` path, or a different version — an addon that already ships a local `prebuilds/` directory for the target, and a pre-split addon version. Source builds keep taking precedence.

## [0.11.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.11.2

One new selection option. `run:producer` can now add named tests on top of whatever a suite already selected — a combination the existing options could not express.

---

## New APIs

### Add specific tests on top of a suite with `--include`

`--suite`, `--exclude-suite` and `--filter` all compose with AND: each one narrows what the previous left. That makes "run this suite, plus these particular tests" impossible to ask for. `--suite=smoke --filter=parakeet` returns the intersection — the handful of parakeet tests that happen to be tagged smoke — when what was wanted was the union.

`--include` takes a comma-separated list of test ids and unions them back in after the other options have had their say:

```bash
# Before — the intersection, a few tests at best and often none.
qvac-test run:producer --suite=smoke --filter=parakeet

# After — the whole smoke suite plus these three, whatever their tags.
qvac-test run:producer --suite=smoke \
  --include=parakeet-tdt-mp3,parakeet-ctc-wav,parakeet-unified-mp3
```

Three behaviours are worth knowing.

It matches **exact ids, not prefixes**. This is the opposite of `--filter`, where `model-load-llm` also drags in `model-load-llm-load-mode-none`. With `--include` an id selects that test and nothing else, so adding one case to a suite run cannot quietly pull in its neighbours.

An id that matches nothing **fails the run**. Naming a test and then getting a green run that never executed it is the opposite of what was meant, so the mistake surfaces immediately instead of being silently dropped.

An empty value is a **no-op**. Callers — CI templates in particular — can pass the flag unconditionally without special-casing the empty case.

`run:local:*` forwards the option too, so the same selection works when driving a run locally.

Internally the selection rules moved out of the producer command into a pure `selectTests()` helper, so suite, exclude, filter and include compose in one place rather than being spread across the command.

## [0.11.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.11.1

A single fix: memory samples now appear in e2e reports on Windows. Desktop and Electron runs on Windows previously produced reports with no memory data at all, and did so silently.

---

## Bug Fixes

### Memory sampling works on Windows

The memory poller collected resident set size by shelling out to `ps`, which does not exist on Windows. Desktop and Electron consumers on Windows therefore reported no memory at all — and because the collector failed quietly rather than erroring, the gap looked like a suite that simply had nothing to report.

Windows now has its own collector. It keeps a single PowerShell process alive and queries `Win32_Process` through CIM for process ids, parent ids and working-set bytes, so a whole test run costs one process start rather than one per sample. That matters at the polling rate involved: starting PowerShell per sample would have added enough overhead to distort the very numbers being measured.

The collector reuses the existing process-tree aggregation, so a sample covers the consumer together with its Bare workers, and excludes the PowerShell collector itself from the total. Windows polls every 500 ms.

Nothing changes for existing consumers. The POSIX path is untouched, the emitted `qvac/app-memory` payload keeps the same shape, and reports produced on macOS and Linux are byte-for-byte what they were before. Collector startup and any failure are now logged, so a future gap surfaces as a log line instead of an empty section.

Process exits, stream failures, collector restarts and shutdown are all handled without leaking a PowerShell process or stalling the consumer, and outstanding snapshot requests are bounded.

## [0.11.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/test-suite/v/0.11.0

First release of the distributed test-orchestration framework from the QVAC monorepo. The package moved out of the standalone `tetherto/qvac-test-suite` repository into `packages/test-suite`, and is renamed to `@qvac/test-suite`. The runtime API is unchanged from `0.10.2` — only the package name and its home moved.

The point of the move: the framework and the e2e suites that use it can now change in a single pull request, and CI can run the SDK's full e2e suite against an unreleased framework build. Previously every framework change needed a publish → version bump → reinstall round-trip across two repositories.

---

## 🔌 API

### Renamed to `@qvac/test-suite`

The duplicated scope word is gone. The GitHub Packages dev build is renamed alongside it.

| | Before | After |
| --- | --- | --- |
| public npm | `@qvac/qvac-test-suite` | `@qvac/test-suite` |
| GitHub Packages | `@tetherto/qvac-test-suite` | `@tetherto/test-suite-mono` |

**Migration** — update the dependency and any import specifiers:

```diff
-"@qvac/qvac-test-suite": "^0.10.3"
+"@qvac/test-suite": "^0.11.0"
```

```diff
-import type { TestDefinition } from '@qvac/qvac-test-suite'
-import { createExecutor } from '@qvac/qvac-test-suite/mobile'
+import type { TestDefinition } from '@qvac/test-suite'
+import { createExecutor } from '@qvac/test-suite/mobile'
```

React Native consumers that redirect the bare specifier to the `/mobile` entry point in `metro.config.js` need the same rename there.

`@qvac/qvac-test-suite` is deprecated on npm but stays installable — anything pinned to a released `0.10.x` keeps resolving. Nothing is unpublished.

The framework itself recognises all four names when it resolves the installed package for mobile scaffolding and when it externalises consumer test definitions, so a partially migrated setup resolves correctly.

## ⚙️ Infrastructure

### Folded into the monorepo

`packages/test-suite` is now a first-class SDK-pod package: the same `SDK Pod Checks` gate on every PR, the same release guard, the same GPR-dev / npm-release publishing, and the same changelog tooling as `@qvac/rag` and `@qvac/logging`. The directory name equals the release slug, so release branches are `release-test-suite-<x.y.z>` with no path overrides.

### Publishing ships prebuilt output

The package ships only compiled output and deliberately has no `prepare` script, so `npm publish` never builds anything on its own. `dist` is compiled once in a dedicated build job, uploaded, and downloaded by every publish job, which publishes with `NPM_CONFIG_IGNORE_SCRIPTS=true`. This matches how the standalone repository published before the fold, and prevents a publish job with no `node_modules` from shipping a tarball without the CLI or runtime.

## 🧹 Chores

Framework documentation and agent rules were ported into the monorepo's conventions. Two long-standing inaccuracies were corrected while porting: the documented export surface was missing `testReloadSchema`, `startNodeMemoryPoller` and `startDesktopMemoryPoller`, and the architecture notes described a `{repo}-{branch}-{commit}-{timestamp}` run ID that the code never produced — run IDs are timestamp-based per entry point.
