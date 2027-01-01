"""Writes what a package of Python exports, from its syntax: nothing is imported.

A module that is not there, because the package generates it, is reported by its
name. Types are written with every name as `external`: who reads this resolves them.
"""

from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path

asked, answered = sys.argv[1:3]
entry = Path(json.loads(Path(asked).read_text("utf-8"))["file"])
ROOT = entry.parent

PRIMITIVES = {"str": "string", "int": "integer", "float": "number", "bool": "boolean"}
LISTS = {"list", "List", "Sequence", "MutableSequence", "set", "frozenset"}
MAPS = {"dict", "Dict", "Mapping", "MutableMapping"}


def external(name: str, args: list | None = None) -> dict:
    return {"kind": "external", "name": name, **({"args": args} if args else {})}


class Module:
    """The names of a file, each one with the node that defines it, or with where it comes from."""

    known: dict[Path, Module] = {}

    def __init__(self, file: Path) -> None:
        Module.known[file] = self
        self.file = file
        self.tree = ast.parse(file.read_text("utf-8"))
        self.names: dict[str, tuple] = {}
        """`("own", module, node)`, `("missing", module, name)` or `("outside", module, name)`"""
        self.stars: list[str] = []
        """The modules that are not there and are imported whole."""
        for node in self.tree.body:
            self.bind(node)

    @staticmethod
    def of(file: Path) -> Module:
        return Module.known.get(file) or Module(file)

    def near(self, level: int, name: str | None) -> tuple[Path | None, str]:
        """The file of a relative import, and its name from the root."""
        folder = self.file.parent
        for _ in range(level - 1):
            folder = folder.parent
        path = folder.joinpath(*(name.split(".") if name else []))
        title = ".".join(path.relative_to(ROOT).parts)
        for file in (path.with_suffix(".py"), path / "__init__.py"):
            if file.is_file():
                return file, title
        return None, title

    def bind(self, node: ast.stmt) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            self.names[node.name] = ("own", self, node)
        elif isinstance(node, ast.Assign):
            for item in node.targets:
                if isinstance(item, ast.Name):
                    self.names[item.id] = ("own", self, node)
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            self.names[node.target.id] = ("own", self, node)
        elif isinstance(node, ast.If):
            for child in node.body:
                self.bind(child)
        elif isinstance(node, ast.Try):
            for child in node.body:
                self.bind(child)
        elif isinstance(node, ast.Import):
            for item in node.names:
                name = item.asname or item.name.split(".")[0]
                self.names[name] = ("outside", item.name, "")
        elif isinstance(node, ast.ImportFrom):
            self.bind_from(node)

    def bind_from(self, node: ast.ImportFrom) -> None:
        if node.level == 0:
            for item in node.names:
                self.names[item.asname or item.name] = ("outside", node.module, item.name)
            return
        file, title = self.near(node.level, node.module)
        for item in node.names:
            name = item.asname or item.name
            if item.name == "*":
                if file is None:
                    self.stars.append(title)
                    continue
                other = Module.of(file)
                self.stars += other.stars
                listed, _ = other.listed()
                for own, found in other.names.items():
                    if own in listed if listed else not own.startswith("_") and found[0] == "own":
                        self.names[own] = found
            elif file is None:
                self.names[name] = ("missing", title, item.name)
            else:
                other = Module.of(file)
                inner, inside = other.near(1, item.name) if file.name == "__init__.py" else (None, "")
                if item.name in other.names:
                    self.names[name] = other.names[item.name]
                elif inner:
                    self.names[name] = ("module", Module.of(inner), item.name)
                elif other.stars:
                    self.names[name] = ("missing", other.stars[0], item.name)
                elif inside and file.parent != ROOT:
                    self.names[name] = ("missing", inside, "")
                else:
                    self.names[name] = ("missing", title, item.name)

    def listed(self) -> tuple[set[str], set[str]]:
        """What `__all__` has, and what it takes out of a list that is not known."""
        found = self.names.get("__all__")
        if not found or found[0] != "own":
            return set(), set()
        return evaluate(found[2].value, found[1])


def evaluate(node: ast.expr | None, module: Module) -> tuple[set[str], set[str]]:
    """A list of names, as the source builds it. The second set is what was subtracted."""
    if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
        return {item.value for item in node.elts if isinstance(item, ast.Constant)}, set()
    if isinstance(node, ast.Call) and node.args:
        return evaluate(node.args[0], module)
    if isinstance(node, ast.BinOp):
        (left, gone), (right, other) = evaluate(node.left, module), evaluate(node.right, module)
        if isinstance(node.op, ast.Sub):
            return left - right, gone | right
        return left | right, gone | other
    if isinstance(node, ast.Name):
        found = module.names.get(node.id)
        if found and found[0] == "own" and isinstance(found[2], (ast.Assign, ast.AnnAssign)):
            return evaluate(found[2].value, found[1])
    return set(), set()


def type_of(node: ast.expr | None, module: Module, seen: frozenset[str] = frozenset()) -> dict:
    if node is None:
        return external("Any")
    if isinstance(node, ast.Constant):
        if node.value is None:
            return {"kind": "literal", "value": None}
        if isinstance(node.value, str):
            return type_of(ast.parse(node.value, mode="eval").body, module, seen)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return {"kind": "union", "of": [type_of(node.left, module, seen), type_of(node.right, module, seen)]}
    if isinstance(node, ast.Attribute):
        return external(node.attr)
    if isinstance(node, ast.Name):
        if node.id in PRIMITIVES:
            return {"kind": "primitive", "name": PRIMITIVES[node.id]}
        if node.id in LISTS:
            return {"kind": "array", "items": external("Any")}
        if node.id in MAPS:
            return mapping([external("Any"), external("Any")])
        found = module.names.get(node.id)
        if found and found[0] == "own" and node.id not in seen:
            definition = found[2]
            if isinstance(definition, ast.Assign) and is_type(definition.value):
                return type_of(definition.value, found[1], seen | {node.id})
            if isinstance(definition, ast.ClassDef):
                return external(reach(definition, found[1]))
        if found and found[0] in ("missing", "outside") and found[2]:
            return external(found[2])
        return external(node.id)
    if isinstance(node, ast.Subscript):
        return generic(node, module, seen)
    return {"kind": "opaque", "text": ast.unparse(node), "reason": "a form of type that is not known"}


def is_type(node: ast.expr | None) -> bool:
    return isinstance(node, ast.Subscript) or (
        isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr)
    )


def mapping(args: list[dict]) -> dict:
    return {"kind": "object", "fields": [], "index": {"key": args[0], "value": args[-1]}}


def generic(node: ast.Subscript, module: Module, seen: frozenset[str]) -> dict:
    name = node.value.attr if isinstance(node.value, ast.Attribute) else getattr(node.value, "id", "")
    items = node.slice.elts if isinstance(node.slice, ast.Tuple) else [node.slice]
    if name == "Literal":
        values = [{"kind": "literal", "value": item.value} for item in items if isinstance(item, ast.Constant)]
        return {"kind": "union", "of": values}
    if name == "Callable":
        params = items[0].elts if isinstance(items[0], ast.List) else []
        return {
            "kind": "function",
            "signatures": [
                {
                    "params": [
                        {"name": f"arg{at}" if at else "arg", "type": type_of(item, module, seen), "optional": False}
                        for at, item in enumerate(params)
                    ],
                    "returns": type_of(items[-1], module, seen),
                }
            ],
        }
    if name == "Annotated":
        return type_of(items[0], module, seen)
    args = [type_of(item, module, seen) for item in items if not (isinstance(item, ast.Constant) and item.value is ...)]
    if name == "Optional":
        return {"kind": "union", "of": [*args, {"kind": "literal", "value": None}]}
    if name == "Union":
        return {"kind": "union", "of": args}
    if name in LISTS:
        return {"kind": "array", "items": args[0]}
    if name in MAPS:
        return mapping(args)
    if name in ("tuple", "Tuple"):
        return {"kind": "tuple", "items": args} if len(args) == len(items) else {"kind": "array", "items": args[0]}
    found = module.names.get(name)
    if found and found[0] == "own" and isinstance(found[2], ast.ClassDef):
        reach(found[2], found[1])
    return external(name, args)


def texts(node: ast.AST) -> tuple[str | None, dict[str, str]]:
    """The text of a docstring, and what it says of each parameter in a list: "- `name` accepts …"."""
    text = ast.get_docstring(node) or None
    params: dict[str, str] = {}
    for item in re.split(r"\n(?=\s*[-*] )", text or "")[1:]:
        item = item.split("\n\n")[0]
        name = re.match(r"\s*[-*] `(\w+)`", item)
        if name:
            params[name[1]] = " ".join(item.split())[2:]
    return text, params


def deprecated(node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) -> str | None:
    for item in node.decorator_list:
        if isinstance(item, ast.Call) and getattr(item.func, "id", getattr(item.func, "attr", "")) == "deprecated":
            return item.args[0].value if item.args and isinstance(item.args[0], ast.Constant) else ""
    return None


def yields(node: ast.AST) -> bool:
    """A function that gives its values one by one is not awaited."""
    inner = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
    return any(
        isinstance(child, (ast.Yield, ast.YieldFrom)) or (not isinstance(child, inner) and yields(child))
        for child in ast.iter_child_nodes(node)
    )


def signature(node: ast.FunctionDef | ast.AsyncFunctionDef, module: Module, method: bool) -> tuple[dict, str | None]:
    _, described = texts(node)
    args = node.args
    plain = [*args.posonlyargs, *args.args]
    defaults: list[ast.expr | None] = [None] * (len(plain) - len(args.defaults)) + list(args.defaults)
    pairs = [*zip(plain, defaults), *zip(args.kwonlyargs, args.kw_defaults)]
    static = any(getattr(item, "id", "") == "staticmethod" for item in node.decorator_list)
    if method and not static:
        pairs = pairs[1:]
    by_name = {arg.arg for arg in args.kwonlyargs}
    by_position = {arg.arg for arg in args.posonlyargs}
    params = []
    for arg, default in pairs:
        params.append(
            {
                "name": arg.arg,
                "type": type_of(arg.annotation, module),
                "optional": default is not None,
                **({"default": ast.unparse(default)} if default is not None and ast.unparse(default) != "None" else {}),
                **({"description": described[arg.arg]} if arg.arg in described else {}),
                **({"by": "name"} if arg.arg in by_name else {"by": "position"} if arg.arg in by_position else {}),
            }
        )
    if args.vararg:
        items = {"kind": "array", "items": type_of(args.vararg.annotation, module)}
        params.append({"name": args.vararg.arg, "type": items, "optional": True, "by": "position"})
    if args.kwarg:
        params.append({"name": args.kwarg.arg, "type": type_of(args.kwarg.annotation, module), "optional": True, "by": "name"})
    returns = type_of(node.returns, module) if node.returns else external("Any")
    waits = {"async": True} if isinstance(node, ast.AsyncFunctionDef) and not yields(node) else {}
    return {"params": params, "returns": returns, **waits}, args.kwarg.arg if args.kwarg else None


def uses(node: ast.AST, module: Module) -> list[list[str]]:
    """The names in a body, and then in what it calls, by distance."""
    levels: list[list[str]] = []
    seen: set[int] = set()
    level = [(node, module)]
    while level:
        names: list[str] = []
        following = []
        for item, place in level:
            if id(item) in seen:
                continue
            seen.add(id(item))
            for child in (found for statement in item.body for found in ast.walk(statement)):
                if isinstance(child, ast.Attribute) and isinstance(child.value, ast.Name):
                    found = place.names.get(child.value.id)
                    if found and found[0] in ("module", "missing"):
                        names.append(child.attr)
                elif isinstance(child, ast.Name):
                    found = place.names.get(child.id)
                    if found and found[0] == "missing":
                        names.append(found[2])
                    elif found and found[0] == "own" and isinstance(found[2], (ast.FunctionDef, ast.AsyncFunctionDef)):
                        following.append((found[2], found[1]))
                elif isinstance(child, ast.Dict):
                    for key, value in zip(child.keys, child.values):
                        if getattr(key, "value", None) == "type" and isinstance(value, ast.Constant):
                            names.append(f"{value.value}")
        levels.append(list(dict.fromkeys(names)))
        level = following
    return levels


reached: dict[str, tuple[ast.ClassDef, Module]] = {}


def reach(node: ast.ClassDef, module: Module) -> str:
    reached.setdefault(node.name, (node, module))
    return node.name


def place(node: ast.AST, module: Module) -> dict:
    return {"file": str(module.file), "line": node.lineno}


def function(node: ast.FunctionDef | ast.AsyncFunctionDef, module: Module, name: str, method: bool = False) -> dict:
    own, rest = signature(node, module, method)
    return {
        "kind": "function",
        "name": name,
        "description": texts(node)[0],
        "deprecated": deprecated(node),
        "signature": own,
        "rest": rest,
        "uses": uses(node, module),
        "source": place(node, module),
    }


def klass(node: ast.ClassDef, module: Module, name: str) -> dict:
    bases = [ast.unparse(base) for base in node.bases]
    fields, methods, construct = [], [], None
    for item in node.body:
        if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name) and not item.target.id.startswith("_"):
            fields.append(
                {
                    "name": item.target.id,
                    "type": type_of(item.annotation, module),
                    "optional": item.value is not None,
                    **({"default": ast.unparse(item.value)} if isinstance(item.value, ast.Constant) and item.value.value is not None else {}),
                }
            )
        elif isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
            decorators = [ast.unparse(decorator) for decorator in item.decorator_list]
            if item.name == "__init__":
                construct = function(item, module, item.name, True)
            elif item.name.startswith("_") or any(decorator.endswith(".setter") for decorator in decorators):
                continue
            elif any(decorator in ("property", "cached_property") for decorator in decorators):
                text = texts(item)[0]
                fields.append({"name": item.name, "type": type_of(item.returns, module), "optional": False, **({"description": text} if text else {})})
            else:
                methods.append(function(item, module, item.name, True))
    data = any("dataclass" in ast.unparse(item) for item in node.decorator_list)
    return {
        "kind": "class",
        "name": name,
        "description": texts(node)[0],
        "deprecated": deprecated(node),
        "bases": bases,
        "fields": fields,
        "methods": methods,
        "construct": construct,
        "data": [item.target.id for item in node.body if isinstance(item, ast.AnnAssign) and not item.target.id.startswith("_")] if data else None,
        "source": place(node, module),
    }


main = Module.of(entry)
listed, gone = main.listed()
names = listed or {name for name, found in main.names.items() if not name.startswith("_") and found[0] == "own"}
items, missing = [], []
for name in sorted(names):
    found = main.names.get(name)
    if not found or found[0] in ("missing", "outside", "module"):
        missing.append(name)
        continue
    _, module, node = found
    if isinstance(node, ast.ClassDef):
        reach(node, module)
        items.append({**klass(node, module, name), "exported": True})
    elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        items.append({**function(node, module, name), "exported": True})
    else:
        annotation = getattr(node, "annotation", None)
        value = node.value
        if annotation is not None:
            kind = type_of(annotation, module)
        elif is_type(value):
            kind = type_of(value, module)
        elif isinstance(value, ast.Constant):
            kind = {"kind": "literal", "value": value.value}
        else:
            kind = {"kind": "opaque", "text": name, "reason": "the source does not say its type"}
        sort = "type" if annotation is None and is_type(value) else "const"
        items.append({"kind": sort, "name": name, "type": kind, "exported": True, "source": place(node, module)})

# A class that is only reached by others. It can reach more.
done = {item["name"] for item in items}
while pending := [name for name in reached if name not in done]:
    for name in pending:
        done.add(name)
        node, module = reached[name]
        items.append({**klass(node, module, name), "exported": False})

Path(answered).write_text(
    json.dumps(
        {
            "items": items,
            "missing": missing,
            "stars": sorted(set(main.stars)),
            "gone": sorted(gone),
            "files": sorted(str(file) for file in Module.known),
        }
    ),
    "utf-8",
)
