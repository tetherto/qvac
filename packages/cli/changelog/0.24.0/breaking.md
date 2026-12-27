# 💥 Breaking Changes v0.24.0

## Remove the top-level qvac <command> forwards from @qvac/cli

PR: [#6394](https://github.com/tetherto/qvac/pull/6394)

**BEFORE:**

```bash
qvac serve --openai   # runs, with a deprecation warning
```

**AFTER:**

```bash
qvac serve --openai   # error: `qvac serve` is now `qvac sdk serve`, with the same arguments. (exit 1)
qvac sdk serve --openai
```

`qvac` with no arguments or `--help` prints its own help, which lists only `sdk <command>`. `qvac --help serve` points at `qvac sdk serve --help`. The deprecation warning on stderr is gone. Commands run through `qvac sdk` keep the app name `@qvac/cli`, so model links and KV caches saved by earlier `qvac` runs stay in use.

---
