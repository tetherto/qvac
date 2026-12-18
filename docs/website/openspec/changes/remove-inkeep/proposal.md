## Why

Inkeep, a third-party provider, serves three AI features on this site: Search, the Ask AI chat, and an MCP server. Its contract ends and will not be renewed. Once it ends, all three stop working, so the site has to stop offering them first.

The decision rests on how the docs are used and on a direct test:

- Readers increasingly reach the docs through a coding agent. The agent holds the project's context, which a chat widget never has.
- Agents are better served by what the site already publishes: `llms.txt`, the corpora, and the Markdown twin of every page.
- The MCP server answered version-sensitive questions from the wrong documentation line. Neither of its tools can be scoped to a line.

Search is the one feature readers still need, and it does not need a third party. It returns to a static index that the site builds itself.

## What Changes

- **BREAKING** Remove the Ask AI chat entirely:
  - the assistant shell and its provider;
  - the navbar button, the `Cmd/Ctrl+I` hotkey, and the `?assistant=` deep link;
  - the per-page "Ask our AI assistant" action;
  - the layout space reserved for the panel;
  - the legacy Inkeep modal kept unmounted under `ask-ai-legacy`.
- **BREAKING** Stop advertising the Inkeep MCP server:
  - the **For AI** menu drops its "Connect the MCP server" entry;
  - `/.well-known/mcp/server-card.json` is deleted;
  - *Docs for AI agents* loses its MCP and Ask AI sections.
- Replace Inkeep search with Fumadocs' static search:
  - an index built at build time and exported as a static file;
  - queried in the browser, with no server and no third party.
- Keep search scoped to the reader's documentation line. Each indexed page records the scopes it can be found from, and the search dialog asks for the reader's scope. The `inkeep:*` meta tags and the request-time attribute filter go away.
- Keep the index small. Index titles, descriptions, and headings only, not full page text: the full-text index that was removed earlier added about 29 MB of build output. A build check enforces a size budget.
- Remove `@inkeep/cxkit-react` and the `NEXT_PUBLIC_INKEEP_API_KEY` variable.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `versioned-search`:
  - search is served from a build-time static index;
  - the line scoping is enforced by the index's tags instead of an attribute filter sent to a provider;
  - the assistant's scoping requirement and the programmatic-query requirement are removed, because the assistant and the MCP server are gone;
  - the index carries a size budget.
- `agent-entry-points`:
  - the For AI menu loses the MCP entry and no longer sits beside an assistant;
  - the "copy, not open" MCP requirement is removed;
  - the menu's gate stops asserting an MCP entry.
- `collection-navigation`: the navbar scenario stops listing the AI assistant among the navbar's items.

## Impact

- **Layouts and providers:**
  - `src/app/layout.tsx` (drops `AskAIProvider`);
  - `src/app/(docs)/layout.tsx` (drops `AskAIShell` and the Ask AI search triggers);
  - `src/app/provider.tsx` (drops the Inkeep `SearchDialog`).
- **Components:**
  - `src/components/ask-ai/` and `src/components/ask-ai-legacy/` are deleted;
  - `src/components/inkeep-search.tsx` is deleted;
  - `src/components/search-dialog.tsx` is reused;
  - `src/components/page-actions.tsx` and `src/components/for-ai-menu.tsx` are edited;
  - `src/mdx-components.tsx` loses its commented-out Ask AI code block.
- **Libraries:**
  - `src/lib/for-ai-menu.ts` (drops `MCP_SERVER_URL` and the MCP entry);
  - `src/lib/retrieval-filter.ts` becomes the source of index scopes;
  - `src/lib/page-attributes.ts` (drops `inkeepMetaTags`);
  - `src/app/(docs)/[[...slug]]/page.tsx` stops emitting the `inkeep:` meta tags.
- **New route:** `src/app/search.json/route.ts` publishes the static index at `/search.json`.
- **New check:** `scripts/check-search-index.ts`, run by `build`, holds the index to its size budget and to carrying no body text.
- **Styles:** `src/app/global.css` (drops the `--qvac-askai-*` variables).
- **Content:** `content/docs/resources/docs-for-ai-agents.mdx`.
- **Public:** `public/.well-known/mcp/server-card.json` is deleted.
- **Tests and checks:**
  - `tests/retrieval-filter.test.ts` and `tests/for-ai-menu.test.ts`;
  - `scripts/check-artifacts.ts` stops reading the `inkeep:` meta tags;
  - `scripts/check-navbar-links.ts`;
  - a new check for the index's size.
- **Dependencies and environment:**
  - `package.json` and `package-lock.json` drop `@inkeep/cxkit-react`;
  - `.env.example` drops `NEXT_PUBLIC_INKEEP_API_KEY`.
- **Outside the repo:** delete the Inkeep API key from wherever the build environment sets it, and let the subscription lapse.
