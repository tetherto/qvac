"""Write a GGUF holding only the metadata (KV) section of a downloaded GGUF prefix.

The result has no tensors and no `split.*` keys, so `llama_model_load_from_file`
with `vocab_only = true` loads it as a single file. Usage:

    python3 -I gguf_meta_only.py <prefix-file> <out.meta.gguf>

Exits non-zero, naming how many bytes it read, when the prefix ends inside the metadata.
"""
import struct
import sys

SIZES = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8}


def skip_val(data, pos, t):
    if t in SIZES:
        return pos + SIZES[t]
    if t == 8:
        n = struct.unpack_from('<Q', data, pos)[0]
        return pos + 8 + n
    if t == 9:
        et, n = struct.unpack_from('<IQ', data, pos)
        pos += 12
        if et in SIZES:
            return pos + SIZES[et] * n
        for _ in range(n):
            pos = skip_val(data, pos, et)
        return pos
    raise ValueError('unknown GGUF value type %d' % t)


def main(src, dst):
    with open(src, 'rb') as f:
        data = f.read()
    if data[:4] != b'GGUF':
        raise SystemExit('%s: not a GGUF' % src)
    version, _n_tensors, n_kv = struct.unpack_from('<IQQ', data, 4)
    pos = 24
    kept = bytearray()
    n_kept = 0
    try:
        for _ in range(n_kv):
            start = pos
            klen = struct.unpack_from('<Q', data, pos)[0]
            key = data[pos + 8:pos + 8 + klen].decode('utf-8', 'replace')
            pos += 8 + klen
            t = struct.unpack_from('<I', data, pos)[0]
            pos += 4
            pos = skip_val(data, pos, t)
            if pos > len(data):
                raise struct.error('past the end')
            if key.startswith('split.'):
                continue
            kept += data[start:pos]
            n_kept += 1
    except struct.error:
        raise SystemExit('%s: metadata runs past the %d downloaded bytes' % (src, len(data)))
    out = bytearray(b'GGUF' + struct.pack('<IQQ', version, 0, n_kept) + kept)
    out += b'\0' * ((-len(out)) % 32)
    with open(dst, 'wb') as f:
        f.write(out)
    print('%s: %d KV, metadata %d bytes' % (dst, n_kept, pos))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('usage: gguf_meta_only.py <prefix-file> <out.meta.gguf>')
    main(sys.argv[1], sys.argv[2])
