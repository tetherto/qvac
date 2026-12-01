import json
import unittest
from pathlib import Path
from contract_types import TypeGraph, literal, render_schema_methods


class ContractTypesTest(unittest.TestCase):
    def test_unsupported_composition_fails_loudly(self):
        with self.assertRaisesRegex(ValueError, "allOf"):
            TypeGraph({"$defs": {"A": {"allOf": [{"type": "string"}]}}})

    def test_open_maps_keep_arbitrary_values(self):
        graph = TypeGraph({"$defs": {"A": {"type": "object", "additionalProperties": True}}})
        self.assertEqual("Map<String, JsonElement>", graph.roots["A"])

    def test_open_object_with_properties_keeps_every_key(self):
        graph = TypeGraph({"$defs": {"A": {"title": "A", "type": "object", "properties": {"tool": {
            "type": "object", "properties": {"type": {"type": "string"}}, "additionalProperties": {}
        }}}}})
        self.assertIn("val `tool`: JsonObject?", graph.render())

    def test_closed_object_with_properties_stays_a_data_class(self):
        graph = TypeGraph({"$defs": {"A": {"title": "A", "type": "object", "properties": {"cfg": {
            "type": "object", "properties": {"n": {"type": "integer"}}, "additionalProperties": False
        }}}}})
        self.assertIn("class ACfg(", graph.render())

    def test_unresolved_reference_fails(self):
        with self.assertRaisesRegex(ValueError, "Unresolved"):
            TypeGraph({"$defs": {"A": {"$ref": "#/$defs/missing"}}})

    def test_nested_objects_and_sealed_unions(self):
        graph = TypeGraph({"$defs": {"A": {"title": "A", "oneOf": [
            {"type": "object", "properties": {"type": {"type": "string", "const": "a"}, "config": {"type": "object", "properties": {"threads": {"type": "integer"}}}}, "required": ["type", "config"]},
            {"type": "object", "properties": {"type": {"type": "string", "const": "b"}}, "required": ["type"]}
        ]}}})
        text = graph.render()
        self.assertIn("sealed class A", text)
        self.assertIn("class AVariant1Config", text)
        self.assertIn("serializer<AVariant1>()", text)
        self.assertIn("@EncodeDefault(EncodeDefault.Mode.ALWAYS)", text)

    def test_interpolation_is_escaped(self):
        self.assertEqual('"hello \\$world"', literal("hello $world"))

    def test_entire_current_contract_is_deterministic(self):
        root = Path(__file__).resolve().parents[2] / "sdk" / "contract"
        schema = json.loads((root / "schema.json").read_text())
        graph = TypeGraph(schema)
        for definition in graph.types.values():
            for variant, _, _ in definition.arms:
                self.assertRegex(variant, r"^[A-Za-z_][A-Za-z0-9_]*$")
        self.assertEqual(graph.render(), TypeGraph(schema).render())
        self.assertGreater(len(graph.types), 400)
        methods = render_schema_methods(graph, json.loads((root / "manifest.json").read_text()))
        self.assertIn('progressType = "modelProgress"', methods)
        self.assertIn("sealed interface QvacProgressEvent", methods)
        self.assertNotIn('progressType = "loadModel:progress"', methods)
        # Speech frames are decoded at the public typed method boundary.
        for line in methods.splitlines():
            if line.startswith("fun QvacCaller.`textToSpeech`("):
                self.assertTrue(line.endswith("streamTyped<io.tether.qvac.sdk.generated.schema.TextToSpeechRequest, io.tether.qvac.sdk.generated.schema.TextToSpeechResponse>(request).map { it.withDecodedPcm() }"), line)
            if line.startswith("fun QvacCaller.`textToSpeechStream`("):
                self.assertTrue(line.endswith("(request, input).map { it.withDecodedPcm() }"), line)
        self.assertEqual(methods.count(".withDecodedPcm()"), 2)

    def test_owner_only_methods_extend_the_owner_client_alone(self):
        manifest = {"methods": [
            {"name": "suspend", "callShape": "request-reply", "ownerOnly": True,
             "requestSchema": "schema.json#/$defs/suspend.request", "responseSchema": "schema.json#/$defs/suspend.response"},
            {"name": "state", "callShape": "request-reply",
             "requestSchema": "schema.json#/$defs/state.request", "responseSchema": "schema.json#/$defs/state.response"},
        ]}
        defs = {name: {"title": title, "type": "object", "properties": {"type": {"type": "string", "const": method}}}
                for name, title, method in [
                    ("suspend.request", "SuspendRequest", "suspend"), ("suspend.response", "SuspendResponse", "suspend"),
                    ("state.request", "StateRequest", "state"), ("state.response", "StateResponse", "state")]}
        methods = render_schema_methods(TypeGraph({"$defs": defs}), manifest)
        self.assertIn("suspend fun QvacClient.`suspend`(", methods)
        self.assertNotIn("QvacCaller.`suspend`(", methods)
        self.assertIn("suspend fun QvacCaller.`state`(", methods)

    def test_same_field_under_two_methods_shares_one_type(self):
        def request(title, method):
            return {"title": title, "type": "object", "required": ["type", "history"], "properties": {
                "type": {"type": "string", "const": method},
                "history": {"type": "array", "items": {"title": title + "HistoryItem", "type": "object",
                                                       "properties": {"role": {"type": "string"}}}},
                "image": {"title": title + "Image", "type": "object", "properties": {"role": {"type": "string"}}},
            }}
        graph = TypeGraph({"$defs": {
            "B": request("LongMethodRequest", "long"),
            "A": request("ShortRequest", "short"),
        }})
        text = graph.render()
        self.assertIn("class ShortRequestHistoryItem(", text)
        self.assertNotIn("class LongMethodRequestHistoryItem(", text)
        self.assertIn("val `history`: List<ShortRequestHistoryItem>", text.split("class LongMethodRequest(")[1])
        # The same shape at another field path keeps its own type.
        self.assertIn("class ShortRequestImage(", text)
        self.assertIn("class LongMethodRequest(", text)
        self.assertIn("class ShortRequest(", text)

    def test_forbidden_field_not_exposed(self):
        graph = TypeGraph({"$defs": {"A": {"title": "A", "type": "object", "properties": {"forbidden": {"not": {}}, "ok": {"type": "string"}}}}})
        self.assertNotIn("val `forbidden`", graph.render())

    def test_legacy_keys_become_trailing_deprecated_aliases(self):
        schema = {"$defs": {"A": {"title": "A", "type": "object", "required": ["ctxSize"], "properties": {
            "ctxSize": {"type": "integer"}, "mainGpu": {"type": "string"}}}}}
        text = TypeGraph(schema, legacy_keys={"A": {"ctx_size": "ctxSize", "main-gpu": "mainGpu"}}).render()
        body = text.split("data class A(")[1].split("\n)")[0].splitlines()[1:]
        self.assertEqual([
            '    @SerialName("ctxSize") val `ctxSize`: Long,',
            '    @SerialName("mainGpu") val `mainGpu`: String? = null,',
            '    @Deprecated("Use ctxSize.", ReplaceWith("ctxSize"))',
            '    @SerialName("ctx_size") val `ctx_size`: Long? = null,',
            '    @Deprecated("Use mainGpu.", ReplaceWith("mainGpu"))',
            '    @SerialName("main-gpu") val `maingpu`: String? = null,',
        ], body)

    def test_deprecated_response_aliases_read_their_replacement(self):
        schema = {"$defs": {"A": {"title": "A", "type": "object", "required": ["globalSteps", "global_steps"], "properties": {
            "globalSteps": {"type": "integer"},
            "global_steps": {"type": "integer", "deprecated": True, "x-replaced-by": "globalSteps"}}}}}
        text = TypeGraph(schema).render()
        body = text.split("data class A(")[1].split("\n}")[0].splitlines()[1:]
        self.assertEqual([
            '    @SerialName("globalSteps") val `globalSteps`: Long,',
            ') {',
            '    @Deprecated("Use globalSteps.", ReplaceWith("globalSteps"))',
            '    val `global_steps`: Long get() = `globalSteps`',
        ], body)
        self.assertNotIn('@SerialName("global_steps")', text)
        self.assertIn("@JsonIgnoreUnknownKeys\n@Serializable\ndata class A(", text)

    def test_only_classes_with_response_aliases_ignore_unknown_keys(self):
        schema = {"$defs": {"A": {"title": "A", "type": "object", "properties": {"value": {"type": "string"}}}}}
        self.assertNotIn("@JsonIgnoreUnknownKeys", TypeGraph(schema).render())

    def test_legacy_keys_fail_on_unknown_types_and_keys(self):
        schema = {"$defs": {"A": {"title": "A", "type": "object", "properties": {"ctxSize": {"type": "integer"}}}}}
        with self.assertRaisesRegex(ValueError, "unknown types"):
            TypeGraph(schema, legacy_keys={"B": {"ctx_size": "ctxSize"}})
        with self.assertRaisesRegex(ValueError, "missing"):
            TypeGraph(schema, legacy_keys={"A": {"n_ctx": "nCtx"}})

    def test_shared_type_needs_the_same_legacy_keys_everywhere(self):
        def request(title):
            return {"title": title, "type": "object", "properties": {"params": {
                "title": title + "Params", "type": "object", "properties": {"topP": {"type": "number"}}}}}
        schema = {"$defs": {"A": request("ARequest"), "B": request("BRequest")}}
        with self.assertRaisesRegex(ValueError, "differ"):
            TypeGraph(schema, legacy_keys={"ARequestParams": {"top_p": "topP"}})
        text = TypeGraph(schema, legacy_keys={"ARequestParams": {"top_p": "topP"},
                                              "BRequestParams": {"top_p": "topP"}}).render()
        self.assertEqual(1, text.count('@SerialName("top_p")'))

    def test_nullable_required_field_is_nullable(self):
        graph = TypeGraph({"$defs": {"A": {"title": "A", "type": "object", "properties": {"value": {"type": ["string", "null"]}}, "required": ["value"]}}})
        self.assertIn("val `value`: String?", graph.render())

    def test_deprecated_field_is_annotated(self):
        graph = TypeGraph({"$defs": {"A": {"title": "A", "type": "object", "properties": {
            "old": {"type": "string", "deprecated": True, "description": "Use new."},
            "new": {"type": "string"}}}}})
        text = graph.render()
        self.assertIn('    @Deprecated("Use new.")\n    @SerialName("old")', text)
        self.assertNotIn('@Deprecated("Use new.")\n    @SerialName("new")', text)

    def test_released_type_names_replace_new_names_of_their_kind(self):
        schema = {"$defs": {"A": {"title": "A", "type": "object", "properties": {
            "tileSize": {"type": "object", "properties": {"x": {"type": "integer"}}},
            "mainGpu": {"enum": ["auto"]}}}}}
        graph = TypeGraph(schema, released_names={"ATileSize": {"object": "ATile_size"},
                                                  "AMainGpu": {"enum": "AMaingpu"}})
        self.assertEqual({"A", "ATile_size", "AMaingpu"}, set(graph.types))
        self.assertIn("val `tileSize`: ATile_size? = null", graph.render())

    def test_released_type_name_that_matches_no_type_fails(self):
        schema = {"$defs": {"A": {"title": "A", "type": "object", "properties": {
            "tileSize": {"type": "object", "properties": {"x": {"type": "integer"}}}}}}}
        with self.assertRaisesRegex(ValueError, "match no type"):
            TypeGraph(schema, released_names={"ATileSize": {"union": "ATile_size"}})


if __name__ == "__main__":
    unittest.main()
