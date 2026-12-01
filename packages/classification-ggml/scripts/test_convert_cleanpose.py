#!/usr/bin/env python3
import hashlib
import importlib.util
import io
from pathlib import Path
import pickle
import struct
import tempfile
import unittest
import zipfile

import numpy as np


spec = importlib.util.spec_from_file_location(
    "convert_cleanpose", Path(__file__).with_name("convert-cleanpose.py")
)
converter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(converter)


class CleanPoseConverterTest(unittest.TestCase):
    def test_digest_must_match(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "checkpoint"
            path.write_bytes(b"checkpoint")
            digest = hashlib.sha256(b"checkpoint").hexdigest()
            self.assertEqual(converter.verify_digest(path, digest, "Checkpoint"), digest)
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                converter.verify_digest(path, "0" * 64, "Checkpoint")

    def test_disallows_unrecognized_pickle_globals(self):
        stream = io.BytesIO(b"cos\nsystem\n.")
        with self.assertRaisesRegex(pickle.UnpicklingError, "Unexpected checkpoint global"):
            converter.TensorReader(stream, np, bank=True).load()

    def test_bank_storage_and_view_bounds(self):
        reader = converter.TensorReader(io.BytesIO(), np, bank=True)
        values = np.arange(512, dtype="<f4")
        records = (
            0x1950A86A20F9469CFC6C,
            1001,
            {"protocol_version": 1001, "little_endian": True},
            ("<f4", "1", len(values)),
            ["1"],
        )
        data = b"".join(pickle.dumps(record, protocol=2) for record in records)
        data += struct.pack("<Q", len(values)) + values.tobytes()
        storage = reader.read_bank_storage(data)
        np.testing.assert_array_equal(
            reader.read_tensor(storage, 256, (1, 256), (256, 1), False, {}),
            values[256:],
        )
        with self.assertRaisesRegex(ValueError, "exceeds"):
            reader.read_tensor(storage, 257, (1, 256), (256, 1), False, {})
        with self.assertRaisesRegex(ValueError, "storage size"):
            reader.read_bank_storage(data[:-1])

    def test_checkpoint_tensor_is_loaded_in_row_major_order(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "weights.pt"
            values = np.arange(6, dtype="<f4").reshape((2, 3))
            descriptors = {
                "estimator.some.weight": (("<f4", "0", 6), 0, (2, 3), (3, 1)),
                "pointnet2ulip": (("<f4", "1", 1), 0, (1,), (1,)),
            }
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("archive/data.pkl", pickle.dumps(descriptors))
                archive.writestr("archive/data/0", values.tobytes())
            tensors = dict(converter.read_checkpoint(path, np))
            self.assertEqual(list(tensors), ["pose.some.weight"])
            np.testing.assert_array_equal(tensors["pose.some.weight"], values)

    def test_names_fit_ggml_limit(self):
        original = "FD_Encoder.cross_attn_layer.attn_blocks.0.multihead_attn.in_proj_weight"
        self.assertEqual(
            converter.tensor_name(original),
            "frontdoor.cross_attn_layer.layers.0.mha.in_proj_weight",
        )
        self.assertIsNone(converter.tensor_name("pts_extractor.bn.num_batches_tracked"))
        with self.assertRaisesRegex(ValueError, "GGML limit"):
            converter.tensor_name("rgb_extractor." + "a" * 64)

    def test_publish_preserves_an_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            temporary = Path(directory) / "temporary"
            output = Path(directory) / "output"
            temporary.write_bytes(b"first")
            converter.publish(temporary, output)
            self.assertEqual(output.read_bytes(), b"first")
            second = Path(directory) / "second"
            second.write_bytes(b"second")
            with self.assertRaises(FileExistsError):
                converter.publish(second, output)
            self.assertEqual(output.read_bytes(), b"first")


if __name__ == "__main__":
    unittest.main()
