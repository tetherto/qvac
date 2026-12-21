#!/usr/bin/env python3
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import os

import gguf
import numpy as np


spec = importlib.util.spec_from_file_location(
    "convert_worldground3d", Path(__file__).with_name("convert-worldground3d.py")
)
converter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(converter)

stamp_spec = importlib.util.spec_from_file_location(
    "stamp_worldground3d_bundle", Path(__file__).with_name("stamp-worldground3d-bundle.py")
)
stamp = importlib.util.module_from_spec(stamp_spec)
stamp_spec.loader.exec_module(stamp)

merge_spec = importlib.util.spec_from_file_location(
    "merge_worldground3d_lora", Path(__file__).with_name("merge-worldground3d-lora.py")
)
merge = importlib.util.module_from_spec(merge_spec)
merge_spec.loader.exec_module(merge)

# WORLDGROUND3D_UPDATE_FIXTURE=1 rewrites only this SDK fixture. Keep it in
# sync with Fabric's engines/vision/test/fixtures/worldground3d-head-tiny.gguf
# so standalone Fabric tests and SDK tests exercise the same head.
TINY_HEAD = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "worldground3d-head-tiny.gguf"

CONFIG = {
    "bridge_width": 8,
    "bridge_layers": 2,
    "bridge_heads": 2,
    "bridge_intermediate_width": 16,
    "num_detection_queries": 4,
    "detection_point_num_frequencies": 3,
    "intrinsic_focal_scale": 0.7,
    "rotation_representation": "rotation_6d",
    "virtual_focal": 900.0,
    "init_depth": 3.0,
    "depth_scale": 1.0,
    "dim_scale": 1.0,
    "init_dims": [1.0, 1.0, 1.0],
    "center_offset_asinh_scale": 0.5,
    "center_offset_asinh_clamp": 4.0,
    "inference_topk": 100,
}
MANIFEST = {
    "format": "worldground3d-sidecar-v1",
    "qwen": {"selected_layer_ids": [1, 6, 11], "spec": {"text_width": 16, "image_token_id": 248056}},
}


def bf16_bytes(values):
    """Round-to-nearest-even float32 -> bfloat16, as little-endian bytes."""
    bits = np.asarray(values, dtype="<f4").view("<u4").astype(np.uint64)
    bits = (bits + 0x7FFF + ((bits >> 16) & 1)) >> 16
    return bits.astype("<u2").tobytes()


def write_safetensors(path, tensors, dtype="BF16"):
    header, blobs, offset = {}, [], 0
    for name, values in tensors.items():
        blob = bf16_bytes(values)
        header[name] = {"dtype": dtype, "shape": list(np.shape(values)), "data_offsets": [offset, offset + len(blob)]}
        blobs.append(blob)
        offset += len(blob)
    raw = json.dumps(header).encode()
    path.write_bytes(struct.pack("<Q", len(raw)) + raw + b"".join(blobs))


def bf16_values(values):
    raw = np.frombuffer(bf16_bytes(values), dtype="<u2")
    return (raw.astype(np.uint32) << 16).view(np.float32).reshape(np.shape(values))


def make_checkpoint(directory, tensors, config=CONFIG, manifest=MANIFEST):
    write_safetensors(directory / "worldground3d.safetensors", tensors)
    (directory / "worldground3d_config.json").write_text(json.dumps(config))
    (directory / "worldground3d_manifest.json").write_text(json.dumps(manifest))
    return hashlib.sha256((directory / "worldground3d.safetensors").read_bytes()).hexdigest()


TINY_CONFIG = {**CONFIG, "bridge_width": 8, "bridge_heads": 2, "bridge_intermediate_width": 16,
               "num_detection_queries": 4, "inference_topk": 4}
TINY_MANIFEST = {
    "format": "worldground3d-sidecar-v1",
    "qwen": {"selected_layer_ids": [1, 6], "spec": {"text_width": 16, "image_token_id": 248056}},
}


def tiny_sidecar(width=8, ffn=16, layers=2, hidden=16, selected=2, queries=4, frequencies=3,
                 camera=8, box=(8, 4), targetness=8, surface_ray=26, shapes_only=False):
    """A sidecar in upstream's layout (PyTorch [out, in] shapes), as the
    released worldground3d.safetensors names its tensors, plus one LoRA and
    one denoising tensor the converter drops. Filled with small seeded values."""
    encoding = 2 + 4 * frequencies
    shapes = {
        "bridge.context_fusion.projection.weight": (width, hidden * selected),
        "bridge.context_fusion.norm.weight": (width,),
    }
    for layer in range(layers):
        prefix = f"bridge.layers.{layer}."
        for attention in ("self_attention", "cross_attention"):
            shapes[f"{prefix}{attention}.in_proj_weight"] = (3 * width, width)
            shapes[f"{prefix}{attention}.in_proj_bias"] = (3 * width,)
            shapes[f"{prefix}{attention}.out_proj.weight"] = (width, width)
            shapes[f"{prefix}{attention}.out_proj.bias"] = (width,)
        for norm in ("self_norm", "cross_norm", "memory_norm", "ffn_norm"):
            shapes[f"{prefix}{norm}.weight"] = (width,)
        shapes[f"{prefix}ffn.gate_proj.weight"] = (ffn, width)
        shapes[f"{prefix}ffn.up_proj.weight"] = (ffn, width)
        shapes[f"{prefix}ffn.down_proj.weight"] = (width, ffn)
    shapes["bridge.output_norm.weight"] = (width,)
    shapes.update({
        "camera_intrinsics_head.0.weight": (hidden,),
        "camera_intrinsics_head.0.bias": (hidden,),
        "camera_intrinsics_head.1.weight": (camera, hidden),
        "camera_intrinsics_head.1.bias": (camera,),
        "camera_intrinsics_head.3.weight": (4, camera),
        "camera_intrinsics_head.3.bias": (4,),
    })
    for head, outputs in (("box2d_head", 4), ("reg3d_head", 12)):
        prefix = f"detection_head.{head}.net."
        shapes.update({
            f"{prefix}0.weight": (box[0], width), f"{prefix}0.bias": (box[0],),
            f"{prefix}2.weight": (box[1], box[0]), f"{prefix}2.bias": (box[1],),
            f"{prefix}4.weight": (outputs, box[1]), f"{prefix}4.bias": (outputs,),
        })
    shapes.update({
        "detection_head.targetness_head.net.0.weight": (targetness, width),
        "detection_head.targetness_head.net.0.bias": (targetness,),
        "detection_head.targetness_head.net.2.weight": (1, targetness),
        "detection_head.targetness_head.net.2.bias": (1,),
        "detr_query_builder.matching_point_projection.net.0.weight": (width, encoding),
        "detr_query_builder.matching_point_projection.net.0.bias": (width,),
        "detr_query_builder.matching_point_projection.net.2.weight": (width, width),
        "detr_query_builder.matching_point_projection.net.2.bias": (width,),
        "detr_query_builder.matching_query_table": (queries, width),
        "detr_query_builder.matching_reference_logits": (queries, 2),
        # The surface head: converted, not loaded by the addon.
        "query_surface_xyz.query.weight": (width,),
        "query_surface_xyz.query.bias": (width,),
        "query_surface_xyz.head.0.weight": (width, width + 32),
        "query_surface_xyz.head.0.bias": (width,),
        "query_surface_xyz.head.2.weight": (width, width),
        "query_surface_xyz.head.2.bias": (width,),
        "query_surface_xyz.head.4.weight": (3, width),
        "query_surface_xyz.head.4.bias": (3,),
        "query_surface_xyz.ray.0.weight": (32, surface_ray),
        "query_surface_xyz.ray.0.bias": (32,),
        "query_surface_xyz.ray.2.weight": (32, 32),
        "query_surface_xyz.ray.2.bias": (32,),
        # Dropped by the converter.
        "qwen.model.model.language_model.layers.0.mlp.down_proj.lora_A": (2, width),
        "detr_query_builder.dn_content_embedding": (width,),
    })
    if shapes_only:
        return shapes
    rng = np.random.default_rng(7)
    return {name: (rng.standard_normal(shape) * 0.1).astype(np.float32) for name, shape in shapes.items()}


def gguf_contents(path):
    """Every metadata value and every tensor's type, shape and bytes."""
    reader = gguf.GGUFReader(path)
    fields = {name: field.contents() for name, field in reader.fields.items() if not name.startswith("GGUF.")}
    tensors = {t.name: (int(t.tensor_type), [int(n) for n in t.shape], np.asarray(t.data).tobytes())
               for t in reader.tensors}
    return fields, tensors


class WorldGround3DConverterTest(unittest.TestCase):
    def test_digest_must_match(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "worldground3d.safetensors"
            path.write_bytes(b"sidecar")
            converter.verify_digest(path, hashlib.sha256(b"sidecar").hexdigest())
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                converter.verify_digest(path, "0" * 64)

    def test_reader_rejects_other_dtypes_and_truncated_tensors(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "x.safetensors"
            write_safetensors(path, {"a": np.zeros((2, 2))}, dtype="F16")
            with self.assertRaisesRegex(ValueError, "expected BF16"):
                list(converter.read_safetensors(path))
            raw = json.dumps({"a": {"dtype": "BF16", "shape": [2, 2], "data_offsets": [0, 6]}}).encode()
            path.write_bytes(struct.pack("<Q", len(raw)) + raw + b"\0" * 6)
            with self.assertRaisesRegex(ValueError, "does not match its shape"):
                list(converter.read_safetensors(path))

    def test_convert_drops_backbone_and_denoising_tensors(self):
        rng = np.random.default_rng(0)
        matrix = rng.standard_normal((4, 8)).astype(np.float32) * 1e-3
        bias = np.array([0.25, -1.5, 3.0, 1e-9], dtype=np.float32)
        tensors = {
            "bridge.context_fusion.projection.weight": matrix,
            "bridge.context_fusion.norm.weight": bias,
            "qwen.model.layers.0.mlp.down_proj.lora_A": matrix,
            "detr_query_builder.dn_label_embed.weight": matrix,
        }
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            digest = make_checkpoint(directory, tensors)
            for precision, matrix_type in (
                ("f32", gguf.GGMLQuantizationType.F32),
                ("f16", gguf.GGMLQuantizationType.F16),
            ):
                with self.subTest(precision=precision):
                    output = directory / f"head-{precision}.gguf"
                    args = argparse.Namespace(checkpoint=directory, precision=precision, output=output)
                    with patch.object(converter, "SIDECAR_SHA256", digest), patch.object(converter, "EXPECTED_TENSORS", 2):
                        kept, dropped, _ = converter.convert(args)
                    self.assertEqual((kept, dropped), (2, 2))
                    reader = gguf.GGUFReader(output)
                    found = {t.name: t for t in reader.tensors}
                    self.assertEqual(
                        set(found), {"bridge.context_fusion.projection.weight", "bridge.context_fusion.norm.weight"}
                    )
                    weight = found["bridge.context_fusion.projection.weight"]
                    norm = found["bridge.context_fusion.norm.weight"]
                    self.assertEqual(weight.tensor_type, matrix_type)
                    self.assertEqual(norm.tensor_type, gguf.GGMLQuantizationType.F32)
                    want = bf16_values(matrix)
                    if precision == "f16":
                        want = want.astype(np.float16).astype(np.float32)
                    np.testing.assert_array_equal(np.asarray(weight.data, np.float32).reshape(4, 8), want)
                    np.testing.assert_array_equal(np.asarray(norm.data), bf16_values(bias))

                    field = lambda key: reader.get_field(f"worldground3d.{key}").contents()
                    self.assertEqual(reader.get_field("general.architecture").contents(), "worldground3d")
                    self.assertEqual(field("bundle_id"), converter.BUNDLE_ID)
                    self.assertEqual(field("qwen.hf_output_layer_ids"), [1, 6, 11])
                    self.assertEqual(field("qwen.layer_inp_ids"), [2, 7, 12])
                    self.assertEqual(field("decoder.queries"), 4)
                    self.assertAlmostEqual(field("decoder.rms_norm_eps"), float(np.finfo(np.float32).eps))
                    self.assertEqual(field("prompt.prefix"), "<|im_start|>user\n<|vision_start|>")
                    self.assertEqual(field("box.rotation"), "rotation_6d")

    def test_convert_refuses_wrong_tensor_count_and_format(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            digest = make_checkpoint(directory, {"bridge.a.weight": np.ones((2, 2))})
            args = argparse.Namespace(checkpoint=directory, precision="f16", output=directory / "out.gguf")
            with patch.object(converter, "SIDECAR_SHA256", digest):
                with self.assertRaisesRegex(ValueError, "head tensors"):
                    converter.convert(args)
                self.assertFalse(args.output.exists())
                (directory / "worldground3d_manifest.json").write_text(json.dumps({**MANIFEST, "format": "v2"}))
                with self.assertRaisesRegex(ValueError, "unsupported sidecar format"):
                    converter.convert(args)

    def test_convert_refuses_long_names(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            digest = make_checkpoint(directory, {"bridge." + "a" * 64: np.ones((2, 2))})
            args = argparse.Namespace(checkpoint=directory, precision="f16", output=directory / "out.gguf")
            with patch.object(converter, "SIDECAR_SHA256", digest):
                with self.assertRaisesRegex(ValueError, "name too long"):
                    converter.convert(args)

    def test_tiny_head_matches_the_native_fixture(self):
        # Fabric's engines/vision/test/unit/worldground3d_test.cpp loads
        # this head when the SDK runs the native suite.
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            tensors = tiny_sidecar()
            digest = make_checkpoint(directory, tensors, TINY_CONFIG, TINY_MANIFEST)
            output = directory / "head.gguf"
            args = argparse.Namespace(checkpoint=directory, precision="f16", output=output)
            kept_count = sum(not name.startswith(converter.DROP_PREFIXES) for name in tensors)
            with patch.object(converter, "SIDECAR_SHA256", digest), \
                    patch.object(converter, "EXPECTED_TENSORS", kept_count):
                kept, dropped, _ = converter.convert(args)
            self.assertEqual((kept, dropped), (kept_count, 2))
            if os.environ.get("WORLDGROUND3D_UPDATE_FIXTURE") == "1":
                TINY_HEAD.write_bytes(output.read_bytes())
            self.assertEqual(gguf_contents(output), gguf_contents(TINY_HEAD),
                             "the converter output differs from the fixture; "
                             "regenerate with WORLDGROUND3D_UPDATE_FIXTURE=1, sync the "
                             "Fabric fixture and rerun the native tests")

    def test_tiny_sidecar_follows_the_upstream_layout(self):
        # The layout of the released sidecar, at its own sizes: the tiny
        # sidecar's generator has to reproduce its names and shapes.
        real = tiny_sidecar(width=1024, ffn=4096, layers=6, hidden=2048, selected=5, queries=600,
                            frequencies=8, camera=256, box=(512, 256), targetness=512, surface_ray=26,
                            shapes_only=True)
        self.assertEqual(len([n for n in real if not n.startswith(converter.DROP_PREFIXES)]),
                         converter.EXPECTED_TENSORS)
        self.assertEqual(real["bridge.context_fusion.projection.weight"], (1024, 10240))
        self.assertEqual(real["detr_query_builder.matching_point_projection.net.0.weight"], (1024, 34))
        self.assertEqual(real["query_surface_xyz.head.0.weight"], (1024, 1056))
        self.assertEqual(real["camera_intrinsics_head.1.weight"], (256, 2048))

    def test_f16_storage_rejects_overflow(self):
        with self.assertRaisesRegex(ValueError, "F16 range"):
            converter.to_storage("w", np.full((2, 2), 1e6, np.float32), "f16")


class WorldGround3DLoraMergeTest(unittest.TestCase):
    # The torch-free checks of merge-worldground3d-lora.py; the fold itself
    # needs the checkpoint and PyTorch.
    @staticmethod
    def sidecar_names(drop=None):
        modules = [f"model.language_model.layers.{i}.mlp.up_proj" for i in range(186)]
        modules += [f"model.visual.blocks.{i}.attn.qkv" for i in range(96)]
        modules += ["model.visual.merger.linear_fc1", "model.visual.merger.linear_fc2"]
        names = ["bridge.output_norm.weight", "qwen.model.lm_head.weight"]
        for module in modules:
            names += [f"qwen.model.{module}.lora_A", f"qwen.model.{module}.lora_B"]
        return [n for n in names if n != drop], set(modules)

    def test_lora_modules_need_every_group_and_pair(self):
        names, modules = self.sidecar_names()
        self.assertEqual(merge.lora_modules(names), modules)
        merger, _ = self.sidecar_names(drop="qwen.model.model.visual.merger.linear_fc2.lora_A")
        with self.assertRaisesRegex(ValueError, "pair is incomplete"):
            merge.lora_modules(merger)
        no_merger = [n for n in names if ".merger." not in n]
        with self.assertRaisesRegex(ValueError, "expected LoRA layers"):
            merge.lora_modules(no_merger)

    def test_fold_matches_alpha_over_rank_and_the_sidecar(self):
        self.assertEqual(merge.lora_scale({"qwen": {"lora": {"alpha": 64.0, "rank": 16}}}), 4.0)
        a = np.arange(6, dtype=np.float64).reshape(2, 3)
        b = np.arange(8, dtype=np.float64).reshape(4, 2)
        np.testing.assert_array_equal(merge.lora_delta(a, b, 4.0), (b @ a) * 4.0)

        _, modules = self.sidecar_names()
        folded = dict.fromkeys(modules, 4.0)
        merge.check_folded(folded, modules, 4.0)
        with self.assertRaisesRegex(ValueError, "missing=.*merger"):
            merge.check_folded({m: 4.0 for m in modules if ".merger." not in m}, modules, 4.0)
        with self.assertRaisesRegex(ValueError, "extra="):
            merge.check_folded({**folded, "model.lm_head": 4.0}, modules, 4.0)
        with self.assertRaisesRegex(ValueError, "not alpha/rank"):
            merge.check_folded({**folded, "model.visual.merger.linear_fc1": 64.0}, modules, 4.0)


def write_gguf(path, arch, extra=None):
    writer = gguf.GGUFWriter(str(path), arch=arch)
    for key, value in (extra or {}).items():
        writer.add_string(key, value)
    writer.add_tensor("token_embd.weight", np.arange(6, dtype=np.float32).reshape(2, 3))
    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_tensors_to_file()
    writer.close()


class WorldGround3DStampTest(unittest.TestCase):
    def test_stamp_adds_the_bundle_keys_and_keeps_the_tensors(self):
        with tempfile.TemporaryDirectory() as directory:
            src, dst = Path(directory) / "in.gguf", Path(directory) / "out.gguf"
            write_gguf(src, "qwen35")
            self.assertEqual(stamp.stamp(src, dst), "qwen35")
            reader = gguf.GGUFReader(dst)
            field = lambda key: reader.get_field(f"worldground3d.{key}").contents()
            self.assertEqual(field("bundle_id"), converter.BUNDLE_ID)
            self.assertEqual(field("source.revision"), converter.HF_REVISION)
            self.assertEqual(field("source.sidecar_sha256"), converter.SIDECAR_SHA256)
            self.assertEqual(field("source.backbone_sha256"), converter.BACKBONE_SHA256)
            (tensor,) = reader.tensors
            np.testing.assert_array_equal(np.asarray(tensor.data).reshape(2, 3),
                                          np.arange(6, dtype=np.float32).reshape(2, 3))
            # Stamping a stamped file again is allowed: the keys are the same.
            stamp.stamp(dst, Path(directory) / "again.gguf")

    def test_stamp_refuses_other_architectures_bundles_and_in_place(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            write_gguf(directory / "llama.gguf", "llama")
            with self.assertRaisesRegex(ValueError, "unexpected architecture"):
                stamp.stamp(directory / "llama.gguf", directory / "out.gguf")
            write_gguf(directory / "other.gguf", "clip", {"worldground3d.bundle_id": "0" * 64})
            with self.assertRaisesRegex(ValueError, "different bundle id"):
                stamp.stamp(directory / "other.gguf", directory / "out.gguf")
            write_gguf(directory / "clip.gguf", "clip")
            with self.assertRaisesRegex(ValueError, "must differ"):
                stamp.stamp(directory / "clip.gguf", directory / "clip.gguf")


if __name__ == "__main__":
    unittest.main()
