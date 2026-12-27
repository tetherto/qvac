## 1. Remove the Ask AI chat

- [x] 1.1 Remove `AskAIProvider` and its comment from `src/app/layout.tsx`, and the safe-area comment that only served the Ask AI shell
- [x] 1.2 Remove `AskAIShell`, the commented-out `AskAITextSelection`, and the `AskAISearchToggleLarge`/`AskAISearchToggleSmall` `searchTrigger` override from `src/app/(docs)/layout.tsx`, so Fumadocs renders its own search triggers
- [x] 1.3 Remove the "Ask our AI assistant" button and menu item, and the `useAskAI` import, from `src/components/page-actions.tsx`; keep Copy page and the open-in-ChatGPT/Claude entries, and restyle the remaining control so it no longer renders as half of a split button
- [x] 1.4 Remove the commented-out `AskAICodeBlock` import from `src/mdx-components.tsx`
- [x] 1.5 Remove the `--qvac-askai-*` variables and every rule that uses them from `src/app/global.css`
- [x] 1.6 Delete `src/components/ask-ai/` and `src/components/ask-ai-legacy/`
- [x] 1.7 Switch `src/components/inkeep-search.tsx` to Inkeep's search-only modal (`InkeepModalSearch`) and drop its chat hand-off, so the search that stays until group 3 no longer depends on the chat
- [x] 1.8 Confirm no reference to `ask-ai`, `AskAI`, `useAskAI`, or `?assistant=` remains under `src/`, `scripts/`, or `tests/`; run `npm test` and a type check

## 2. Remove the MCP server surface

- [x] 2.1 Remove `MCP_SERVER_URL` and the "Connect the MCP server" entry from `src/lib/for-ai-menu.ts`, and update its doc comment to the three link entries
- [x] 2.2 Remove the copy-to-clipboard entry (`ConnectMcpServer`) from `src/components/for-ai-menu.tsx` and its custom child in `src/app/(docs)/layout.tsx`; delete the component file if nothing else remains in it
- [x] 2.3 Update `tests/for-ai-menu.test.ts` to assert three entries in order, each carrying a URL, and the page entry matching `AGENT_DOCS_URL`
- [x] 2.4 Delete `public/.well-known/mcp/server-card.json`, and the `.well-known/mcp/` folder if it is left empty
- [x] 2.5 Edit `content/docs/resources/docs-for-ai-agents.mdx`: remove the Ask AI chat and MCP server items from the Overview, delete the "Ask AI chat" and "MCP server" sections, and remove any other sentence that mentions them
- [x] 2.6 Confirm `scripts/check-navbar-links.ts` makes no assertion on the MCP entry; run `npm test`

## 3. Replace Inkeep search with a static index

- [x] 3.1 In `src/lib/retrieval-filter.ts`, add the scope-key functions: the reader's scope key from a pathname (`site`, or `<collection>@<version>`, with a preview line mapped to the current line), every scope key the site publishes, and the scope keys a page may be found from, computed from `allowedLines`; remove `retrievalFilter` and its Inkeep filter types; keep `allowedLines` and `lineLabelOf`
- [x] 3.2 Add `src/app/search.json/route.ts` exporting `staticGET` from `createFromSource(source, { buildIndex, sort: { enabled: false } })`, where each page is indexed with its title, description, and headings only (no body text) and tagged with its scope keys
- [x] 3.3 Point `src/app/provider.tsx` at `src/components/search-dialog.tsx` instead of `inkeep-search`
- [x] 3.4 In `src/components/search-dialog.tsx`, pass the reader's scope key as the search tag and label results from an older line with `lineLabelOf`
- [x] 3.5 Delete `src/components/inkeep-search.tsx`
- [x] 3.6 Rewrite `tests/retrieval-filter.test.ts` to assert scope membership: an unversioned page is found from every scope; a current-line page is found from `site`, its own line, and every other collection's lines; an older-line page only from its own line; a preview reader maps to the current line's key
- [x] 3.7 Add `scripts/check-search-index.ts`, wired into `build`, that reads the exported index, fails when it exceeds the declared byte budget, reports the measured size and the budget, and finds no body text from sampled Markdown twins; set the budget from the measured size with headroom
- [x] 3.8 Build the site and verify search in the browser: a query from an SDK older-line page returns only that line, unversioned pages, and other collections' current lines; a query from Resources returns no older line; no request leaves the site's own origin

## 4. Remove the remaining Inkeep plumbing

- [x] 4.1 Remove `inkeepMetaTags` from `src/lib/page-attributes.ts` and its use in `src/app/(docs)/[[...slug]]/page.tsx`; update the module's doc comments
- [x] 4.2 Update `scripts/check-artifacts.ts` so it no longer reads the `inkeep:` meta tags; keep whatever it asserts about the Markdown front matter
- [x] 4.3 Remove `@inkeep/cxkit-react` from `package.json` and regenerate `package-lock.json` in the same commit
- [x] 4.4 Remove `NEXT_PUBLIC_INKEEP_API_KEY` and its comment from `.env.example`
- [x] 4.5 Confirm `git grep -i inkeep` under `docs/website` returns only archived OpenSpec changes; run `npm test` and the full `npm run build`
- [x] 4.6 Remove the `scripts/code-quality/accepted-baseline.json` entries for the files this change deletes (the Ask AI components and `inkeep-search.tsx`), as other removals have

## 5. Close out

- [x] 5.1 Run `openspec validate remove-inkeep` and fix any finding
- [x] 5.2 Note for the PR description: after merge, delete the Inkeep API key from the build environment and let the subscription lapse
