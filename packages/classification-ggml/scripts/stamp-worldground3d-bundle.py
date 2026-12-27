#!/usr/bin/env python3
"""Stamp the WorldGround3D bundle id into a text or mmproj GGUF.

The head GGUF gets worldground3d.bundle_id from convert-worldground3d.py; the
text and mmproj GGUFs come from Fabric's convert_hf_to_gguf.py and get the
same key here, so the runtime can refuse a mixed set. llama-quantize copies
the key into every quantized text file.

The stamp asserts provenance; it does not verify it. The id stands for the
pinned sidecar and backbone, whose digests merge-worldground3d-lora.py and
convert-worldground3d.py check. Stamp only GGUFs converted from that merge's
output: this script cannot tell them from any other qwen35 or clip file.

Usage: python stamp-worldground3d-bundle.py <in.gguf> <out.gguf>
"""

import importlib.util
import sys
from pathlib import Path

import gguf
from gguf.scripts.gguf_new_metadata import MetadataDetails, copy_with_new_metadata

spec = importlib.util.spec_from_file_location(
    "convert_worldground3d", Path(__file__).with_name("convert-worldground3d.py")
)
converter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(converter)

STAMPED_ARCHITECTURES = ("qwen35", "clip")


def stamp(src, dst):
    """Copy src to dst with the bundle keys added; returns the architecture."""
    src, dst = Path(src), Path(dst)
    if src.resolve() == dst.resolve():
        raise ValueError("output must differ from input")
    reader = gguf.GGUFReader(src, "r")
    arch = reader.get_field(gguf.Keys.General.ARCHITECTURE).contents()
    if arch not in STAMPED_ARCHITECTURES:
        raise ValueError(f"unexpected architecture {arch}")
    existing = reader.get_field(f"{converter.ARCH}.bundle_id")
    if existing is not None and existing.contents() != converter.BUNDLE_ID:
        raise ValueError("file already carries a different bundle id")
    string = gguf.GGUFValueType.STRING
    new = {
        f"{converter.ARCH}.bundle_id": MetadataDetails(string, converter.BUNDLE_ID),
        f"{converter.ARCH}.source.revision": MetadataDetails(string, converter.HF_REVISION),
        f"{converter.ARCH}.source.sidecar_sha256": MetadataDetails(string, converter.SIDECAR_SHA256),
        f"{converter.ARCH}.source.backbone_sha256": MetadataDetails(string, converter.BACKBONE_SHA256),
    }
    writer = gguf.GGUFWriter(dst, arch=arch, endianess=reader.endianess)
    alignment = reader.get_field(gguf.Keys.General.ALIGNMENT)
    if alignment is not None:
        writer.data_alignment = alignment.contents()
    copy_with_new_metadata(reader, writer, new, [])
    return arch


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__.strip().splitlines()[-1])
    try:
        arch = stamp(sys.argv[1], sys.argv[2])
    except ValueError as error:
        sys.exit(str(error))
    print(f"wrote {sys.argv[2]} ({arch}), bundle {converter.BUNDLE_ID[:16]}")


if __name__ == "__main__":
    main()
