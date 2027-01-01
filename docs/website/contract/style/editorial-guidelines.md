# Editorial guidelines

How to write the documentation of a package. These rules are the target. Many pages were written before them, so a page that differs is not a rule: when a page and this file disagree, follow this file in the text you write.

What a page must have is not here:

- which fields and rules every page has: [page.yaml](../page.yaml);
- which sections each type of page has, and their order: [page-types/](../page-types/);
- the limit of size of a section: [section.yaml](../section.yaml).

`npm run docs:contract`, from `docs/website/`, checks these three. This file has what a script cannot check.

Page paths below are relative to the documentation root of the SDK, `packages/sdk/docs/users/`. URLs are written as the website serves them, without a version.

## Style

- **Write for an agent first.** An agent reads one section, often without the rest of the page. Make each section complete: name the subject, state the condition, and link what it depends on. This also serves a person who arrives from a search.
- **Use plain English.** Short sentences, common words, active voice. Many readers have English as a second language.
- **One idea per sentence.** If a sentence needs a second comma to hold together, split it.
- **One term per concept.** Choose one name for a thing and repeat it. A synonym reads as a second thing.
- **State facts.** No praise, no promises, and no words such as "simply", "just" or "powerful".

## Language and terminology

- Write in English only.
- Call the reader a **user**, never a "consumer". In an SDK context, "consumer" means other software. Use `user`, `users`, `user-facing`.
- Address the user in the second person ("you control the session identity") or use the bare imperative ("Load any supported model"). Both are current.
- Use the present tense for behaviour. Describe what the code does, not what it will do.
- Write headings in sentence case: `## Text generation`, `### Concurrent completions`. Product and command names keep their own casing: `` ### `qvac sdk serve` ``, `## HTTP server`, `## RAG`.

## Pages and sections

The sections of each type of page are in [page-types/](../page-types/). These decisions need judgement:

- **When a section deserves a page of its own.** Split it when a reader looks for it by itself, and it makes sense without the rest of the page. Being long is a reason to look, not a reason to split: first try to shorten it.
- **No page only links to others.** Every page answers something itself. A list of links belongs in the sidebar, or in a section of a page that has content.
- **Free sections come after the Quickstart or the Example.** A free section is one that the page type does not list. The reader first sees the shortest path to a result, and then the details.
- **Omit what has no evidence in the source.** A missing optional section is invisible. An invented one is wrong.

Use `## Example` for exactly one example. Use `## Examples`, with one `###` subsection for each, when there are several.

The `title` of a page about a capability follows the capability's own name (`Text generation`, `Text-to-Speech`).

The `icon` is a Lucide export name, and it draws the entry of the page in the sidebar. The icon of a capability must match the one of its card in the Ecosystem overview.

## Pages of AI capabilities

These patterns are for the pages in `ai-capabilities/`. Other pages do not need them.

### `## Overview`

Open by naming the inference engine and linking its package. Then state the `modelType`. Then state the input and output shapes.

> Text generation uses [`qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp) as inference engine. Load any supported model using `modelType: "llm"`.

> Image classification uses a **GGML** inference engine ([`@qvac/classification-ggml`](https://github.com/tetherto/qvac/tree/main/packages/classification-ggml)). Load a model using `modelType: "classification"`.

### `## Functions`

Write an ordered list of the call sequence. Link each item to its API summary anchor. Close with the fixed line.

```mdx
Use the following sequence of function calls:
1. [`loadModel()`](/sdk/reference/api#loadmodel)
2. [`completion()`](/sdk/reference/api#completion)
3. [`unloadModel()`](/sdk/reference/api#unloadmodel)

For how to use each function, see [SDK — API reference](/sdk/reference/api/).
```

Copy the closing line verbatim.

An item can have a note after a dash:

```mdx
1. [`loadModel()`](/sdk/reference/api#loadmodel) — load with `modelConfig.parallel >= 2`.
```

Build the anchor by lowercasing the symbol name and stripping the parentheses: `assessModelFit()` becomes `/sdk/reference/api#assessmodelfit`.

Take the symbol from `packages/sdk/src/client/api/index.ts`, not from the filename. The barrel is the authority, and `completion-stream.ts` exports `completion`.

**Always link a symbol to its API anchor when one exists.** The skill `qv-docs-update` finds the pages that a change affects through these links. Do not write these two shapes:

```mdx
[`getLogger()`](/sdk/reference/api)                                  {/* no anchor */}
[`batchCompletion()`](/sdk/ai-capabilities/batch-processing)          {/* points at a page, not the anchor */}
```

### `## Models`

Write either prose plus a `-` bullet list of cross-references, or a `-` list of families and their file layouts.

> You can load any [`llama.cpp`](https://github.com/ggml-org/llama.cpp)-compatible text-generation/chat model. Model file format: `*.gguf`.

> Supported model families and their file layouts:
>
> - **MobileNetV3-Small**: single all-in-one `*.gguf` file — the base model or any fine-tune of the same architecture (converted to GGUF).

Close the section with a pointer to the model constants:

```mdx
For models available as constants, see [SDK — Models](/sdk#models).
```

### `## Features`

Write a bullet list, one entry per control or capability, short prose. Open each bullet with a short label, then a colon.

```mdx
* Event stream: `completion()` exposes a single ordered `events` async iterable plus an aggregated `final` promise.
* KV cache: cache and reuse the model's key/value attention state to speed up follow-up turns in long conversations.
```

A new essential parameter on a documented function usually belongs here.

## Code examples

Never inline a full example. Always reference the file with `file=<rootDir>/…` inside `<Tabs>` / `<Tab>` / `<WrapCode>`. The nesting and the blank lines are exact.

````mdx
<Tabs>
<Tab value="js" label="JavaScript" default>
<WrapCode>

```js file=<rootDir>/packages/sdk/dist/examples/completion-events.js title="completion-events.js" lineNumbers
```
</WrapCode>
</Tab>

<Tab value="ts" label="TypeScript">
<WrapCode>

```ts file=<rootDir>/packages/sdk/examples/completion-events.ts title="completion-events.ts" lineNumbers
```
</WrapCode>
</Tab>

<Tab value="python" label="Python">
<WrapCode>

```python file=<rootDir>/packages/sdk-python/examples/completion_events.py title="completion_events.py" lineNumbers
```
</WrapCode>
</Tab>
</Tabs>
````

Rules that follow from that shape:

- Order the tabs `js` → `ts` → `python`, always. `js` carries `default`. If a capability has only a Python example, then that single tab takes `default`.
- Add the Python tab per example, not per page. Add the tab where the `.py` file exists. Never add an empty tab for symmetry.
- Use the right path per language. The difference is not cosmetic:
  - `js` → `packages/sdk/dist/examples/<name>.js`, the build output of the `.ts`
  - `ts` → `packages/sdk/examples/<name>.ts`
  - `python` → `packages/sdk-python/examples/<name>.py`
- Leave the fence body empty. The MDX pipeline injects the file contents.
- Keep `lineNumbers` on every file-referenced block.
- Treat `title=` as editorial. It need not match the filename: `text-generation.mdx` references `tools/llamacpp-native-tools.ts` with `title="completion-tool-call.ts"`. When adding a tab to an existing `<Tabs>`, keep the title consistent with the sibling tabs.

`<Tabs>` is the pattern for runnable scripts, not a universal wrapper. `configuration/index.mdx` shows its schema with `<WrapCode>` and a single JSON fence, because there is one language and nothing to switch between.

Inline snippets are permitted where a whole runnable file would be noise: a call-shape illustration, a `loadModel({…})` recipe inside `## Models`, an event-loop pattern, a shell one-liner in the CLI line's `index.mdx`, and a sample of log output in a bare fence. The `kvCache` block is the model to follow:

````mdx
```js
completion({
  modelId,
  history,
  stream: true,
  kvCache: "user-123-session-a",
});
```
````

## The sentence before an example

Write exactly one introductory sentence, in the shape "The following script …".

> The following script shows how to handle each event type and read the aggregated result:

> The following script enables `kvCache: true` to speed up follow-up turns, and then compares it with `kvCache: false` on the same history:

> The following script loads a `parallel: 4` model, fires four completions at once, and then cancels one of two long runs to show its peer keeps decoding:

> The following script classifies a JPEG image using the registry MobileNetV3-Small model:

The sentence states what the script does, concretely, naming the parameters and values it demonstrates. It does not explain why the reader would want that.

Take that sentence from the example file's own top-of-file comment, so that the description and the script do not drift apart. End it with a colon.

When adding a Python tab to an existing `<Tabs>`, do not duplicate the introductory sentence. It already describes the example for every tab.

## Callouts

Use `<Callout type="…">` for caveats and asides, never for primary content.

| type | Used for |
| --- | --- |
| `info` | a caveat, a default-model disclosure, an API-preference note, the "Python example not yet published" disclosure |
| `success` | the footer tip, and occasional helper tips |
| `warn` | a hazard: hardware requirements, mutually exclusive parameters |

A page of a capability ends with this tip, verbatim:

```mdx
<Callout type="success">
**Tip:** all examples throughout this documentation are self-contained and runnable. For instructions on how to run them, see the [JS/TS quickstart](/sdk/js-ts-sdk#quickstart) or the [Python quickstart](/sdk/python-sdk#quickstart).
</Callout>
```

If a capability has no Python example, then declare it with this callout, verbatim, instead of staying silent.

```mdx
<Callout type="info">
The Python client supports this capability through the same worker. A dedicated Python example is not yet published — see the [Python SDK](/sdk/python-sdk) for the API surface.
</Callout>
```

## Cross-linking

Link, do not duplicate. When another page covers the topic, link it. Use these shapes:

```mdx
see [Multimodal](/sdk/ai-capabilities/multimodal)
see [Sharded models](/sdk/models/sharded-models)
see [Concurrent completions](#concurrent-completions)              {/* same-page anchor */}
[`deleteCache({ kvCacheKey })`](/sdk/reference/api#deletecache)     {/* symbol -> API summary */}
[a customized GGML backend](https://github.com/tetherto/qvac/tree/main/packages/classification-ggml)
```

Write a symbol reference in prose as inline code, linked to its API summary anchor.
