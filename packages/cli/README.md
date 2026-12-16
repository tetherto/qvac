# @qvac/cli

The QVAC command-line tool. It runs every [`@qvac/sdk-tools`](../sdk-tools/README.md) command as
`qvac sdk <command>`, with the same options, output and exit codes.

```bash
npm i -g @qvac/cli
qvac sdk serve --openai
qvac sdk bundle
```

`qvac sdk bundle` bundles the SDK; `qvac sdk bundle sdk` does the same. To run the tools without `@qvac/cli`, as in
CI, use `qvac-sdk <command>` from `@qvac/sdk-tools` (`npx @qvac/sdk-tools bundle`).

`qvac sdk` runs as the app `@qvac/cli`, so the model links and KV caches `qvac` saved stay in use. `qvac-sdk` runs as
`@qvac/sdk-tools`; set `QVAC_APP_NAME=@qvac/cli` to keep using the same ones with it.

The top-level spellings (`qvac serve`, `qvac bundle sdk`, …) still run, with a deprecation warning on stderr, and a
future release removes them. Move to `qvac sdk <command>`.
