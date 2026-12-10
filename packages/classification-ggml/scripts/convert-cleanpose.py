#!/usr/bin/env python3
"""Convert one official CleanPose checkpoint and its feature bank to GGUF.

Requires Python 3.11+, NumPy and gguf-py. The reader accepts only the pinned
release files and does not import PyTorch or execute upstream model code.
"""

import argparse
from collections import OrderedDict
import errno
import hashlib
import io
import math
import os
import pickle
from pathlib import Path
import shutil
import struct
import tempfile
import zipfile

SOURCE_REVISION = "904eea29af6a5f235d6bbba76e04099f9dd8412d"
SOURCE_ARCHIVE = "https://drive.google.com/file/d/1JayhnaGBPBsp-wmjGcoPF5_Nka04ETng/view"
PROFILES = {
    "real275": (
        6, 80,
        "32dcd2a83a405d13508ec4dbf118d209619c9ac06c6ced8e53874e793694b5d0",
        "e2515867bb407cd182a8075f05a62bd8633b8fe4ee00c0d199ae8c7d9c9da1fe",
    ),
    "housecat6d": (
        10, 100,
        "8d2535dbfd38c4ccad39c2396bc6d4f6d9e2c01de8ae1ae33b218d27078392f8",
        "9a1f89dd6065ebab35ff5cc09206402aa8204a0ae617587972568483fef43074",
    ),
}
TENSOR_PREFIXES = {
    "rgb_extractor": "rgb",
    "feature_mlp": "rgb_proj",
    "pts_extractor": "point",
    "IAKD": "keypoint",
    "GAFA": "geometry",
    "FD_Encoder": "frontdoor",
    "nocs_predictor": "nocs",
    "estimator": "pose",
}


class TensorReader(pickle.Unpickler):
    """Resolve only the record types used by the pinned release."""

    def __init__(self, source, np, bank=False):
        super().__init__(source)
        self.np = np
        self.bank = bank

    def find_class(self, module, name):
        handlers = {
            ("torch", "FloatStorage"): "<f4",
            ("torch", "LongStorage"): "<i8",
            ("torch._utils", "_rebuild_tensor_v2"): self.read_tensor,
            ("collections", "OrderedDict"): OrderedDict,
        }
        if self.bank:
            handlers["torch.storage", "_load_from_bytes"] = self.read_bank_storage
        try:
            return handlers[module, name]
        except KeyError:
            raise pickle.UnpicklingError(f"Unexpected checkpoint global {module}.{name}") from None

    def persistent_load(self, token):
        if self.bank or type(token) is not tuple or len(token) not in (5, 6):
            raise pickle.UnpicklingError("Unexpected storage reference")
        kind, dtype, key, location, count, *view = token
        if (kind != "storage" or dtype not in ("<f4", "<i8")
                or not isinstance(key, str) or not key.isascii() or not key.isdecimal()
                or location not in ("cpu", "cuda:0") or type(count) is not int
                or not 1 <= count <= 2**25 or view not in ([], [None])):
            raise pickle.UnpicklingError("Invalid storage reference")
        return dtype, key, count

    def read_bank_storage(self, payload):
        if type(payload) is not bytes or len(payload) > 64 * 1024:
            raise ValueError("Invalid feature-bank storage record")
        stream = io.BytesIO(payload)
        if TensorReader(stream, self.np).load() != 0x1950A86A20F9469CFC6C:
            raise ValueError("Invalid legacy storage header")
        version = TensorReader(stream, self.np).load()
        info = TensorReader(stream, self.np).load()
        if version != 1001 or info.get("protocol_version") != version or info.get("little_endian") is not True:
            raise ValueError("Unsupported legacy storage version")
        dtype, key, count = TensorReader(stream, self.np).load()
        if dtype != "<f4" or TensorReader(stream, self.np).load() != [key]:
            raise ValueError("Invalid feature-bank storage index")
        data = stream.read()
        if len(data) != 8 + count * 4 or struct.unpack_from("<Q", data)[0] != count:
            raise ValueError("Invalid feature-bank storage size")
        return self.np.frombuffer(data, dtype="<f4", offset=8)

    def read_tensor(self, storage, offset, shape, stride, requires_grad, hooks):
        if type(offset) is not int or offset < 0 or requires_grad or hooks:
            raise ValueError("Invalid tensor record")
        if (type(shape) is not tuple or type(stride) is not tuple or len(shape) != len(stride)
                or len(shape) > 4 or any(type(n) is not int or n <= 0 for n in shape)
                or any(type(n) is not int or n < 0 for n in stride)):
            raise ValueError("Invalid tensor shape or strides")
        if not self.bank:
            return storage, offset, shape, stride
        if shape != (1, 256) or stride != (256, 1):
            raise ValueError("Unexpected feature-bank vector layout")
        if type(storage) is not self.np.ndarray or offset + 256 > storage.size:
            raise ValueError("Feature-bank vector exceeds its storage")
        return storage[offset : offset + 256].copy()


def verify_digest(source, expected, description):
    with source.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != expected:
        raise ValueError(f"{description} SHA-256 does not match the selected official checkpoint pair")
    return actual


def tensor_name(name):
    if (name == "pointnet2ulip" or name.startswith(("projector_pts.", "reconstructor."))
            or name.endswith(".num_batches_tracked")):
        return None
    prefix, suffix = name.split(".", 1)
    if prefix not in TENSOR_PREFIXES:
        raise ValueError(f"Unexpected checkpoint tensor: {name}")
    suffix = (
        suffix.replace("attn_blocks", "layers")
        .replace("GAFA_blocks", "layers")
        .replace("multihead_attn", "mha")
    )
    result = f"{TENSOR_PREFIXES[prefix]}.{suffix}"
    if len(result.encode("ascii")) >= 64:
        raise ValueError(f"Tensor name exceeds the GGML limit: {result}")
    return result


def read_feature_bank(path, categories, vectors_per_category, np):
    with path.open("rb") as source:
        bank = TensorReader(source, np, bank=True).load()
        if source.read(1):
            raise ValueError("Trailing data in feature bank")
    if type(bank) is not list or len(bank) != categories:
        raise ValueError("Unexpected feature-bank category count")
    if any(type(category) is not list or len(category) != vectors_per_category for category in bank):
        raise ValueError("Unexpected feature-bank vector count")
    array = np.asarray(bank, dtype=np.float32)
    if array.shape != (categories, vectors_per_category, 256) or not np.isfinite(array).all():
        raise ValueError("Invalid feature-bank tensor")
    return array


def read_checkpoint(path, np):
    with zipfile.ZipFile(path) as archive:
        with archive.open("archive/data.pkl") as source:
            state = TensorReader(source, np).load()
        for key, (storage, offset, shape, stride) in state.items():
            name = tensor_name(key)
            if name is None:
                continue
            dtype, storage_id, count = storage
            expected_stride = tuple(math.prod(shape[i + 1 :]) for i in range(len(shape)))
            if dtype != "<f4" or stride != expected_stride or offset + math.prod(shape) > count:
                raise ValueError(f"Unexpected checkpoint tensor layout: {key}")
            data = archive.read(f"archive/data/{storage_id}")
            if len(data) != count * 4:
                raise ValueError(f"Invalid tensor storage size: {key}")
            array = np.frombuffer(data, dtype="<f4", count=math.prod(shape), offset=offset * 4)
            yield name, array.reshape(shape)


def publish(temporary, output):
    try:
        os.link(temporary, output)
        return
    except FileExistsError:
        raise
    except OSError as error:
        if error.errno not in {errno.ENOSYS, errno.ENOTSUP, errno.EPERM, errno.EXDEV} and \
                getattr(error, "winerror", None) not in {1, 50, 1314}:
            raise
    with temporary.open("rb") as source:
        destination = output.open("xb")
        try:
            with destination:
                shutil.copyfileobj(source, destination, 8 * 1024 * 1024)
        except BaseException:
            output.unlink()
            raise


def convert(args):
    import gguf
    import numpy as np

    if args.output.exists():
        raise FileExistsError(args.output)
    categories, vectors, checkpoint_sha, bank_sha = PROFILES[args.profile]
    verify_digest(args.checkpoint, checkpoint_sha, "Checkpoint")
    verify_digest(args.feature_bank, bank_sha, "Feature bank")
    bank = read_feature_bank(args.feature_bank, categories, vectors, np)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    fd, path = tempfile.mkstemp(prefix=args.output.name + ".", suffix=".tmp", dir=args.output.parent)
    os.close(fd)
    temporary = Path(path)
    writer = None
    try:
        writer = gguf.GGUFWriter(str(temporary), "cleanpose", use_temp_file=True)
        writer.add_name(f"CleanPose {args.profile}")
        writer.add_string("cleanpose.profile", args.profile)
        writer.add_string("cleanpose.precision", args.precision)
        writer.add_string("cleanpose.source.archive", SOURCE_ARCHIVE)
        writer.add_string("cleanpose.source.revision", SOURCE_REVISION)
        writer.add_string("cleanpose.source.checkpoint_sha256", checkpoint_sha)
        writer.add_string("cleanpose.source.feature_bank_sha256", bank_sha)
        writer.add_uint32("cleanpose.format_version", 1)
        writer.add_uint32("cleanpose.categories", categories)
        writer.add_uint32("cleanpose.bank_vectors_per_category", vectors)
        writer.add_uint32("cleanpose.bank_sample_count", 12)
        writer.add_uint32("cleanpose.image_size", 224)
        writer.add_uint32("cleanpose.point_count", 1024)
        writer.add_uint32("cleanpose.keypoint_count", 96)
        writer.add_tensor("feature_bank", bank)
        names = {"feature_bank"}
        for name, array in read_checkpoint(args.checkpoint, np):
            if name in names:
                raise ValueError(f"Duplicate GGUF tensor name: {name}")
            names.add(name)
            if not np.isfinite(array).all():
                raise ValueError(f"Non-finite tensor: {name}")
            if name.startswith("rgb.blocks.") and name.endswith(".weight") and array.ndim == 2:
                if args.precision == "f16":
                    array = array.astype(np.float16)
                elif args.precision == "q8_0":
                    qtype = gguf.GGMLQuantizationType.Q8_0
                    writer.add_tensor(name, gguf.quantize(array, qtype), raw_dtype=qtype)
                    continue
            writer.add_tensor(name, array)
        writer.write_header_to_file()
        writer.write_kv_data_to_file()
        writer.write_tensors_to_file()
        writer.close()
        publish(temporary, args.output)
    finally:
        if writer is not None:
            writer.close()
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", required=True, choices=PROFILES)
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--feature-bank", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--precision", choices=("f32", "f16", "q8_0"), default="f32")
    convert(parser.parse_args())


if __name__ == "__main__":
    main()
