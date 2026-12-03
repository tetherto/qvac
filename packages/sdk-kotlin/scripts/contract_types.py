"""Strict schema-to-Kotlin type graph. Rendering is separate from schema traversal.

Union arms and nested configurations are rendered losslessly; these types are the
only generated request/response models the client exposes.
"""
from dataclasses import dataclass, field
import hashlib
import json
import re


def name(value):
    result = re.sub(r"[^a-zA-Z0-9_]", "", value)
    return ("Value" if not result or result[0].isdigit() else "") + result


def literal(value):
    # JSON and Kotlin string escaping differ for interpolation.
    return json.dumps(value, ensure_ascii=False).replace("$", "\\$")


def is_response_alias(prop):
    return prop.get("deprecated") is True and "x-replaced-by" in prop


SUBSCHEMA_MAPS = ("properties", "patternProperties", "$defs")
SUBSCHEMA_LISTS = ("oneOf", "anyOf", "allOf", "prefixItems")
SUBSCHEMAS = ("items", "additionalProperties", "not", "contains", "propertyNames", "if", "then", "else")


def untitled(schema):
    """The schema without `title` keywords. Property names and data values such as
    `const`, `enum` and `default` are kept, even when they are spelled "title"."""
    if not isinstance(schema, dict):
        return schema
    result = {}
    for key, value in schema.items():
        if key == "title":
            continue
        if key in SUBSCHEMA_MAPS and isinstance(value, dict):
            result[key] = {k: untitled(v) for k, v in value.items()}
        elif key in SUBSCHEMA_LISTS and isinstance(value, list):
            result[key] = [untitled(v) for v in value]
        elif key in SUBSCHEMAS:
            result[key] = [untitled(v) for v in value] if isinstance(value, list) else untitled(value)
        else:
            result[key] = value
    return result


def fingerprint(schema, path):
    """Structural identity of an inline schema at `path`, its name below the owning
    `$defs` entry. The contract exporter titles every inline schema after the
    method it sits in, so the same field under two methods (completionStream and
    completionOrchestrate history, tools, events) differs only in titles; those
    share one Kotlin type. Matching shapes at different paths stay separate so a
    type's name still says what it holds."""
    return json.dumps({"path": path, "shape": untitled(schema)}, sort_keys=True)


@dataclass
class Definition:
    name: str
    schema: dict
    kind: str
    shape: str = ""
    fields: list = field(default_factory=list)
    arms: list = field(default_factory=list)
    legacy_fields: list = field(default_factory=list)


class TypeGraph:
    def __init__(self, schema, type_names=None, legacy_keys=None, released_names=None):
        self.defs = schema["$defs"]
        self.type_names = type_names or {}
        self.released_names = released_names or {}
        self.unused_released_names = {(new, kind) for new, kinds in self.released_names.items() for kind in kinds}
        self.def_ids = {id(value) for value in self.defs.values()}
        self.types = {}
        self.by_shape = {}
        self.roots = {}
        self.candidates = {}
        self.owners = []
        # A shared shape takes the shortest name among the places it appears, so
        # its name does not depend on which method the contract lists first. The
        # survey pass visits every occurrence to collect those names.
        self.surveying = True
        self.visited = set()
        self.preferred = {}
        for key, value in self.defs.items():
            self.resolve(value, value.get("title", key), root=True)
        self.preferred = {shape: min(names, key=lambda n: (len(n), n))
                          for shape, names in self.candidates.items()}
        self.surveying = False
        self.types, self.by_shape = {}, {}
        for key, value in self.defs.items():
            self.roots[key] = self.resolve(value, value.get("title", key), root=True)
        self.attach_legacy_keys(legacy_keys or {})
        if self.unused_released_names:
            raise ValueError(f"Released type names match no type: {sorted(self.unused_released_names)}")

    def attach_legacy_keys(self, legacy_keys):
        """Deprecated aliases for the keys the worker still accepts under a legacy
        spelling. A shared type takes them only when every place it appears
        renames the same keys, since the alias is sent as written."""
        matched = set()
        for d in self.types.values():
            if d.kind != "object":
                continue
            titles = sorted(self.candidates.get(d.shape, ()))
            renames = [legacy_keys.get(title) for title in titles]
            present = [r for r in renames if r]
            if not present:
                continue
            if len(present) != len(renames) or any(r != present[0] for r in present):
                raise ValueError(f"Legacy keys differ across the places {d.name} appears: {titles}")
            matched.update(t for t in titles if t in legacy_keys)
            fields = {key: (identifier, typ) for key, identifier, typ, _, _ in d.fields}
            identifiers = {identifier for identifier, _ in fields.values()}
            for legacy_key, key in present[0].items():
                if key not in fields:
                    raise ValueError(f"Legacy key {d.name}.{legacy_key} renames to missing {key}")
                identifier, typ = fields[key]
                legacy_identifier = name(legacy_key)
                if legacy_identifier in identifiers:
                    raise ValueError(f"Property identifier collision in {d.name}: {legacy_key}")
                identifiers.add(legacy_identifier)
                nullable = typ if typ.endswith("?") else typ + "?"
                d.legacy_fields.append((legacy_key, legacy_identifier, nullable, identifier))
        unmatched = sorted(set(legacy_keys) - matched)
        if unmatched:
            raise ValueError(f"Legacy keys name unknown types: {unmatched}")

    def dereference(self, schema):
        if not isinstance(schema, dict):
            return schema
        if "$ref" not in schema:
            return schema
        ref = schema["$ref"]
        if not ref.startswith("#/$defs/"):
            raise ValueError(f"Unsupported reference: {ref}")
        key = ref[len("#/$defs/"):].replace("~1", "/").replace("~0", "~")
        if key not in self.defs:
            raise ValueError(f"Unresolved reference: {ref}")
        return self.defs[key]

    def resolve(self, schema, hint, root=False):
        target = self.dereference(schema)
        if not (isinstance(target, dict) and id(target) in self.def_ids):
            return self.resolve_schema(target, hint, root)
        self.owners.append(name(target.get("title", hint)))
        try:
            return self.resolve_schema(target, hint, root)
        finally:
            self.owners.pop()

    def resolve_schema(self, schema, hint, root):
        if schema is True or schema is False or schema == {}:
            # `true`/`false`/`{}` accept-anything or accept-nothing schemas (the
            # latter appears as an array's `items: false` tuple bound) have no
            # single Kotlin type; carry them as an opaque JsonElement.
            return "JsonElement"
        if not isinstance(schema, dict):
            raise ValueError(f"Unsupported schema at {hint}: {schema}")
        if "allOf" in schema:
            raise ValueError(f"Unnormalised allOf at {hint}; normalize in shared contract exporter")
        typ = schema.get("type")
        if isinstance(typ, list):
            nonnull = [t for t in typ if t != "null"]
            suffix = "?" if "null" in typ else ""
            if len(nonnull) == 0:
                return "JsonNull"
            if len(nonnull) == 1:
                return self.resolve({**schema, "type": nonnull[0]}, hint) + suffix
            # A value permitting several primitive JSON types at once (e.g. an
            # enum item that is string|number|boolean) has no single Kotlin
            # type; carry it as an opaque JsonElement rather than failing.
            return "JsonElement" + suffix
        arms = schema.get("oneOf", schema.get("anyOf"))
        if arms:
            nonnull = [a for a in arms if a.get("type") != "null"]
            if len(nonnull) == 1 and len(nonnull) != len(arms):
                return self.resolve(nonnull[0], hint) + "?"
        primitives = {"string": "String", "integer": "Long", "number": "Double", "boolean": "Boolean", "null": "JsonNull"}
        if typ in primitives and (not schema.get("enum") or typ != "string"):
            return primitives[typ]
        if typ == "array":
            return "List<" + self.resolve(schema.get("items", {}), hint + "Item") + ">"
        if typ == "object" and schema.get("properties") and schema.get("additionalProperties", False) is not False:
            # Typed but explicitly open, like a tool's JSON Schema `parameters`: a
            # data class would drop every key it does not declare, so keep it whole.
            return "JsonObject"
        if typ == "object" and not schema.get("properties") and schema.get("additionalProperties", True) is not False:
            additional = schema.get("additionalProperties", {})
            return "Map<String, " + self.resolve(additional, hint + "Value") + ">"
        kind = "union" if arms else "enum" if schema.get("enum") else "object" if typ == "object" else None
        if kind is None:
            if not schema or set(schema) <= {"description", "title"}:
                return "JsonElement"
            raise ValueError(f"Unsupported shape at {hint}: {schema}")
        candidate = name(schema.get("title", hint))
        # A `$defs` entry is identified by its own name, so each method's request
        # and response stay distinct types.
        owner = self.owners[-1] if self.owners else ""
        path = candidate if id(schema) in self.def_ids else candidate.removeprefix(owner)
        shape = fingerprint(schema, path)
        self.candidates.setdefault(shape, set()).add(candidate)
        if shape in self.by_shape:
            if not self.surveying or (shape, candidate) in self.visited:
                return self.by_shape[shape]
            # Survey only: walk this occurrence's children under its own name.
            self.visited.add((shape, candidate))
            typename, definition = candidate, Definition(candidate, schema, kind)
        else:
            self.visited.add((shape, candidate))
            typename = self.preferred.get(shape, candidate)
            if kind in self.released_names.get(typename, {}):
                self.unused_released_names.discard((typename, kind))
                typename = self.released_names[typename][kind]
            if typename in self.types:
                # Keep existing collision suffixes when fields or enum members change.
                if root:
                    raise ValueError(f"Duplicate root type name: {typename}")
                suffix = self.type_names.get(typename, {}).get(kind)
                typename += suffix or hashlib.sha256(shape.encode()).hexdigest()[:8].upper()
                if typename in self.types:
                    raise ValueError(f"Duplicate inline type name: {typename}")
            definition = Definition(typename, schema, kind, shape)
            self.types[typename] = definition
            self.by_shape[shape] = typename
        if kind == "object":
            identifiers = set()
            for key, prop in schema.get("properties", {}).items():
                if prop.get("not") == {}:
                    if key in schema.get("required", []):
                        raise ValueError(f"Required forbidden property: {typename}.{key}")
                    continue
                identifier = name(key)
                if identifier in identifiers:
                    raise ValueError(f"Property identifier collision in {typename}: {key}")
                identifiers.add(identifier)
                fieldtype = self.resolve(prop, typename + key[:1].upper() + key[1:])
                required = key in schema.get("required", [])
                if not required and not fieldtype.endswith("?"):
                    fieldtype += "?"
                definition.fields.append((key, identifier, fieldtype, required, prop))
        elif kind == "union":
            used_variants = set()
            for index, arm in enumerate(arms):
                armtype = self.resolve(arm, typename + f"Variant{index + 1}")
                # A shared arm type can carry another union's name, so the arm's
                # own title names the variant when it extends this union's name.
                armschema = self.dereference(arm)
                title = name(armschema.get("title", "")) if isinstance(armschema, dict) else ""
                names = [n for n in (title, armtype if armtype in self.types else "") if n]
                variant = next((n[len(prefix):] for n in names for prefix in (typename, candidate)
                                if n.startswith(prefix) and n != prefix), None)
                if variant is None:
                    variant = armtype if armtype in self.types else f"Variant{index + 1}"
                if not variant:
                    variant = "Value"
                variant = name(variant)
                if variant in used_variants:
                    raise ValueError(f"Duplicate union arm: {typename}.{variant}")
                used_variants.add(variant)
                definition.arms.append((variant, armtype, self.shape(arm)))
        elif not all(isinstance(v, str) for v in schema["enum"]):
            raise ValueError(f"Non-string enum at {typename}")
        return typename

    def shape(self, schema, property_depth=0, refs=frozenset()):
        ref = schema.get("$ref") if isinstance(schema, dict) else None
        if ref in refs:
            raise ValueError(f"Recursive union selection schema: {ref}")
        if ref:
            refs = refs | {ref}
        schema = self.dereference(schema)
        if schema is True:
            return {}
        # Structural selection only. Value/range validation stays in the worker.
        result = {k: schema[k] for k in ("type", "const", "enum", "required", "not") if k in schema}
        if "properties" in schema and property_depth < 2:
            result["properties"] = {k: self.shape(v, property_depth + 1, refs) for k, v in schema["properties"].items()}
        for key in ("oneOf", "anyOf"):
            if key in schema:
                result[key] = [self.shape(a, property_depth, refs) for a in schema[key]]
        if "items" in schema:
            result["items"] = self.shape(schema["items"], property_depth + 1, refs)
        return result

    def render(self):
        out = ["// Generated by scripts/generate-contract.py. Do not edit.",
               "@file:OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)",
               "package io.tether.qvac.sdk.generated.schema", "",
               "import io.tether.qvac.sdk.selectWireVariant",
               "import kotlinx.serialization.*", "import kotlinx.serialization.encoding.*",
               "import kotlinx.serialization.json.*", ""]
        for d in self.types.values():
            if d.kind == "object":
                # A renamed response field keeps its previous name as a read-only property
                # with the replacement's type, so code written against it still compiles.
                types_by_key = {key: (identifier, typ) for key, identifier, typ, _, _ in d.fields}
                aliases = [(f[1], f[4]["x-replaced-by"]) for f in d.fields if is_response_alias(f[4])]
                stored = [f for f in d.fields if not is_response_alias(f[4])]
                # The worker still sends the previous names, which are no longer decoded
                # fields, so a caller's strict Json must not reject them.
                if aliases:
                    out += ["@JsonIgnoreUnknownKeys"]
                out += ["@Serializable", f"{'data ' if stored else ''}class {d.name}" + ("(" if stored else "")]
                for key, identifier, typ, required, prop in stored:
                    default = ""
                    # An optional const must decode as absent when the peer omits it,
                    # and is only sent when the caller sets it, as the JS client does.
                    if "const" in prop and required:
                        default = " = " + (literal(prop["const"]) if isinstance(prop["const"], str) else json.dumps(prop["const"]))
                        if typ.rstrip("?") == "Double" and isinstance(prop["const"], (int, float)):
                            default = " = " + repr(float(prop["const"]))
                        out += ["    @EncodeDefault(EncodeDefault.Mode.ALWAYS)"]
                    elif not required:
                        default = " = null"
                    if prop.get("deprecated") is True:
                        out += [f"    @Deprecated({literal(prop.get('description', 'Deprecated.'))})"]
                    out += [f"    @SerialName({literal(key)}) val `{identifier}`: {typ}{default},"]
                for key, identifier, typ, replacement in d.legacy_fields:
                    out += [f"    @Deprecated({literal('Use ' + replacement + '.')}, ReplaceWith({literal(replacement)}))",
                            f"    @SerialName({literal(key)}) val `{identifier}`: {typ} = null,"]
                if stored:
                    out += [") {" if aliases else ")"]
                elif aliases:
                    out[-1] += " {"
                for identifier, replacement in aliases:
                    if replacement not in types_by_key:
                        raise ValueError(f"Deprecated field {d.name}.{identifier} replaced by missing {replacement}")
                    target, typ = types_by_key[replacement]
                    out += [f"    @Deprecated({literal('Use ' + target + '.')}, ReplaceWith({literal(target)}))",
                            f"    val `{identifier}`: {typ} get() = `{target}`"]
                if aliases:
                    out += ["}"]
            elif d.kind == "enum":
                out += ["@Serializable", f"enum class {d.name} {{"]
                used = set()
                varnames = d.schema.get("x-enum-varnames", [])
                for i, value in enumerate(d.schema["enum"]):
                    identifier = name(varnames[i] if i < len(varnames) else value.upper())
                    if identifier in used:
                        raise ValueError(f"Enum collision: {d.name}.{identifier}")
                    used.add(identifier)
                    out += [f"    @SerialName({literal(value)}) `{identifier}`,"]
                out += ["}"]
            else:
                out += [f"@Serializable(with = {d.name}Serializer::class)", f"sealed class {d.name} {{"]
                for variant, typ, _ in d.arms:
                    qualified = "io.tether.qvac.sdk.generated.schema." + typ if typ in self.types else typ
                    out += [f"    data class {variant}(val value: {qualified}) : {d.name}()"]
                out += ["}", f"internal object {d.name}Serializer : KSerializer<{d.name}> {{",
                        f"    override val descriptor = kotlinx.serialization.descriptors.buildClassSerialDescriptor({literal(d.name)})",
                        "    private val shapes = listOf("]
                for _, _, shape in d.arms:
                    out += ["        Json.parseToJsonElement(" + literal(json.dumps(shape, separators=(',', ':'))) + ").jsonObject,"]
                out += ["    )", f"    override fun deserialize(decoder: Decoder): {d.name} {{",
                        '        val input = decoder as? JsonDecoder ?: throw SerializationException("QVAC unions require JSON")',
                        "        val element = input.decodeJsonElement()",
                        "        return when (selectWireVariant(element, shapes)) {"]
                for i, (variant, typ, _) in enumerate(d.arms):
                    out += [f"            {i} -> {d.name}.{variant}(input.json.decodeFromJsonElement(serializer<{typ}>(), element))"]
                out += [f'            else -> throw SerializationException("No matching {d.name} variant")', "        }", "    }",
                        f"    override fun serialize(encoder: Encoder, value: {d.name}) {{", "        when (value) {"]
                for variant, typ, _ in d.arms:
                    out += [f"            is {d.name}.{variant} -> encoder.encodeSerializableValue(serializer<{typ}>(), value.value)"]
                out += ["        }", "    }", "}"]
            out += [""]
        return "\n".join(out)


# Methods whose typed frames are normalized before they reach callers, keyed by
# method name; the value is a hand-written `internal` extension on the response
# type. Speech frames carry int16 audio as base64 `pcm` with an empty `buffer`
# on the wire, and the public typed methods must hand back samples in `buffer`.
RESPONSE_NORMALIZERS = {
    "textToSpeech": "withDecodedPcm",
    "textToSpeechStream": "withDecodedPcm",
}


def render_schema_methods(graph, manifest):
    out = ["// Generated by scripts/generate-contract.py. Do not edit.",
           "package io.tether.qvac.sdk", "", "import io.tether.qvac.sdk.generated.schema.*",
           "import kotlinx.coroutines.flow.Flow", "import kotlinx.coroutines.flow.map", "",
           "sealed interface QvacProgressEvent<out Progress, out Result> {",
           "    data class Progress<out Progress>(val value: Progress) : QvacProgressEvent<Progress, Nothing>",
           "    data class Result<out Result>(val value: Result) : QvacProgressEvent<Nothing, Result>",
           "}", ""]
    for method in manifest["methods"]:
        request = "io.tether.qvac.sdk.generated.schema." + graph.roots[method["requestSchema"].split("/$defs/")[-1]]
        response = "io.tether.qvac.sdk.generated.schema." + graph.roots[method["responseSchema"].split("/$defs/")[-1]]
        methodname = method["name"]
        shape = method["callShape"]
        # Owner-only methods extend the owner client alone, so a session handle
        # does not offer them.
        receiver = "QvacClient" if method.get("ownerOnly") else "QvacCaller"
        if shape == "request-reply":
            out += [f"suspend fun {receiver}.`{methodname}`(request: {request}): {response} = callTyped(request)"]
        elif shape == "server-stream":
            normalizer = RESPONSE_NORMALIZERS.get(methodname)
            if normalizer:
                out += [f"fun {receiver}.`{methodname}`(request: {request}): Flow<{response}> = streamTyped<{request}, {response}>(request).map {{ it.{normalizer}() }}"]
            else:
                out += [f"fun {receiver}.`{methodname}`(request: {request}): Flow<{response}> = streamTyped(request)"]
        else:
            normalizer = RESPONSE_NORMALIZERS.get(methodname)
            if normalizer:
                out += [f"fun {receiver}.`{methodname}`(request: {request}, input: Flow<ByteArray>): Flow<{response}> = duplexTyped<{request}, {response}>(request, input).map {{ it.{normalizer}() }}"]
            else:
                out += [f"fun {receiver}.`{methodname}`(request: {request}, input: Flow<ByteArray>): Flow<{response}> = duplexTyped(request, input)"]
        if "progress" in method:
            progress = "io.tether.qvac.sdk.generated.schema." + graph.roots[method["progress"]["responseSchema"].split("/$defs/")[-1]]
            definition = graph.defs[method["progress"]["responseSchema"].split("/$defs/")[-1]]
            discriminator = definition["properties"]["type"]["const"]
            out += [f'fun {receiver}.{methodname}WithProgress(request: {request}): Flow<QvacProgressEvent<{progress}, {response}>> = progressTyped(request, progressType = {literal(discriminator)})']
        out += [""]
    return "\n".join(out)
