#!/usr/bin/env python3.12
"""MOCK: generate the Packages catalog and one dummy line set per package.

Reads each package's package.json, README and public types (.d.ts, or the
src/index.ts exports) and writes:

- versions/mock/catalog.json — every catalog row (products and platform)
- content/docs/packages/index.mdx — the catalog page
- content/docs/packages/<name>/<vX.Y>/... — index, use case, API reference

Throwaway: the mock is discarded after the presentation.
"""
import json
import re
import shutil
from pathlib import Path

WEBSITE = Path(__file__).resolve().parent.parent
MONOREPO = WEBSITE.parent.parent
PACKAGES = MONOREPO / "packages"
CONTENT = WEBSITE / "content" / "docs" / "packages"

# Products: catalog rows departing to their own collection.
PRODUCTS = [
    ("sdk", "@qvac/sdk", "npm", "/sdk", "Local AI inference SDK: LLMs, speech, vision, translation, and more, on every device."),
    ("sdk-python", "qvac", "PyPI", "/sdk", "Python client of the SDK."),
    ("sdk-kotlin", "io.tether.qvac:sdk", "Maven", "/sdk", "Kotlin client of the SDK, for Android and the JVM."),
    ("cli", "@qvac/cli", "npm", "/cli", "Command-line interface: OpenAI-compatible server, bundling, and diagnostics."),
    ("rag", "@qvac/rag", "npm", "/rag", "Embedded ingestion and retrieval for QVAC applications."),
    ("compose", "@qvac/compose", "npm", "/compose", "Compose agents, harnesses, and peers into one system."),
    ("agents", "@qvac/agents", "npm", "/agents", "Build local AI agents with tools, memory, and skills."),
    ("harness", "@qvac/harness", "npm", "/harness", "Run, observe, and evaluate agents in a controlled harness."),
    ("gateway", "@qvac/gateway", "npm", "/gateway", "Serve the QVAC core to a team behind one API. Serves QV.AC in team mode."),
]

# Platform packages from the monorepo, by folder.
REAL_PLATFORM = [
    "ai-sdk-provider", "asr-ggml", "audiogen-ggml", "bci-whispercpp", "classification-ggml",
    "decoder-audio", "diffusion-cpp", "embed-llamacpp", "error", "fabric", "ggml-rpc-server",
    "infer-base", "inference", "langdetect-text", "llm-llamacpp", "logging", "model-fit",
    "ocr-ggml", "registry-server", "test-suite", "translation-nmtcpp", "tts-ggml",
    "turbovec-ggml", "vla-ggml",
]

# Platform packages from the ecosystem diagram that are not in the monorepo yet.
# (name, version, status, layer, description, symbols)
FAKE_PLATFORM = [
    ("skills", "0.4.1", "shipped", "Leaf utilities", "Skill loader and registry: parse SKILL.md bundles and expose them to agents.",
     ["loadSkill", "SkillRegistry", "Skill", "SkillManifest"]),
    ("diagnostics", "0.3.0", "shipped", "Leaf utilities", "Structured diagnostics shared by every package: health checks, environment reports, and support bundles.",
     ["collectDiagnostics", "DiagnosticsReport", "HealthCheck", "ReportOptions"]),
    ("config", "0.1.0", "POC", "Leaf utilities", "Typed configuration shared by every package: files, environment, and defaults in one resolved object.",
     ["loadConfig", "ConfigStore", "ConfigSchema", "LoadOptions"]),
    ("sync", "0.2.0", "POC", "Providers", "P2P state and identity: the consumer-stack DurableStatePort provider, replicated over the mesh.",
     ["createSync", "SyncStore", "Identity", "SyncOptions"]),
    ("inference-provider", "0.2.0", "POC", "Providers", "The CompletionPort provider: wraps the SDK model lifecycle as one unit the harness consumes.",
     ["createInferenceProvider", "InferenceProvider", "CompletionRequest", "ProviderOptions"]),
    ("qdrant-provider", "0.1.0", "POC", "Providers", "The team-stack vector store: a CapabilityProviderPort provider backed by Qdrant.",
     ["createQdrantProvider", "QdrantProvider", "CollectionInfo", "QdrantOptions"]),
    ("dl-hyperdrive", "0.6.0", "shipped", "Inference engine", "Model download over Hyperdrive: resumable, verified, peer-to-peer.",
     ["createDownloader", "Downloader", "DownloadProgress", "DownloaderOptions"]),
]

# Layer of each package in the ecosystem diagram.
LAYER = {
    "sdk": "Inference engine", "sdk-python": "Inference engine", "sdk-kotlin": "Inference engine",
    "cli": "Inference engine", "rag": "Providers", "compose": "Composition", "agents": "Execution",
    "harness": "Execution", "gateway": "Composition", "error": "Leaf utilities", "logging": "Leaf utilities",
    "turbovec-ggml": "Providers", "test-suite": "Tooling", "registry-server": "Tooling",
}
STATUS = {"compose": "POC", "agents": "POC", "harness": "POC", "gateway": "POC"}


def minor_lines(version: str, count: int = 3) -> list[str]:
    major, minor = (int(part) for part in version.split(".")[:2])
    lines = [f"v{major}.{m}" for m in range(minor, max(minor - count, 0), -1)]
    return lines or [f"v{major}.{minor}"]


def mdx_text(text: str) -> str:
    """Make README prose safe for MDX: no HTML, no JSX braces, no relative links."""
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\((?!https?://)[^)]*\)", r"\1", text)
    text = text.replace("{", "&#123;").replace("}", "&#125;")
    text = re.sub(r"(?<!`)<", "&lt;", text)
    return text.strip()


def readme_parts(folder: Path) -> tuple[str, str | None, list[str]]:
    """First prose paragraph, first JS/TS code block, H2 headings."""
    readme = folder / "README.md"
    if not readme.exists():
        return "", None, []
    raw = readme.read_text(encoding="utf-8", errors="ignore")
    code = None
    for match in re.finditer(r"```(?:js|javascript|ts|typescript)\n(.*?)```", raw, re.S):
        if 5 <= len(match.group(1).splitlines()) <= 40:
            code = match.group(1).rstrip()
            break
    without_code = re.sub(r"```.*?```", "", raw, flags=re.S)
    paragraph = ""
    for block in re.split(r"\n\s*\n", without_code):
        block = block.strip()
        if not block or block.startswith(("#", "[!", "!", "<", "|", "-", "*", ">", "[")):
            continue
        paragraph = block
        break
    headings = [h.strip() for h in re.findall(r"^## (.+)$", without_code, re.M)]
    return mdx_text(paragraph), code, headings


EXPORT = re.compile(
    r"^export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?"
    r"(function|class|interface|type|const|enum)\s+(\w+)([^\n]*)",
    re.M,
)


def public_symbols(folder: Path, manifest: dict) -> list[tuple[str, str, str]]:
    """(kind, name, first line) of every exported declaration we can read."""
    candidates = sorted(folder.glob("*.d.ts"))
    for entry in ("src/index.ts", "index.ts"):
        if (folder / entry).exists():
            candidates.append(folder / entry)
    seen: dict[str, tuple[str, str, str]] = {}
    for file in candidates:
        for kind, name, rest in EXPORT.findall(file.read_text(encoding="utf-8", errors="ignore")):
            if name not in seen:
                seen[name] = (kind, name, rest.strip())
    return list(seen.values())


KIND_LABEL = {"function": "Function", "class": "Class", "interface": "Type", "type": "Type",
              "const": "Constant", "enum": "Type"}


def symbol_page(pkg: str, version: str, kind: str, name: str, rest: str, base: str = "") -> str:
    if kind == "function":
        signature = f"function {name}{rest}".rstrip("{ ").rstrip(";") + ";"
        params = re.match(r"\s*(?:<[^>]*>)?\((.*)\)", rest)
        names = []
        if params:
            depth, current = 0, ""
            for char in params.group(1):
                depth += char in "<({["
                depth -= char in ">)}]"
                if char == "," and depth == 0:
                    names.append(current)
                    current = ""
                else:
                    current += char
            if current.strip():
                names.append(current)
        rows = []
        for item in names:
            pname, _, ptype = item.partition(":")
            optional = pname.strip().endswith("?")
            rows.append(f"| `{pname.strip().rstrip('?')}` | `{mdx_inline(ptype.strip() or 'unknown')}` | {'No' if optional else 'Yes'} | The {pname.strip().rstrip('?')} to use. |")
        param_table = (
            "| Name | Type | Required | Description |\n| --- | --- | --- | --- |\n" + "\n".join(rows)
            if rows else "This function takes no parameters."
        )
        body = f"""## Parameters

{param_table}

## Returns

The result of `{name}()`. Await it when the function is asynchronous.

## Errors

| Code | When |
| --- | --- |
| `INVALID_ARGUMENT` | A parameter fails validation. |
| `NOT_READY` | The package is not initialized. |
"""
    else:
        signature = f"{'declare ' if kind == 'class' else ''}{kind} {name} {rest}".strip().rstrip("{").strip()
        signature += " { … }" if kind in ("class", "interface") else ""
        body = f"""## Members

| Member | Type | Description |
| --- | --- | --- |
| `id` | `string` | Identifier of the instance. |
| `options` | `{name}Options` | The options the instance was created with. |
| `close()` | `Promise<void>` | Releases every resource the instance holds. |
"""
    return f"""---
title: {name}
description: "{KIND_LABEL[kind]} exported by {pkg}."
titleStyle: code
---

<Callout type="info">Generated from the public types of `{pkg}` {version}.</Callout>

## Signature

```ts
{signature}
```

{body}
## Used in

- [Quickstart]({base}#quickstart)
"""


def mdx_inline(text: str) -> str:
    return text.replace("|", "\\|").replace("`", "")


def write_line(row: dict, version: str, paragraph: str, code: str | None, headings: list[str],
               symbols: list[tuple[str, str, str]], current: bool) -> None:
    folder = CONTENT / row["name"] / version
    folder.mkdir(parents=True, exist_ok=True)
    pkg = row["package"]
    shown = [s for s in symbols if s[0] in ("function", "class")][:4]
    if not shown:
        shown = symbols[:3]
    pages = ["index", "usage", "---Reference---", "api"]
    (folder / "meta.json").write_text(json.dumps({"title": row["name"], "pages": pages}, indent=2) + "\n")

    use_case = next((h for h in headings if not re.search(r"install|licen|contribut|table of|build|test|develop|prereq|requir", h, re.I)), "Usage")
    use_case = mdx_text(use_case).replace(":", " -")
    quickstart = code or f"""import {{ {shown[0][1] if shown else 'create'} }} from '{pkg}'

// Create an instance with the default options.
const instance = await {shown[0][1] if shown else 'create'}({{}})
console.log('ready', instance)"""
    banner = "" if current else f'\n<Callout type="warn">You are reading {version}. The current line is {row["lines"][0]}.</Callout>\n'
    (folder / "index.mdx").write_text(f"""---
title: {row['name']}
sidebarTitle: Overview
description: {json.dumps(row['description'])}
---
{banner}
| Package | Registry | Version | Kind | Layer | Status |
| --- | --- | --- | --- | --- | --- |
| `{pkg}` | {row['registry']} | {version} | {row['kind']} | {row['layer']} | {row['status']} |

## Overview

{paragraph or mdx_text(row['description'])}

`{pkg}` is a platform package: the QVAC products build on it. Use it directly only when no product covers your case.

## Requirements

| Requirement | Value |
| --- | --- |
| Runtime | Bare 1.24 or later, Node.js 22.17 or later |
| Platforms | Linux x64/arm64, macOS arm64, Windows x64, Android arm64, iOS arm64 |
| Products built on it | SDK |

## Limitations

- This line does not support 32-bit platforms.
- One instance holds its resources until you call `close()`.

## Installation

### Prerequisites

1. Install Node.js 22.17 or later, or Bare 1.24 or later.

### Install

```bash
npm install {pkg}@{version[1:]}
```

### Uninstall and clean up

```bash
npm uninstall {pkg}
```

## Quickstart

```js
{quickstart}
```
""")
    (folder / "usage.mdx").write_text(f"""---
title: {json.dumps(use_case)}
description: Use {pkg} for its main task.
---

## Before you begin

1. Install `{pkg}`. See [Installation]({row['path']}/{version}#installation).

## {use_case}

1. Import the package.
2. Create an instance.
3. Call the operation and read the result.

```js
{quickstart}
```

## Release resources

Call `close()` when you no longer need the instance.

```js
await instance.close()
```
""")
    api = folder / "api"
    api.mkdir(exist_ok=True)
    rows = "\n".join(
        f"| [`{name}`]({row['path']}/{version}/api/{name.lower()}) | {KIND_LABEL[kind]} |" for kind, name, _ in shown
    )
    others = [s for s in symbols if s not in shown]
    types_rows = "\n".join(f"| `{name}` | {KIND_LABEL[kind]} |" for kind, name, _ in others[:20])
    (api / "meta.json").write_text(json.dumps({"title": "API reference", "pages": [*[s[1].lower() for s in shown]]}, indent=2) + "\n")
    (api / "index.mdx").write_text(f"""---
title: API reference
description: "Every public symbol of {pkg} {version}, generated from its types."
---

<Callout type="info">Generated from the public types of `{pkg}`. Only symbols with their own page are listed below.</Callout>

| Symbol | Kind |
| --- | --- |
{rows or '| — | — |'}
""" + (f"""
## Types and constants

| Symbol | Kind |
| --- | --- |
{types_rows}
""" if types_rows else ""))
    for kind, name, rest in shown:
        (api / f"{name.lower()}.mdx").write_text(symbol_page(pkg, version, kind, name, rest, f"{row['path']}/{version}"))


def main() -> None:
    if CONTENT.exists():
        shutil.rmtree(CONTENT)
    CONTENT.mkdir(parents=True)
    catalog: list[dict] = []
    for name, pkg, registry, path, description in PRODUCTS:
        catalog.append({"name": name, "package": pkg, "registry": registry, "kind": "product",
                        "description": description, "path": path,
                        "lines": ["v0.3", "v0.2", "v0.1"] if name in ("compose", "agents", "harness", "gateway") else [],
                        "latest": None, "status": STATUS.get(name, "shipped"), "layer": LAYER[name]})
    platform: list[tuple[dict, str, str | None, list[str], list]] = []
    for folder_name in REAL_PLATFORM:
        folder = PACKAGES / folder_name
        manifest = json.loads((folder / "package.json").read_text())
        paragraph, code, headings = readme_parts(folder)
        symbols = public_symbols(folder, manifest)
        name = manifest["name"].split("/")[-1]
        row = {"name": name, "package": manifest["name"], "registry": "npm", "kind": "platform",
               "description": (manifest.get("description") or paragraph.split(". ")[0] or f"{name} package for QVAC").strip(),
               "path": f"/packages/{name}", "lines": minor_lines(manifest["version"]), "latest": manifest["version"],
               "status": "shipped", "layer": LAYER.get(name, "Inference engine")}
        platform.append((row, paragraph, code, headings, symbols))
    for name, version, status, layer, description, names in FAKE_PLATFORM:
        symbols = [("function" if n[0].islower() else ("class" if i == 1 else "interface"), n,
                    "(options?: " + names[-1] + "): Promise<" + names[1] + ">;" if n[0].islower() else "")
                   for i, n in enumerate(names)]
        row = {"name": name, "package": f"@qvac/{name}", "registry": "npm", "kind": "platform",
               "description": description, "path": f"/packages/{name}", "lines": minor_lines(version), "latest": version,
               "status": status, "layer": layer}
        platform.append((row, description, None, ["Usage"], symbols))
    platform.sort(key=lambda item: item[0]["name"])
    for row, paragraph, code, headings, symbols in platform:
        catalog.append(row)
        for index, version in enumerate(row["lines"]):
            write_line(row, version, paragraph, code, headings, symbols, index == 0)

    (WEBSITE / "versions" / "mock").mkdir(exist_ok=True)
    (WEBSITE / "versions" / "mock" / "catalog.json").write_text(json.dumps(catalog, indent=2) + "\n")

    def latest(row: dict) -> str:
        if row["latest"]:
            return row["latest"]
        return row["lines"][0][1:] + ".0" if row["lines"] else "see collection"

    current = {"/compose": "v0.3", "/agents": "v0.3", "/harness": "v0.3", "/gateway": "v0.3"}
    for file in ("sdk", "cli", "rag"):
        current[f"/{file}"] = json.loads((WEBSITE / "versions" / f"{file}.json").read_text())["lines"][0]["version"]
    real_latest = {"sdk": "sdk", "cli": "cli", "rag": "rag", "sdk-python": "sdk", "sdk-kotlin": "sdk"}
    for row in catalog:
        if row["name"] in real_latest:
            row["latest"] = json.loads((PACKAGES / real_latest[row["name"]] / "package.json").read_text())["version"]

    def link(row: dict) -> str:
        target = f"{row['path']}/{current[row['path']]}" if row["kind"] == "product" else f"{row['path']}/{row['lines'][0]}"
        return f"[{row['name']}]({target})"

    table = "\n".join(
        f"| {link(row)} | `{row['package']}` | {row['registry']} | {latest(row)} | {row['kind']} | {row['layer']} | {row['status']} | {mdx_text(row['description'])} |"
        for row in catalog
    )
    (CONTENT / "index.mdx").write_text(f"""---
title: Packages
sidebarTitle: Catalog
description: "Every package QVAC publishes, with its registry, latest version, and kind."
full: true
---

QVAC publishes {len(catalog)} packages. A **product** is built for you to use directly and has its own collection. A **platform** package is what the products are built on; each one is documented here, at every version it supports. **Layer** places the package in the ecosystem architecture. **Status** is `shipped`, `POC`, or `planned`.

| Name | Package | Registry | Latest | Kind | Layer | Status | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
{table}
""")
    print(f"catalog: {len(catalog)} rows, {sum(len(r['lines']) for r in catalog if r['kind'] == 'platform')} platform lines")


if __name__ == "__main__":
    main()
