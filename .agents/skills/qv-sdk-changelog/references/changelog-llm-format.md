# Generate Human-Readable Changelog (CHANGELOG_LLM.md)

Guide for transforming raw changelog files into a polished, human-readable release document.

## Step 1: Identify Version

If not specified, check the current version from `package.json` or ask the user.

## Step 2: Read Source Files

Read all files from `{PACKAGE_ROOT}/changelog/{VERSION}/`:
- `CHANGELOG.md` - Main changelog entries
- `breaking.md` - Breaking changes with migration guides
- `api.md` - API changes with code examples
- `models.md` - Model additions/removals with constant names

## Step 3: Generate CHANGELOG_LLM.md

Create `{PACKAGE_ROOT}/changelog/{VERSION}/CHANGELOG_LLM.md` with these guidelines.

> **Downstream rendering:** this file is the body of the version's GitHub
> release, which is where readers land — the documentation site's sidebar links
> each line straight at it. Multiple SDK pod packages contribute sibling
> sections to the same release, so prose should stand on its own without
> assuming surrounding category context.


### Format Requirements

1. **Title**: `# QVAC <Package> v{VERSION} Release Notes` — this package, not always SDK.

2. **NPM Link**: `📦 **NPM:** https://www.npmjs.com/package/@qvac/<pkg>/v/{VERSION}` right after the title. This is the **only** place an emoji is allowed in the document (see the no-emoji rule below).

3. **Introduction**: Write a brief 2-3 sentence summary of what this release brings

4. **Sections**: Transform each section into narrative prose:
   - **Breaking Changes**: Lead with impact, explain what changed and why, provide clear migration steps with before/after code
   - **New APIs**: Describe what's possible now, show practical usage examples
   - **Features**: Explain benefits in user terms, not just what was added
   - **Bug Fixes**: Describe what was broken and how it's fixed
   - **Model Changes**: List added/removed models with their constant names, grouped by type (LLM, embedding, whisper, etc.)
   - **Other sections**: Summarize briefly
   - **Client subsections** (`@qvac/sdk` only): changes to the Python, Kotlin or Swift client sit under a `### Python client` / `### Kotlin client` / `### Swift client` heading inside Breaking Changes or New APIs, with the example in that language

5. **Style Guidelines**:
   - Use complete sentences, not bullet fragments
   - Lead with benefits/impact
   - Group related changes together
   - Add context where helpful (why this matters), without widening a claim past what the code does
   - Keep code examples clean and commented
   - Remove internal jargon, make it accessible
   - **Do NOT include PR links or references to the original CHANGELOG.md** — this is a standalone document
   - **Skip entries with no informational value** — generic entries like "Updated models" or "Bumped dependencies" without specific details should be omitted
   - **No emoji anywhere except the `📦 **NPM:**` line.** Section headings MUST be plain text — write `## Breaking Changes`, `## New APIs`, `## Bug Fixes`, never `## 💥 Breaking Changes`, `## 🔌 New APIs`, `## 🐞 Bug Fixes`. The docs site inlines this file verbatim, so any emoji prefix leaks straight into the public section headers and breaks consistency with the latest release. Do not add decorative emoji to prose or bullets either.

### Example Transformation

**Original (CHANGELOG.md):**
```markdown
- Replace setConfig client API with config file. (see PR [#269](...)) - See [breaking changes](./breaking.md)
```

**Transformed (CHANGELOG_LLM.md):**
```markdown
### Configuration is Now File-Based

The SDK now uses a config file instead of the `setConfig()` API. This means simpler initialization—just create a `qvac.config.json` in your project root and the SDK handles the rest.

**Before:**
```typescript
import { setConfig, loadModel } from "@qvac/sdk";

await setConfig({ cacheDirectory: "/custom/cache/path" });
await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0, modelType: "llama" });
```

**After:**
```json
// qvac.config.json
{ "cacheDirectory": "/custom/cache/path" }
```

```typescript
import { loadModel } from "@qvac/sdk";

// Config loads automatically!
await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0, modelType: "llama" });
```
```

## Step 4: Output Location

Save the file to: `{PACKAGE_ROOT}/changelog/{VERSION}/CHANGELOG_LLM.md`
