# Error codes

This page lists the error class and the error codes that `@qvac/tts-ggml`
exports.

`QvacErrorAddonTTSGgml` and `ERR_CODES` are exported from the package root:

```js
const {
  QvacErrorAddonTTSGgml,
  ERR_CODES
} = require('@qvac/tts-ggml')
```

| Code | Name |
|---:|---|
| 13001 | `FAILED_TO_ACTIVATE` |
| 13002 | `FAILED_TO_APPEND` |
| 13003 | `FAILED_TO_GET_STATUS` |
| 13004 | `FAILED_TO_PAUSE` |
| 13005 | `FAILED_TO_CANCEL` |
| 13006 | `FAILED_TO_DESTROY` |
| 13007 | `FAILED_TO_UNLOAD` |
| 13008 | `FAILED_TO_LOAD` |
| 13009 | `FAILED_TO_RELOAD` |
| 13010 | `FAILED_TO_STOP` |
| 13011 | `JOB_ALREADY_RUNNING` |
