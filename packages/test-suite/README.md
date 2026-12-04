# @qvac/test-suite

Distributed MQTT-based test orchestration for desktop, Electron, Snap, mobile and
non-JS consumers.

## Features

- Desktop consumers for `macos`, `windows`, and `linux`
- Electron packaged app consumers for `macos`, `windows`, and `linux`
- Strict-confined Snap consumers for Linux
- Mobile consumers for `ios` and `android`
- External consumers: a client in any language, driven over stdin/stdout
- Declarative test bodies (`steps`) any client can interpret, plus `pass` /
  `fail` / `skipped` / `incomplete` outcomes
- Typed config and message contracts with Zod
- Producer/consumer lifecycle, reporting, and CI-friendly result comparison
- Single-consumer one-shot queue delivery; the first registrant executes locally while preserving
  existing lifecycle events

## Installation

Node `22.18+` is required.

### From public npm (recommended)

The framework is published to the public npm registry as `@qvac/test-suite`; no auth or registry config is needed.

```bash
npm install @qvac/test-suite
```

> Renamed from `@qvac/qvac-test-suite` in 0.11.0, when the framework moved into the
> [qvac monorepo](https://github.com/tetherto/qvac). The old package is deprecated but still installable;
> switch the specifier to `@qvac/test-suite` to pick up new releases.

### From GitHub Packages

Dev builds of the same framework are published to GitHub Packages as `@tetherto/test-suite-mono`. This path needs an `.npmrc` that points the `@tetherto` scope at GitHub Packages:

```text
@tetherto:registry=https://npm.pkg.github.com/
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

```bash
npm install @tetherto/test-suite-mono
```

## Minimal desktop flow

### 1. Define tests

```ts
// tests/test-definitions.ts
import type { TestDefinition } from '@qvac/test-suite'

export const tests: TestDefinition[] = [
  {
    testId: 'api-create-user',
    params: { name: 'John', email: 'john@example.com' },
    expectation: { validation: 'type', expectedType: 'string' },
    metadata: { category: 'api', estimatedDurationMs: 5000 }
  }
]
```

### 2. Create a desktop consumer entry

```ts
// tests/desktop/consumer.ts
import { createExecutor } from '@qvac/test-suite'
import { ApiExecutor } from './executors/api-executor.js'

export const executor = createExecutor({
  handlers: [new ApiExecutor()]
})
```

### 3. Configure the framework

```js
// qvac-test.config.js
/** @type {import('@qvac/test-suite').QvacTestConfig} */
export default {
  mqtt: {
    broker: {
      protocol: { env: 'MQTT_PROTOCOL' },
      host: { env: 'MQTT_HOST' },
      port: { env: 'MQTT_PORT' }
    },
    username: { env: 'MQTT_USERNAME' },
    password: { env: 'MQTT_PASSWORD' }
  },
  testDir: './tests',
  consumers: {
    desktop: {
      platforms: ['macos'],
      entry: './tests/desktop/consumer.js',
      include: ['./src/**', './tests/**'],
      dependencies: 'auto'
    }
  }
}
```

The desktop `entry` should point to compiled JavaScript or another module format that plain Node can import in your repository setup.

### 4. Run locally

```bash
qvac-test run:local:desktop
```

This starts an embedded broker, runs the consumer and producer, and prints results. No external MQTT broker needed.

## Electron packaged app flow

Electron consumers run as packaged Electron Forge apps. The framework packages the configured app, launches the
packaged executable, and passes the test run context through `QVAC_TEST_*` environment variables.

The Electron app's main process owns the actual consumer bootstrap. It should read:

- `QVAC_TEST_RUN_ID` — run identifier shared with the producer
- `QVAC_TEST_CONFIG_DIR` — directory containing `qvac-test.config.js`
- `QVAC_TEST_CONSUMER_ENTRY` — absolute path to the configured Electron consumer entry
- `QVAC_TEST_MQTT_BROKER` — optional broker override from local orchestration

```js
// qvac-test.config.js
export default {
  testDir: './dist/tests',
  consumers: {
    electron: {
      platforms: ['macos'],
      entry: './dist/tests/electron/consumer.js',
      appDir: '.',
      appName: 'MyElectronConsumer',
      packageManager: 'npm',
      packageScript: 'package:electron'
    }
  }
}
```

```bash
qvac-test run:local:electron --filter completion-
```

Use `--skip-build` to relaunch an existing packaged app when only producer-side filters changed. With
`--skip-build`, the launcher requires an exact packaged output for the requested platform and architecture.

## Snap packaged app flow

Snap consumers package an Electron application in a strict Snap, install or refresh it from a local
artifact, and launch its configured app command. The consumer entry and config directory must be included
in the Snap because strict confinement cannot import arbitrary files from the host checkout. Electron is
the only supported Snap runtime in the current framework contract.

```js
export default {
  testDir: './dist/tests',
  consumers: {
    snap: {
      runtime: 'electron',
      entry: './app/resources/app/dist/tests/electron/consumer.js',
      appDir: '.',
      snapName: 'my-sdk-e2e',
      appCommand: 'my-sdk-e2e',
      artifactPath: './snap/dist/my-sdk-e2e.snap',
      snapConfigDir: './app/resources/app',
      packageManager: 'npm',
      packageScript: 'package:snap'
    }
  }
}
```

The package script owns Snapcraft configuration and must create the exact `artifactPath`. The framework
sets mounted `QVAC_TEST_CONFIG_DIR` and `QVAC_TEST_CONSUMER_ENTRY` paths under
`/snap/<snapName>/current`, strips host `QVAC_CONFIG_PATH`, and forwards the run ID and MQTT broker.

`run:local:snap` installs the artifact before starting the producer and removes it after the run. To avoid
replacing or purging user data, it refuses to install when the same Snap name is already present. Use
`--skip-snap-install` only when you intentionally want to run that existing installation.

The packaged Electron main process must import `QVAC_TEST_CONSUMER_ENTRY`. In normal mode it starts the
consumer; when `QVAC_TEST_MODE=bootstrap`, it calls the entry's exported `bootstrap()` function and exits
with its result. The framework launches through Xvfb when available and otherwise supplies Electron
headless flags.

```bash
qvac-test run:local:snap --filter snap-
qvac-test run:bootstrap:snap --skip-build --skip-snap-install
```

Snap build and execution require Linux, Snapcraft with a working LXD provider, snapd, and permission to
run `snap install`. Set `QVAC_TEST_SNAP_SUDO=0` when the current user can administer snaps without `sudo`.

<details>
<summary>Advanced: separate producer and consumer</summary>

If you need to run the producer and consumer in separate terminals (e.g. for debugging or remote broker setups):

```bash
# Terminal 1
qvac-test run:consumer:desktop --runId=test-123 --config=.

# Terminal 2
qvac-test run:producer --runId=test-123 --config=.
```

For Electron, package and launch the Electron app as the consumer:

```bash
# Terminal 1
qvac-test run:consumer:electron --runId=test-123 --config=.

# Terminal 2
qvac-test run:producer --runId=test-123 --config=.
```

</details>

## CLI commands

```bash
# Local orchestration (recommended)
qvac-test run:local:desktop
qvac-test run:local:electron
qvac-test run:local:snap
qvac-test run:local:android
qvac-test run:local:ios
qvac-test run:local:<name>          # the consumers.external entry of that name
qvac-test run:local:external --name=<name>   # the same, spelled out

# Separate producer / consumer (advanced)
qvac-test run:producer
qvac-test run:consumer:desktop --runId=<id>
qvac-test run:consumer:electron --runId=<id>
qvac-test run:consumer:snap --runId=<id>
qvac-test run:consumer:external --name=<name> --runId=<id>
qvac-test run:bootstrap:desktop
qvac-test run:bootstrap:electron
qvac-test run:bootstrap:snap

# Consumer builds
qvac-test build:consumer:electron
qvac-test build:consumer:snap
qvac-test build:consumer:android
qvac-test build:consumer:ios

# Catalog
qvac-test catalog:validate --config=.

# Result comparison
qvac-test report:compare --baseline baseline.json --current current.json --output comparison.json
qvac-test report:format --input comparison.json --format markdown --output comment.md
qvac-test report:matrix --report desktop=reports/desktop.json --report python=reports/python.json
```

## Non-JS clients

An entry under `consumers.external` launches a client the framework does not
build, in one of two modes:

- `bridge`: the framework keeps MQTT, the queue, timeouts and reporting; the
  client reads one definition at a time off stdin and answers with a verdict.
- `mqtt`: the client speaks the consumer protocol to the broker itself, as an
  app on a device must. The framework starts the command with the run in
  its environment (`QVAC_RUN_ID`, `QVAC_TEST_PLATFORM`, `QVAC_MQTT_BROKER_URL`,
  and `QVAC_MQTT_USERNAME` / `QVAC_MQTT_PASSWORD` / `QVAC_MQTT_SESSION_EXPIRY`
  when set), and the consumer lives as long as the command does.

`memory` says who samples app memory for the report:

- `process` (default for `bridge`): the framework samples the RSS of its
  process tree, client included. An `mqtt` client on this machine, such as a
  desktop program, sets it too.
- `client` (default for `mqtt`): the client publishes `qvac/app-memory` itself,
  as an app on a device must. A sample carries `runId`, `ts`, `memoryKb` and
  `platform`, and optionally `metric`, `unit`, `peakKb` and `consumerId`. A
  `bridge` client has no broker connection, so it gets no memory with `client`.

An optional `prepare` step (e.g. building the app) runs to completion before
`run:local:<name>` starts the producer, whose consumer-registration window is
too short for a build. `--skip-build` skips it.

```js
consumers: {
  external: [
    { name: 'python', platform: 'desktop-python', mode: 'bridge',
      interpreter: '../sdk-python/.venv/bin/python',
      args: ['-m', 'qvac_e2e.runner'], cwd: './runners/python' },
    { name: 'kotlin-android', platform: 'kotlin-android', mode: 'mqtt',
      prepare: { interpreter: 'node', args: ['runners/kotlin/scripts/device.mjs', 'prepare'] },
      interpreter: 'node', args: ['runners/kotlin/scripts/device.mjs', 'run'] }
  ]
}
```

What such a client must do is specified in
[`docs/conformance.md`](./docs/conformance.md),
with the machine-readable shape in
[`schema/test-definition.schema.json`](./schema/test-definition.schema.json).

## Config notes

- `testDir` points to the directory containing `test-definitions.{js,ts}`. A `catalog/`
  directory of `.json` slices beside it is read instead, for clients with no TypeScript
  toolchain — the mobile bundle carries the module form only, so do not keep both
- Desktop consumers run their configured `entry` in place
- Electron consumers package and launch the configured Electron Forge app. The packaged app receives
  `QVAC_TEST_*` environment variables and should import/start the configured `entry` from its main process.
- Snap consumers build, install, and launch a Linux Snap whose packaged entry receives mounted
  `QVAC_TEST_*` paths.
- Mobile consumers use the `@qvac/test-suite/mobile` runtime and generated Expo scaffolding
- Mobile consumer manifests do not declare the per-platform packages of split native addons
  (`@qvac/<addon>-android-arm64`, `@qvac/<addon>-ios`). To have `expo prebuild` install the
  ones the build target needs, pass `installMissingPrebuilds` to the SDK plugin:
  `expoPlugins: [['@qvac/sdk/expo-plugin', { installMissingPrebuilds: true }]]`. Otherwise
  declare them in the config directory's dependencies, pinned to the addon's exact version.
- `.env` files are loaded automatically before config resolution

## Local development

This package lives in the [qvac monorepo](https://github.com/tetherto/qvac) at `packages/test-suite`. It has
no root workspace — install and build it on its own:

```bash
cd packages/test-suite
npm install
npm run check
npm run build
```

Its in-repo consumer is `packages/sdk-e2e`, which holds the SDK's e2e catalog, the JS and Python
runners for it, and `qvac-test.config.js`.

## CI integration

CI orchestration is consumer-specific. This package provides the CLI and runtime pieces; the consumer owns
its workflow definitions, cache strategy, secrets wiring, and platform rollout.

In this monorepo that consumer is the sdk's `test:integration` and `test:mobile` (`packages/sdk/ci/e2e.mjs`
and `mobile.mjs`), which build the SDK e2e suite for desktop, Python, Electron, Snap, Android and iOS. Each
run builds and packs `packages/test-suite` from the checked-out ref and installs that tarball, so an SDK
change is tested against the framework in the same commit without publishing.

To prepare a leg before it starts (warming a model cache sized to the run, say), resolve the tests it will
execute without starting a producer. `selectRunTests` applies the same `suite`/`excludeSuite`/`filter`/
`include` rules the producer queues from, then drops what platform policy skips on the leg's label, as a
consumer does before it bootstraps:

```js
import { loadConfig, loadTests, selectRunTests } from '@qvac/test-suite'

const config = await loadConfig(configDir)
const { tests } = selectRunTests(await loadTests(config, configDir), {
  suite: 'smoke',
  platform: 'desktop-macos'
})
```

`selectTests` (the producer's half alone), `getPlatformSkipReason` and `matchesPlatform` are exported too.

## License

Apache-2.0. See [LICENSE](./LICENSE).
