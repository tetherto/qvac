# 💥 Breaking Changes v0.24.0

## Refuse cross-site browser writes to qvac serve

PR: [#6256](https://github.com/tetherto/qvac/pull/6256)

`POST` and `DELETE` requests, admin routes, WebSocket upgrades, and the `GET` routes that start work (VLA model lookup, video and audio job content) return `403 origin_not_allowed` when a browser sends them from an origin outside `--cors-origin` / `serve.cors.origins`. A browser request without `Origin` is refused when `Sec-Fetch-Site` is `cross-site` or `same-site`. Requests without `Origin` and `Sec-Fetch-Site` (curl, SDKs, agents) are unaffected.

**BEFORE:**

```bash
# A page on http://localhost:5173 posts to the server without being listed: the request runs.
qvac-sdk serve --openai
```

**AFTER:**

```bash
# List the page's origin; app origins such as chrome-extension://<id> and tauri://localhost are accepted.
qvac-sdk serve --openai --cors-origin http://localhost:5173
```

---

## Remove the deprecated serve config and music keys

PR: [#6302](https://github.com/tetherto/qvac/pull/6302)

`serve.models.<alias>.config`, `qvac-sdk fit --set` and `POST /qvac/v1/models/fit` no longer rename snake_case and kebab-case model config keys; they are rejected as unknown keys. The music generation and edit routes no longer accept `keyscale` / `timesignature`, and audio understanding responses no longer carry them.

**BEFORE:**

```json
{ "keyscale": "C major", "timesignature": "4" }
```

**AFTER:**

```json
{ "keyScale": "C major", "timeSignature": "4" }
```

---
