import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("generate_contract", Path(__file__).with_name("generate-contract.py"))
generate_contract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generate_contract)


def model(name, **extra):
    return {
        "name": name, "src": "registry://s3/m.gguf", "registryPath": "m.gguf", "registrySource": "s3",
        "blobCoreKey": "k", "blobBlockOffset": 0, "blobBlockLength": 1, "blobByteOffset": 2,
        "modelId": "m.gguf", "expectedSize": 3, "sha256Checksum": "c", "addon": "parakeet",
        "engine": "parakeet-transcription", "quantization": "f16", "params": "0.6B", **extra,
    }


class ModelsRegistryTest(unittest.TestCase):
    def test_alias_is_deprecated_and_stays_in_all(self):
        text = generate_contract.render_models_registry({
            "NEW": model("NEW"),
            "OLD": model("OLD", deprecated=True, replacedBy="NEW"),
        })
        self.assertIn(
            '    @Deprecated("Use NEW. Loads the same model.", ReplaceWith("NEW"))\n'
            "    val OLD = ModelConstant(\n",
            text,
        )
        self.assertNotIn(")\n    val NEW = ModelConstant(", text)
        self.assertIn('    @Suppress("DEPRECATION")\n    val all: List<ModelConstant> = listOf(\n'
                      "        NEW,\n        OLD,\n    )", text)

    def test_catalog_without_aliases_needs_no_suppression(self):
        text = generate_contract.render_models_registry({"NEW": model("NEW")})
        self.assertNotIn("@Deprecated", text)
        self.assertNotIn("@Suppress", text)

    def test_alias_without_canonical_replacement_fails(self):
        for catalog in (
            {"OLD": model("OLD", deprecated=True, replacedBy="MISSING")},
            {"OLD": model("OLD", deprecated=True)},
            {"OLDER": model("OLDER", deprecated=True, replacedBy="OLD"),
             "OLD": model("OLD", deprecated=True, replacedBy="OLDER")},
        ):
            with self.assertRaisesRegex(ValueError, "Deprecated model constant OLD"):
                generate_contract.render_models_registry(catalog)


if __name__ == "__main__":
    unittest.main()
