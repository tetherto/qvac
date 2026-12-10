# SDK guidance

Read [`CONTRIBUTING.md`](CONTRIBUTING.md), this package's README and manifest, and
the relevant files under `docs/` before changing a public or runtime contract.
Source code and tests win over historical agent notes.

- Keep the client portable. Bare-specific behavior belongs behind the server/worker
  boundary; code running under Bare must use compatible modules.
- Prefer small functions and composition. Use classes where the existing contract
  requires them, including structured error classes.
- Follow the package's established TypeScript, import-alias, and colocated-schema
  conventions. Shared client/server contracts use exported Zod schemas and inferred
  types.
- Keep client and server error layers separate, use structured errors, and preserve
  the original cause when translating failures. See [`docs/contributors/error-handling.md`](docs/contributors/error-handling.md).
- Treat exported constants, schemas, RPC shapes, streaming, cancellation, and model
  lifecycle behavior as public contracts. Update contract generation and focused
  tests when changing them.
- Treat `qvac-sdk serve` and `qvac-sdk configure` as first-class SDK products. A
  user-facing inference capability must include matching `@qvac/sdk-tools` support in the same
  PR, or the PR must explicitly explain why it is library-only. Native-addon PRs
  remain native; apply this requirement in the follow-up SDK exposure PR.
- Public schema keys are camelCase; see
  [`../inference/AGENTS.md`](../inference/AGENTS.md). Deprecated spellings reach
  the generated clients through `contract/legacy-keys.json`, so regenerate the
  contract and the clients when the legacy-key map changes.
- For public constants consumed outside JavaScript, follow
  [`contract/README.md`](contract/README.md); an `index.ts` export alone is not
  sufficient.
- When runtime behavior changes, update the owning package documentation in place.
  Do not append corrections while leaving obsolete descriptions active.
- Keep `README.md` to the overview, installation, quickstart, and links. It is the
  npm package page. Do not add feature documentation or release highlights to it,
  and do not mirror the documentation website in package markdown. User-facing
  documentation belongs on the website (`docs/website`), release changes in the
  changelog, and contributor workflow in `CONTRIBUTING.md`.
- The browser runtime has its own client transport and worker: the `#rpc`
  browser client (`src/client/rpc/browser-rpc-client.ts`), `src/worker/browser.ts`,
  the file-mount API (`mountBrowserFile`/`mountBrowserFiles`) and the examples in
  `examples/browser/`. Changes to request framing, errors, cancellation or
  shutdown also need a focused browser test (`test/browser-*.test.ts`). For the
  engine's browser replacements, see [`../inference/AGENTS.md`](../inference/AGENTS.md).
- Inspect `package.json` and run the narrowest relevant format, lint, type, unit,
  integration, and contract checks before handoff.
