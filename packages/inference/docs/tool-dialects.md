# Tool-call dialects

Each LLM family writes tool calls, and often its reasoning, in its own markup:
Hermes `<tool_call>` JSON, Harmony channels, DeepSeek DSML, Inkling content
blocks, GLM key/value pairs, LFM2 Pythonic lists. The engine parses a completion with one dialect,
chosen when the model loads.

## How a model gets its dialect

`resolveToolDialectMatch` (`src/utils/tools/dialect.ts`) tries, in order:

1. The registry name and file name, against `matchToolDialectFromName`.
2. The GGUF `general.architecture` from the first 1 MiB of the file, in
   `ARCHITECTURE_DIALECTS`.
3. `"hermes"`. For the architectures in `DEFAULT_DIALECT_ARCHITECTURES`, whose
   templates write Hermes calls or Llama 3.x's bare `{"name", "parameters"}`
   JSON, this is checked; for any other it is a guess (`source: 'unknown'`).
   `llama` is in the list, so a Mistral model on it, whose `[TOOL_CALLS]` no
   dialect parses, is not flagged by the CI check or the load warning below.

A wrong guess fails silently: the calls stay in the text. Loading such a model
with `tools: true` logs a warning, and `completion({ toolDialect })` overrides
detection. The tables are in `src/utils/tools/dialect-match.ts`, which has only
type imports so the CI check runs it without a build.

## Markup inside an argument

An argument can hold text from a file or a web page, call markup included. Text in
a quoted string must never close the call or run as another one, so nothing may
search a reply for a marker without skipping strings first.
`src/utils/tools/frame-scan.ts` does that for the parsers and the streaming
normalizer alike:

- A frame ends at the first close marker outside its strings, or at a new `<tool_call>`.
- A frame cut off inside a string holds no call, and is not searched for one.
- A frame whose quotes do not balance runs on past its close marker. It is reported as
  an error with everything after it, and none of that is searched either.
- A call written without a frame is followed by `src/utils/tools/text-calls.ts`. Only an
  object with an arguments key, or one that names a declared tool, hides the markup in
  its strings: a stray quote in any other text must not hide the call after it.
- A pythonic or Inkling opener that prose only names is not a call. It is one once a
  string is written as an argument (`callStringsStart`), and then no opener restarts it.

Qwen XML, GLM and DSML write string values unescaped, and Gemma 4 has no escape for
`<|"|>`. Text with the right markers can end a call there. A named `toolChoice`
still limits what such text can call (`src/utils/tools/tool-choice.ts`).

`test/tool-call-injection.test.ts` runs every quoted format against the same
payloads, cut-offs and a seeded fuzz. A new dialect adds its entry to `FORMATS`.

## The CI check

`.github/workflows/tool-dialects.yml` runs
`.github/scripts/check-tool-dialects.mjs` on pull requests that change
`packages/registry-server/data/models.prod.json` or the model constants. It
reads the GGUF header of each completion model they add over HTTP Range
requests, and resolves the dialect with the engine's tables. A change to
`@qvac/llm-llamacpp` in inference or the SDK, or to `dialect-match.ts`, also
checks every constant; a warning the base branch already has is then a notice,
so the check goes red only for what the pull request adds.

The check goes red when:

- the architecture is unknown and the chat template defines tool calling (the
  report lists the template's tool tags);
- only the name selects a dialect, so a renamed copy would get `"hermes"`;
- the name and the architecture select different dialects;
- `general.architecture` lies past the first 1 MiB, where the engine stops;
- the header cannot be read.

Unknown architectures without tool calling are notices, and so are files
outside Hugging Face whose name matches no family, unless the pull request adds
them; projectors and drafters are skipped. The
check is advisory: qvac-merge-guard does not read it. `--all`, or a manual run
of the workflow, checks every registry LLM and constant.

## Adding a model family

1. Read the chat template and decide whether an existing parser reads its format.
2. If one does, map the architecture in `ARCHITECTURE_DIALECTS`, or list it in
   `DEFAULT_DIALECT_ARCHITECTURES` for `"hermes"`. If none does, add a dialect: a
   parser in `src/utils/tools/parsers/`, framing in
   `src/utils/completion-normalizer.ts` (set `strings` when its arguments are
   quoted) and a name pattern.
3. Check the real model locally, with an `@qvac/llm-llamacpp` that keeps the
   family's special tokens:

   ```sh
   npm run build
   bare scripts/record-tool-output.js /path/to/model.gguf
   ```

   It checks detection from the architecture alone, one and two parallel calls,
   no markup in content or reasoning, reasoning split from the answer, and a
   second turn on the cached answer.

4. Append the entry it prints to `test/fixtures/recorded-tool-output.ts`.
   `test/recorded-tool-output.test.ts` replays it through the parser and the
   streaming normalizer on every CI run. A small model also gets an end-to-end
   case in `packages/sdk-e2e/catalog/tools-tests.ts`.

Repeat steps 3 and 4 when a heavy dialect's parser changes, or when an addon bump
changes how special tokens are decoded.
