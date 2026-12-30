#!/usr/bin/env python3
"""Export WorldGround3D-Bench text queries for the addon benchmark runner.

Reads a local download of the VCLab-PolyU/WorldGround3D-Bench dataset and
writes what run.js needs, with no Python on the inference side:

  OUT/manifest.jsonl   one query per line, in the dataset's order
  OUT/images/          each query image once, as the dataset stores it
  OUT/export.json      dataset revision and counts

The rows and image bytes are read the way the upstream evalkit does
(query_shards, MediaStore at upstream commit fea55196), so the runner sees
the same queries and images as the reference evaluation. Only pyarrow is
needed.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
from pathlib import Path

import pyarrow.parquet as pq

BENCHMARK = "worldground3d_bench"
PROMPT = "text"
COLUMNS = ("id", "record_id", "query", "image_id", "width", "height", "intrinsics_3x3", "bbox_3d")
FORMATS = ((b"\xff\xd8\xff", "jpg"), (b"\x89PNG\r\n\x1a\n", "png"))


def query_rows(root: Path) -> list[dict]:
    shards = sorted((root / "benchmarks" / BENCHMARK / PROMPT).glob("*.parquet"))
    if not shards:
        raise FileNotFoundError(f"no {BENCHMARK}/{PROMPT} Parquet shards under {root}")
    return [row for path in shards for row in pq.read_table(path, columns=list(COLUMNS)).to_pylist()]


def smoke_subset(rows: list[dict], limit: int) -> list[dict]:
    """The upstream --limit choice: a 0-, 1- and 2-target query first, then dataset order."""
    selected = [next(row for row in rows if len(row["bbox_3d"]) == n) for n in (0, 1, 2)]
    return (selected + [row for row in rows if row not in selected])[:limit]


class Media:
    """RGB payloads from the dataset's media/*.tar shards via media/index.parquet."""

    def __init__(self, root: Path):
        self.root = root
        index = pq.read_table(root / "media" / "index.parquet").to_pylist()
        self.index = {row["media_id"]: row for row in index if row["kind"] == "rgb"}

    def rgb(self, media_id: str) -> bytes:
        item = self.index[media_id]
        with (self.root / item["tar_path"]).open("rb") as handle:
            handle.seek(item["offset"])
            data = handle.read(item.get("stored_bytes") or item["bytes"])
        if item.get("compression") == "gzip":
            data = gzip.decompress(data)
        if len(data) != item["bytes"]:
            raise ValueError(f"truncated media payload: {item['tar_path']}/{item['member']}")
        return data


def image_extension(data: bytes, media_id: str) -> str:
    for magic, extension in FORMATS:
        if data.startswith(magic):
            return extension
    raise ValueError(f"image {media_id} is neither JPEG nor PNG")


def export(data_root: Path, out: Path, limit: int = 0) -> dict:
    rows = query_rows(data_root)
    if limit:
        rows = smoke_subset(rows, limit)
    if len({row["id"] for row in rows}) != len(rows):
        raise ValueError("query ids are not unique")
    images = out / "images"
    images.mkdir(parents=True, exist_ok=True)
    media = Media(data_root)
    names: dict[str, str] = {}
    lines = []
    for row in rows:
        media_id = row["image_id"]
        if media_id not in names:
            data = media.rgb(media_id)
            # The dataset names each image by the SHA-256 of its bytes.
            if hashlib.sha256(data).hexdigest() != media_id:
                raise ValueError(f"image {media_id} does not match its SHA-256 name")
            name = f"{media_id}.{image_extension(data, media_id)}"
            path = images / name
            if not path.exists() or path.read_bytes() != data:
                tmp = path.with_suffix(".tmp")
                tmp.write_bytes(data)
                tmp.replace(path)
            names[media_id] = name
        intrinsics = [float(value) for value in row["intrinsics_3x3"]]
        if len(intrinsics) != 9:
            raise ValueError(f"query {row['id']} intrinsics are not 3x3")
        lines.append(json.dumps({
            "id": row["id"],
            "record_id": row["record_id"],
            "query": row["query"],
            "image": f"images/{names[media_id]}",
            "width": row["width"],
            "height": row["height"],
            "intrinsics_3x3": intrinsics,
            "targets": len(row["bbox_3d"]),
        }, ensure_ascii=False, allow_nan=False))
    manifest = out / "manifest.jsonl"
    tmp = manifest.with_suffix(".tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    tmp.replace(manifest)
    revision = data_root / "REVISION"
    summary = {
        "benchmark": BENCHMARK,
        "prompt": PROMPT,
        "revision": revision.read_text().strip() if revision.is_file() else None,
        "queries": len(rows),
        "images": len(names),
        "limit": limit or None,
    }
    (out / "export.json").write_text(json.dumps(summary, indent=2) + "\n")
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-root", type=Path, required=True, help="local WorldGround3D-Bench download")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--limit", type=int, default=0,
                        help="smoke subset of this many queries, picked as the upstream --limit does")
    args = parser.parse_args()
    if args.limit < 0:
        parser.error("--limit must not be negative")
    print(json.dumps(export(args.data_root, args.out, args.limit)), flush=True)


if __name__ == "__main__":
    main()
