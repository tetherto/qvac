"""Generate the desktop test prefix from the tensor layout of an FP16 conversion."""

import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

import gguf
import numpy as np


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    args = parser.parse_args()
    tensors = gguf.GGUFReader(args.model).tensors

    with TemporaryDirectory() as directory:
        path = Path(directory) / "fixture.gguf"
        writer = gguf.GGUFWriter(path, "rtmdet-ins")
        writer.add_uint32("rtmdet-ins.format_version", 1)
        writer.add_uint32("rtmdet-ins.image_size", 640)
        writer.add_uint32("rtmdet-ins.class_count", 80)
        writer.add_string("rtmdet-ins.precision", "f16")
        values = {
            "head.rtm_cls.0.bias": [-20.0] * 7 + [4.0] + [-20.0] * 72,
            "head.rtm_reg.0.bias": [20.0] * 4,
            "head.rtm_kernel.0.bias": [0.0] * 168 + [1.0],
        }
        by_name = {tensor.name: tensor for tensor in tensors}
        for name, bias in values.items():
            assert by_name[name].data.shape == (len(bias),)
            writer.add_tensor(name, np.asarray(bias, dtype=np.float32))
        for tensor in tensors:
            if tensor.name not in values:
                writer.add_tensor(tensor.name, np.zeros_like(tensor.data))
        writer.write_header_to_file()
        writer.write_kv_data_to_file()
        writer.write_tensors_to_file()
        writer.close()

        prefix_end = gguf.GGUFReader(path).tensors[len(values)].data_offset
        prefix = Path(__file__).with_name("rtmdet-ins-prefix.bin")
        with path.open("rb") as source:
            prefix.write_bytes(source.read(prefix_end))
        print(f"{prefix.name}: {prefix_end} bytes, zero-fill to {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
