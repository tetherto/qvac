# Inference engine guidance

Read this package's README, manifest, source, and focused tests before changing an
engine contract. `@qvac/inference` owns the in-process Bare runtime; `@qvac/sdk`
adapts it to client/worker environments.

- Keep the engine Bare-compatible and avoid Node-only dependencies.
- Preserve the plugin contract and keep built-in and external plugins on the same
  public extension surface.
- Use request contexts and disposable scopes for cancellation and cleanup; do not
  introduce independent cancellation flags or ad-hoc resource ownership.
- Keep model sources, generated constants, configuration, cache paths, and runtime
  state in their existing owning modules rather than duplicating them in the SDK.
- Name every public schema key in camelCase: requests, responses, model configs,
  and plugin handler inputs and outputs. `test/camel-case-key-guard.test.ts`
  enforces it. Map keys to an addon's native names inside the plugin.
- Give every Hyperswarm, DHT node, and Corestore an owner that closes it. Destroy a
  swarm opened for one request when that request ends, failures included; close a
  shared one once no work holds it, as the registry client's leases and idle close
  do. An app that is not using P2P should hold no peer connections.
- Set a swarm's peer, parallel-connection and DHT limits explicitly; Hyperswarm's
  defaults open enough UDP NAT mappings to drop a phone hotspot. Treat `ENOSPC` and
  `EDQUOT` in a download as final, never as a network error to retry.
- Use structured errors, preserve causes, and keep cancellation outcomes consistent
  between event streams and aggregate promises.
- Update the relevant file under `docs/` in place when these contracts change:
  configuration, model/cache ownership, model sources, KV cache, or request
  lifecycle.
- Inspect `package.json` and run the narrowest relevant format, lint, type, unit,
  integration, and generation checks before handoff.

## Browser build

The browser build swaps native modules for the ones in `src/browser/`, as the
`browser` field in `package.json` lists; that field is the source of truth.

- When a change touches a module the `browser` field maps, check whether it
  changes browser behavior too, and update the replacement in the same PR when
  it does. Keep logic shared where both runtimes can run it; a replacement holds
  only what the browser does differently.
- For a feature the browser cannot run yet, refuse it where the feature starts,
  with its typed error, before any download or work. Do not add a stand-in for a
  native module that fails only when called.
- Cover browser behavior in `test/browser-*.test.ts`, and update the SDK's
  browser page, `packages/sdk/docs/users/browser.mdx`, in place.
