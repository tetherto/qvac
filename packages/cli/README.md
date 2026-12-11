# @qvac/cli

The QVAC SDK commands moved to [`@qvac/sdk-tools`](../sdk-tools/README.md), which installs them as `qvac-sdk`.
Their `qvac` spellings are deprecated; `@qvac/cli` itself stays.

```bash
npm i -g @qvac/sdk-tools
qvac-sdk serve --openai
npx @qvac/sdk-tools bundle sdk
```

This release still runs every command under `qvac` (`serve`, `bundle sdk`, `doctor`, `fit`, `configure`, `verify`,
`storage`, `openai`), forwarding it to `@qvac/sdk-tools` with a deprecation warning on stderr. A future release
removes these commands from `@qvac/cli`.

`qvac` keeps running as the app `@qvac/cli`, so the model links and KV caches it saved stay in use. `qvac-sdk` runs
as `@qvac/sdk-tools`; set `QVAC_APP_NAME=@qvac/cli` to keep using the old ones with it.
