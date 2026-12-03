"""Tests for scripts/generate.py: the Python client's typed-surface generator.

Mirrors the SDK's own contract-export test rigor (packages/sdk/test/
contract-export.test.ts): manifest/schema coverage and deterministic
regeneration. Reads the contract and the client `generate.py` wrote.
"""

from __future__ import annotations

import dataclasses
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType

import pytest

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = PACKAGE_ROOT / "scripts"

spec = importlib.util.spec_from_file_location("generate", SCRIPTS_DIR / "generate.py")
assert spec is not None and spec.loader is not None
generate = importlib.util.module_from_spec(spec)
sys.modules["generate"] = generate
spec.loader.exec_module(generate)


@pytest.fixture(scope="module")
def manifest_methods() -> list[dict]:
    return generate.load_manifest_methods()


@pytest.fixture(scope="module")
def fresh_build() -> Iterator[Path]:
    with tempfile.TemporaryDirectory() as tmp:
        output_root = Path(tmp) / "_generated"
        generate.build(output_root)
        yield output_root


def tree(root: Path) -> dict[str, str]:
    return {
        path.relative_to(root).as_posix(): path.read_text(encoding="utf-8")
        for path in sorted(root.rglob("*.py"))
    }


def test_build_is_deterministic_across_runs(fresh_build: Path) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        second = Path(tmp) / "_generated"
        generate.build(second)
        assert tree(fresh_build) == tree(second)


def test_every_manifest_method_resolves_to_a_request_and_response_class(
    manifest_methods: list[dict],
) -> None:
    resolved = generate.resolve_titles(generate.MODELS_DIR, manifest_methods)
    for method in manifest_methods:
        name = method["name"]
        request_title = f"{generate.pascal_case(name)}Request"
        response_title = f"{generate.pascal_case(name)}Response"
        assert request_title in resolved, f"{name} has no resolvable request class"
        assert response_title in resolved, f"{name} has no resolvable response class"


def test_every_registered_constant_resolves_to_an_enum_class(
    manifest_methods: list[dict],
) -> None:
    # Public constants (ModelType, PluginId, ...) merged into schema.json's
    # $defs by @/schemas/constants-registry.ts -- see .cursor/rules/sdk/
    # public-constants-contract.mdc in packages/sdk. Always plain top-level
    # classes, resolved the same way as every Request/Response.
    constant_titles = generate.load_constant_titles()
    assert constant_titles, "sanity: the contract actually has registered constants"

    resolved = generate.resolve_titles(generate.MODELS_DIR, manifest_methods)
    for title in constant_titles:
        assert title in resolved, f"{title} has no resolvable class"
        assert resolved[title][0] is None, f"{title} should be a plain top-level class"


def test_index_reexports_every_resolved_title(manifest_methods: list[dict]) -> None:
    resolved = generate.resolve_titles(generate.MODELS_DIR, manifest_methods)
    rendered = generate.render_index(resolved)
    for title in resolved:
        assert title in rendered, f"{title} missing from rendered index"


def test_methods_module_has_one_function_per_manifest_entry_with_matching_shape(
    manifest_methods: list[dict],
) -> None:
    import ast

    rendered = generate.render_methods_module(manifest_methods)
    tree = ast.parse(rendered)
    functions_by_name = {
        node.name: node
        for node in ast.walk(tree)
        if isinstance(node, ast.AsyncFunctionDef)
    }
    sync_functions = [
        node.name for node in ast.walk(tree) if isinstance(node, ast.FunctionDef)
    ]
    assert (
        not sync_functions
    ), f"expected every method stub to be async def, found sync: {sync_functions}"

    for method in manifest_methods:
        func_name = generate.snake_case(method["name"])
        assert func_name in functions_by_name, f"missing stub for {method['name']}"

        params = [arg.arg for arg in functions_by_name[func_name].args.args]
        shape = generate.CALL_SHAPE_ANNOTATION[method["callShape"]]
        if shape == "duplex":
            assert params == [
                "transport",
                "params",
                "up",
            ], f"{method['name']} is duplex, expected (transport, params, up), got {params}"
        else:
            assert params == [
                "transport",
                "params",
            ], f"{method['name']} is {shape}, expected (transport, params), got {params}"


def load_rendered_models_registry(rendered: str, directory: Path) -> ModuleType:
    """Import a rendered models_registry module from `directory`."""
    path = directory / "rendered_models_registry.py"
    path.write_text(rendered, encoding="utf-8")
    module_spec = importlib.util.spec_from_file_location(path.stem, path)
    assert module_spec is not None and module_spec.loader is not None
    module = importlib.util.module_from_spec(module_spec)
    sys.modules[path.stem] = module
    try:
        module_spec.loader.exec_module(module)
    finally:
        del sys.modules[path.stem]
    return module


def test_models_registry_module_has_one_constant_per_catalog_entry(
    tmp_path: Path,
) -> None:
    import ast

    catalog = generate.load_models_registry()
    assert len(catalog) > 0

    rendered = generate.render_models_registry_module(catalog)
    tree = ast.parse(rendered)
    assigned_names = {
        node.targets[0].id
        for node in tree.body
        if isinstance(node, ast.Assign)
        and len(node.targets) == 1
        and hasattr(node.targets[0], "id")
    }
    module = load_rendered_models_registry(rendered, tmp_path)

    for name, entry in catalog.items():
        assert (
            name == entry["name"]
        ), f"{name}: catalog key must match its own name field"
        if entry.get("deprecated"):
            # A deprecated alias resolves on access through the module
            # __getattr__, and stays out of __all__ so star imports skip it.
            assert name not in assigned_names, f"{name}: alias must not be a global"
            assert name not in module.__all__, f"{name}: alias must not be in __all__"
            with pytest.warns(DeprecationWarning, match=entry["replacedBy"]):
                constant = getattr(module, name)
        else:
            assert name in assigned_names, f"{name} has no generated ModelConstant"
            assert name in module.__all__, f"{name} missing from __all__"
            constant = getattr(module, name)
        for py_field, json_field, _ in generate.MODEL_CONSTANT_FIELDS:
            assert (
                getattr(constant, py_field) == entry[json_field]
            ), f"{name}.{py_field} does not match the catalog"


def test_models_registry_preserves_published_parakeet_aliases(
    tmp_path: Path,
) -> None:
    catalog = generate.load_models_registry()
    module = load_rendered_models_registry(
        generate.render_models_registry_module(catalog), tmp_path
    )

    for suffix in ("F16", "Q4_0", "Q8_0"):
        legacy_name = f"PARAKEET_0_6B_{suffix}"
        canonical_name = f"PARAKEET_NEMOTRON_0_6B_{suffix}"
        legacy = catalog[legacy_name]
        canonical = catalog[canonical_name]

        assert legacy["name"] == legacy_name
        assert legacy["src"] == canonical["src"]
        assert legacy["sha256Checksum"] == canonical["sha256Checksum"]
        assert legacy["deprecated"] is True
        assert legacy["replacedBy"] == canonical_name
        assert "deprecated" not in canonical

        with pytest.warns(DeprecationWarning, match=canonical_name):
            legacy_constant = getattr(module, legacy_name)
        assert legacy_constant == dataclasses.replace(
            getattr(module, canonical_name), name=legacy_name
        )


def test_models_registry_rejects_an_alias_that_is_not_its_replacement() -> None:
    catalog = generate.load_models_registry()
    alias = catalog["PARAKEET_0_6B_F16"]

    with pytest.raises(
        ValueError, match="differs from its replacement .* in expectedSize"
    ):
        generate.render_models_registry_module(
            {**catalog, "PARAKEET_0_6B_F16": {**alias, "expectedSize": 1}}
        )
    with pytest.raises(ValueError, match="not replaced by a canonical constant"):
        generate.render_models_registry_module(
            {**catalog, "PARAKEET_0_6B_F16": {**alias, "replacedBy": "MISSING"}}
        )


def test_importing_a_deprecated_model_alias_warns_at_the_import() -> None:
    from tetherto.qvac_sdk import models

    with pytest.warns(DeprecationWarning, match="PARAKEET_NEMOTRON_0_6B_F16") as caught:
        from tetherto.qvac_sdk.models import PARAKEET_0_6B_F16
    # stacklevel points at the import, not at the SDK's own modules.
    assert [
        warning.filename
        for warning in caught
        if "PARAKEET_0_6B_F16" in str(warning.message)
    ] == [__file__]
    assert PARAKEET_0_6B_F16 == dataclasses.replace(
        models.PARAKEET_NEMOTRON_0_6B_F16, name="PARAKEET_0_6B_F16"
    )

    # Unknown names still fail; exec keeps the deliberate miss away from mypy.
    with pytest.raises(ImportError):
        exec("from tetherto.qvac_sdk.models import NO_SUCH_MODEL", {})


def test_type_checkers_see_exactly_the_deprecated_model_aliases(
    tmp_path: Path,
) -> None:
    # The runtime __getattr__ is hidden from type checkers, so they accept the
    # aliases the generated module declares and still reject a misspelling.
    probe = tmp_path / "alias_probe.py"
    probe.write_text(
        "from tetherto.qvac_sdk.models import PARAKEET_0_6B_F16\n"
        "from tetherto.qvac_sdk.models import PARAKEET_0_6B_F16X\n"
        "reveal_type(PARAKEET_0_6B_F16)\n",
        encoding="utf-8",
    )
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "mypy",
            "--config-file",
            str(PACKAGE_ROOT / "pyproject.toml"),
            # Check against this interpreter, which the installed
            # dependencies' own stubs target.
            "--python-version",
            f"{sys.version_info.major}.{sys.version_info.minor}",
            "--cache-dir",
            str(tmp_path / "mypy-cache"),
            str(probe),
        ],
        capture_output=True,
        text=True,
        cwd=PACKAGE_ROOT,
    )
    reported = [
        line.removeprefix(f"{probe}:")
        for line in result.stdout.splitlines()
        if line.startswith(f"{probe}:")
    ]
    errors = [line for line in reported if ": error: " in line]
    assert len(errors) == 1, result.stdout + result.stderr
    assert errors[0].startswith("2: error: ") and "PARAKEET_0_6B_F16X" in errors[0]
    assert errors[0].endswith("[attr-defined]")
    assert (
        '3: note: Revealed type is "tetherto.qvac_sdk._generated.models_registry.ModelConstant"'
        in reported
    ), result.stdout


def test_package_and_star_imports_do_not_warn_about_model_aliases() -> None:
    # A fresh interpreter, so the package import itself runs here.
    aliases = sorted(generate.deprecated_model_aliases(generate.load_models_registry()))
    assert aliases, "sanity: the catalog has deprecated aliases"
    script = (
        "import json, warnings\n"
        "with warnings.catch_warnings(record=True) as caught:\n"
        "    warnings.simplefilter('always')\n"
        "    import tetherto.qvac_sdk\n"
        "    from tetherto.qvac_sdk.models import *\n"
        "print(json.dumps({'warnings': [str(w.message) for w in caught],\n"
        "                  'names': sorted(globals())}))\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "PYTHONPATH": str(PACKAGE_ROOT / "src")},
    )
    report = json.loads(result.stdout)
    for alias in aliases:
        assert alias not in report["names"], f"star import pulled in {alias}"
        assert not [
            message for message in report["warnings"] if alias in message
        ], f"importing the package warned about {alias}"
    assert "PARAKEET_NEMOTRON_0_6B_F16" in report["names"]


def test_progress_capable_methods_get_a_with_progress_stub(
    manifest_methods: list[dict],
) -> None:
    import ast

    rendered = generate.render_methods_module(manifest_methods)
    tree = ast.parse(rendered)
    functions_by_name = {
        node.name: node
        for node in ast.walk(tree)
        if isinstance(node, ast.AsyncFunctionDef)
    }

    progress_methods = {m["name"] for m in manifest_methods if m.get("progress")}
    assert progress_methods == {"loadModel", "downloadAsset", "finetune"}

    for method in manifest_methods:
        name = method["name"]
        progress_func_name = f"{generate.snake_case(name)}_with_progress"
        if name not in progress_methods:
            assert (
                progress_func_name not in functions_by_name
            ), f"{name} has no progress block but got a {progress_func_name} stub"
            continue

        assert (
            progress_func_name in functions_by_name
        ), f"missing progress stub for {name}"
        func = functions_by_name[progress_func_name]
        params = [arg.arg for arg in func.args.args]
        assert params == [
            "transport",
            "params",
        ], f"{progress_func_name} params: {params}"

        source = ast.unparse(func)
        assert "transport.call_stream(payload)" in source
        assert "payload['withProgress'] = True" in source
        assert generate.progress_response_title(method) in source
        assert f"{generate.pascal_case(name)}Response" in source
