## Context

Inkeep backs three surfaces on this static site, all called from the browser with a public API key:

- **Search:** `components/inkeep-search.tsx`, mounted as Fumadocs' `SearchDialog` in `app/provider.tsx`.
- **Ask AI chat:**
  - `components/ask-ai/`: a custom shell on Inkeep's SDK, with `AskAIProvider` at the root layout and `AskAIShell` in the `(docs)` layout.
  - The navbar search triggers are Ask AI toggles.
  - `page-actions.tsx` opens the assistant from every page.
  - `global.css` reserves space for the panel.
  - `components/ask-ai-legacy/` holds the old Inkeep modal, unmounted.
- **MCP server:** hosted by Inkeep and advertised in three places:
  - the For AI menu (`lib/for-ai-menu.ts`, `components/for-ai-menu.tsx`);
  - `public/.well-known/mcp/server-card.json`;
  - *Docs for AI agents*.

Search and the assistant are scoped to the reader's documentation line in two halves:

- every page publishes `inkeep:*` meta tags (`page-attributes.ts`) for Inkeep's crawler;
- every request sends an attribute filter built by `retrieval-filter.ts` from the reader's pathname.

The site once had Fumadocs' static search: `app/api/search/route.ts` with `createFromSource(source).staticGET`. It was removed in #6062 as dead code, and it cost about 29 MB of build output, because it indexed the full text of every page of every line. The dialog that queried it, `components/search-dialog.tsx`, is still in the tree, unused.

The installed `fumadocs-core` (16.14) supports static search with tags:

- the server's `createFromSource` accepts a per-page `tag`;
- the client's static Orama search filters with `tags: { containsAll: [tag] }`.

## Goals / Non-Goals

**Goals:**

- No Inkeep code, dependency, key, meta tag, or advertised endpoint remains in the site.
- Search works with no third party and no server:
  - built at build time;
  - served as a static file;
  - queried in the browser.
- Search keeps the line scoping `versioned-search` already requires.
- The search index stays small enough not to regress the build-size work of #6062.
- Layout returns to Fumadocs' own navbar search with no leftover space or hotkeys from the assistant.

**Non-Goals:**

- Full-text or semantic search. A query matches titles, descriptions, and headings and returns pages, which is enough for a reader looking for a page.
- A search surface for agents. Agents are served by `llms.txt`, the corpora, and the Markdown twins (`versioned-agent-artifacts`). The exported index is a public file, but its format is Orama's internal one and is not offered as an interface.
- Replacing the assistant or the MCP server with anything.
- Ending the Inkeep subscription or deleting the key from the build environment. Both happen outside the repository.

## Decisions

### Scope is a page tag, asked for by the reader's scope key

Fumadocs' tag filter is `containsAll`: a result must carry every tag the query names. It cannot express the current "this line, or any unversioned collection, or another collection's current line" as a disjunction. So the relationship is inverted:

- A **scope key** names where a reader can stand:
  - `site` when outside any line: Ecosystem, Resources, the root;
  - `<collection>@<version>` inside a line, for every published line of every versioned collection.
  - A reader on a preview line uses the current line's key, as the filter does today, because previews are never indexed.
- Every indexed page carries, as its tags, **every scope key from which it may be found**. Membership is computed at build time from `allowedLines`, which stays the single definition of what a reader may reach:
  - an unversioned page carries every key;
  - a current-line page carries `site`, its own line's key, and every key of every other collection;
  - an older-line page carries only its own line's key.
- The dialog sends one tag: the reader's scope key, derived from the pathname.

This preserves the semantics `versioned-search` already states:

- the reader's own line;
- unversioned collections;
- other collections at their current line;
- no other line of the reader's collection;
- older lines not retrieved from outside any line.

The scope moves from request-time filtering at a provider to build-time tagging. Each page's tag list is bounded by the number of published lines, under ten today.

**Alternatives considered:**

- One index file per scope key. It duplicates every unversioned and current page once per key and multiplies the build output this change is trying to keep small.
- Client-side filtering after an unfiltered search. It ranks across all lines first and then truncates, so in-scope results can be lost behind out-of-scope ones. That is the failure the existing spec rules out by requiring enforcement by retrieval.

### Index titles, descriptions, and headings; not body text

`createFromSource` is given a `buildIndex` that emits:

- the page's title and description;
- `structuredData` reduced to headings, with an empty content list.

This avoids the full-text index's cost while matching what a keyword search for a page needs. A build check asserts the exported index stays under a declared byte budget, so a later change that re-adds body text fails visibly rather than silently.

The index is published at `/search.json` (`app/search.json/route.ts`), not at Fumadocs' default `/api/search`, so a static host serves it as JSON by its extension. Results are ranked by relevance and never sorted by a property, so the search database is created with sorting disabled. Disabling it drops the per-property sort tables, about a fifth of the exported file.

**Alternative considered:** full text, which is the Fumadocs default. It is rejected for size: about 29 MB measured, and growing with every line cut.

### Reuse the existing static dialog and Fumadocs' own search triggers

`components/search-dialog.tsx` already wraps `useDocsSearch({ type: 'static' })` in Fumadocs' dialog. It gains:

- the reader's scope tag;
- the existing `lineLabelOf` label for results from an older line, which `versioned-search` requires.

The `(docs)` layout drops its custom `searchTrigger` so Fumadocs renders its own search buttons and `Cmd/Ctrl+K`.

### Remove, do not disable

The chat, the legacy modal, and the Inkeep search component are deleted, not commented out or kept unmounted. The meta tags and the request filter go with them. `retrieval-filter.ts` keeps `allowedLines` and `lineLabelOf`, gains the scope-key and tag functions, and loses the Inkeep filter shape.

The removal is permanent: the provider's endpoints stop working when the contract ends, so nothing kept behind a switch could be switched back on.

### The For AI menu keeps its other entries

The menu drops "Connect the MCP server". With that entry gone:

- no entry copies instead of navigating, so the copy component and its custom child in the layout go;
- the menu becomes the three link entries: resolver index, full corpus, agent page.

The gates keep their structure:

- the declaration test asserts three entries in order;
- the navbar check still finds the trigger on built pages.

## Risks / Trade-offs

- [The index grows past the budget as lines are cut] → The size check fails the build and names the size. The budget is set from the measured size with headroom, and raising it is an explicit, reviewed edit.
- [Heading-only search misses pages whose match is only in body text] → Accepted for now: this is the "simple" search the change asks for. The index shape is one function, so adding a body excerpt later is a local change.
- [Tags drift from the scoping rules] → Tags are computed from `allowedLines`, the same function the tests already hold. The scope tests move from asserting the filter object to asserting each page kind's tag membership.
- [External configurations still point at the Inkeep MCP endpoint] → They break when the contract ends, regardless of this change. Removing the server card and the docs section stops new readers from adopting it.
- [Inkeep is shut down before this deploys] → Search and chat would error in production. The contract end date is known, so the change must deploy before it.

## Migration Plan

1. Land the change in groups, each building cleanly:
   - remove the chat;
   - remove the MCP surface;
   - replace search;
   - remove the remaining Inkeep plumbing and the dependency.
2. Deploy before the Inkeep contract ends.
3. After deploy, delete the Inkeep API key from the build environment and let the subscription lapse.
4. Rollback is a revert of the merge, and works only while the Inkeep contract is still active.

## Open Questions

- None. The byte budget is 3,000,000. The heading-only index across every published line measured 2.1 MB, about 270 KB gzipped, against about 29 MB for the full-text index.
