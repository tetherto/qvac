#!/usr/bin/env python3

import errno
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import gguf
import numpy as np


spec = importlib.util.spec_from_file_location(
    "convert_rtmdet_ins", Path(__file__).with_name("convert-rtmdet-ins.py")
)
converter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(converter)


class RTMDetConverterTest(unittest.TestCase):
    def test_shared_detection_tower_is_written_once(self):
        prefix = "head.cls_convs.0.0"
        state = {
            f"{prefix}.conv.weight": np.ones((1, 1, 1, 1), np.float32),
            f"{prefix}.bn.weight": np.ones(1, np.float32),
            f"{prefix}.bn.bias": np.zeros(1, np.float32),
            f"{prefix}.bn.running_mean": np.zeros(1, np.float32),
            f"{prefix}.bn.running_var": np.ones(1, np.float32),
        }
        state.update({name.replace(".cls_convs.", ".reg_convs."): data
                      for name, data in state.items()})
        self.assertEqual(set(converter.inference_tensors(state)),
                         {f"{prefix}.weight", f"{prefix}.bias"})
        state["head.reg_convs.0.0.bn.bias"] = np.ones(1, np.float32)
        with self.assertRaisesRegex(ValueError, "regression tower differs"):
            converter.inference_tensors(state)

    def test_batch_norm_fold_matches_unfused_convolution(self):
        weight = np.array([3, -2, 1, 4], dtype=np.float32).reshape(2, 2, 1, 1)
        gamma, beta, mean, variance = np.array(
            [[2, -3], [1, 2], [4, -2], [4, 9]], dtype=np.float32
        )
        inputs = np.array([[3, 5], [-2, 4]], dtype=np.float32)
        convolution = weight[:, :, 0, 0] @ inputs
        expected = gamma[:, None] * (convolution - mean[:, None]) / np.sqrt(
            variance[:, None] + converter.BN_EPSILON
        ) + beta[:, None]
        state = {
            "neck.blocks.0.conv2.depthwise_conv.conv.weight": weight,
            "neck.blocks.0.conv2.depthwise_conv.bn.weight": gamma,
            "neck.blocks.0.conv2.depthwise_conv.bn.bias": beta,
            "neck.blocks.0.conv2.depthwise_conv.bn.running_mean": mean,
            "neck.blocks.0.conv2.depthwise_conv.bn.running_var": variance,
            "neck.blocks.0.conv2.depthwise_conv.bn.num_batches_tracked": np.array(0),
        }
        tensors = converter.inference_tensors(state)
        prefix = "neck.blocks.0.conv2.depthwise"
        self.assertEqual(set(tensors), {f"{prefix}.weight", f"{prefix}.bias"})
        actual = tensors[f"{prefix}.weight"][:, :, 0, 0] @ inputs
        actual += tensors[f"{prefix}.bias"][:, None]
        np.testing.assert_allclose(actual, expected, rtol=1e-6)

    def test_invalid_checkpoint_and_tensor_layouts_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "untrusted.pt"
            path.write_bytes(b"not the pinned checkpoint")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                converter.load_checkpoint(path)
        with self.assertRaisesRegex(ValueError, "Missing batch normalization"):
            converter.inference_tensors({"conv.conv.weight": np.ones((1, 1, 1, 1), np.float32)})
        with self.assertRaisesRegex(ValueError, "Unexpected checkpoint tensors"):
            converter.inference_tensors({"unexpected": np.zeros(1, np.float32)})
        with self.assertRaisesRegex(ValueError, "Invalid or duplicate inference tensor"):
            converter.inference_tensors({
                "predict.weight": np.full((1, 1, 1, 1), np.nan, np.float32),
                "predict.bias": np.zeros(1, np.float32),
            })

    def test_gguf_round_trip_and_no_overwrite(self):
        tensors = {
            "predict.weight": np.arange(6, dtype=np.float32).reshape(2, 3, 1, 1),
            "predict.bias": np.array([1.25, -0.5], dtype=np.float32),
        }
        with tempfile.TemporaryDirectory() as directory:
            for precision, storage_type in (
                ("f16", gguf.GGMLQuantizationType.F16),
                ("f32", gguf.GGMLQuantizationType.F32),
            ):
                with self.subTest(precision=precision):
                    output = Path(directory) / f"{precision}.gguf"
                    converter.write_gguf(output, tensors, precision)
                    self.check_gguf(output, tensors, precision, storage_type)
                    with self.assertRaises(FileExistsError):
                        converter.write_gguf(output, tensors, precision)
                    self.check_gguf(output, tensors, precision, storage_type)

    def test_publication_without_hard_links(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "temporary.gguf"
            output = Path(directory) / "published.gguf"
            source.write_bytes(b"GGUF fixture")
            with patch.object(converter.os, "link",
                              side_effect=OSError(errno.ENOTSUP, "no hard links")):
                converter.publish(source, output)
                self.assertEqual(output.read_bytes(), source.read_bytes())
                with self.assertRaises(FileExistsError):
                    converter.publish(source, output)
                self.assertEqual(output.read_bytes(), source.read_bytes())

    def test_failed_fallback_removes_partial_output(self):
        def partial_copy(source, destination, length):
            destination.write(source.read(4))
            raise OSError(errno.ENOSPC, "disk full")

        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "temporary.gguf"
            output = Path(directory) / "published.gguf"
            source.write_bytes(b"GGUF fixture")
            with patch.object(converter.os, "link",
                              side_effect=OSError(errno.ENOTSUP, "no hard links")), \
                    patch.object(converter.shutil, "copyfileobj", side_effect=partial_copy):
                with self.assertRaisesRegex(OSError, "disk full"):
                    converter.publish(source, output)
            self.assertFalse(output.exists())
            self.assertEqual(source.read_bytes(), b"GGUF fixture")

    def check_gguf(self, output, expected, precision, storage_type):
        reader = gguf.GGUFReader(output)
        self.assertEqual(reader.get_field("general.architecture").contents(), "rtmdet-ins")
        self.assertEqual(reader.get_field("general.license").contents(), "Apache-2.0")
        self.assertEqual(reader.get_field("rtmdet-ins.format_version").contents(), 1)
        self.assertEqual(reader.get_field("rtmdet-ins.image_size").contents(), 640)
        self.assertEqual(reader.get_field("rtmdet-ins.class_count").contents(), 80)
        self.assertEqual(reader.get_field("rtmdet-ins.precision").contents(), precision)
        self.assertEqual(
            reader.get_field("rtmdet-ins.source.sha256").contents(), converter.CHECKPOINT_SHA256
        )
        self.assertEqual(len(reader.tensors), 2)
        for tensor in reader.tensors:
            self.assertEqual(
                tensor.tensor_type,
                storage_type if tensor.name.endswith(".weight") else gguf.GGMLQuantizationType.F32,
            )
            np.testing.assert_array_equal(tensor.data, expected[tensor.name])


if __name__ == "__main__":
    unittest.main()
