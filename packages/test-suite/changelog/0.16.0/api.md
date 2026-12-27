# 🔌 API Changes v0.16.0

## Collect app memory on the Kotlin e2e legs

PR: [#6123](https://github.com/tetherto/qvac/pull/6123)

```js
// qvac-test.config.js
consumers: {
  external: [
    {
      name: 'kotlin-desktop',
      platform: 'desktop-kotlin',
      mode: 'mqtt',
      memory: 'process', // framework samples this process tree; 'client' = client publishes itself
      interpreter: 'node',
      args: ['runners/kotlin/scripts/desktop.mjs', 'run']
    }
  ]
}
```

---
