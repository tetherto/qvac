"""Print a (metadata-only) GGUF's architecture and vocabulary identity; optionally
write its chat template to a file.

    python3 -I gguf_kv.py <model.meta.gguf> [--template-out <file.jinja>]

Use it when chat_format_audit cannot load a model (an architecture whose hparams
check needs tensors): pick an audited model with the same `tokenizer.ggml.pre`,
vocabulary size, vocabulary hash and eos/eot/eom token ids (end-of-generation, which
decides LOST, depends on them), then run the audit on that model with
TEMPLATE_FILE=<file.jinja>.
"""
import argparse
import hashlib
import struct

FMT = {0: 'B', 1: 'b', 2: 'H', 3: 'h', 4: 'I', 5: 'i', 6: 'f', 7: '?', 10: 'Q', 11: 'q', 12: 'd'}


def read_kv(path):
    with open(path, 'rb') as f:
        data = f.read()
    if data[:4] != b'GGUF':
        raise SystemExit('%s: not a GGUF' % path)
    n_kv = struct.unpack_from('<Q', data, 16)[0]
    pos = 24

    def val(t):
        nonlocal pos
        if t in FMT:
            v = struct.unpack_from('<' + FMT[t], data, pos)[0]
            pos += struct.calcsize('<' + FMT[t])
            return v
        if t == 8:
            n = struct.unpack_from('<Q', data, pos)[0]
            s = data[pos + 8:pos + 8 + n].decode('utf-8', 'replace')
            pos += 8 + n
            return s
        if t == 9:
            et, n = struct.unpack_from('<IQ', data, pos)
            pos += 12
            return [val(et) for _ in range(n)]
        raise ValueError('unknown GGUF value type %d' % t)

    kv = {}
    for _ in range(n_kv):
        klen = struct.unpack_from('<Q', data, pos)[0]
        key = data[pos + 8:pos + 8 + klen].decode('utf-8', 'replace')
        pos += 8 + klen
        t = struct.unpack_from('<I', data, pos)[0]
        pos += 4
        kv[key] = val(t)
    return kv


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('gguf')
    ap.add_argument('--template-out')
    args = ap.parse_args()
    kv = read_kv(args.gguf)
    tokens = kv.get('tokenizer.ggml.tokens', [])
    types = kv.get('tokenizer.ggml.token_type', [])
    vocab_hash = hashlib.sha256(('\0'.join(tokens) + '|' + ','.join(map(str, types))).encode()).hexdigest()[:16]
    tmpl = kv.get('tokenizer.chat_template', '')
    eog = ' '.join('%s=%s' % (k, kv.get('tokenizer.ggml.%s_token_id' % k, 'none')) for k in ('eos', 'eot', 'eom'))
    print('arch=%s pre=%s n_vocab=%d vocab_sha=%s %s template_sha=%s' % (
        kv.get('general.architecture'), kv.get('tokenizer.ggml.pre'), len(tokens), vocab_hash, eog,
        hashlib.sha256(tmpl.encode()).hexdigest()[:16] if tmpl else 'none'))
    if args.template_out:
        if not tmpl:
            raise SystemExit('no tokenizer.chat_template in %s' % args.gguf)
        with open(args.template_out, 'w') as f:
            f.write(tmpl)
        print('template written to %s' % args.template_out)


if __name__ == '__main__':
    main()
