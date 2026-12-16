# QVAC Test Suite v0.16.0 Release Notes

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
