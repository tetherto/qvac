"""Download the metadata of GGUF files and strip each to a metadata-only GGUF.

Sources, combinable:
  --registry <models.prod.json>   one main GGUF per `@qvac/llm-llamacpp` Hugging Face repo
                                  (no drafters, no mmproj, first shard only)
  --url <https://...gguf>         an extra GGUF, e.g. the model a new fabric chat format serves

Writes <out>/<slug>.meta.gguf. A source pinned to a revision is skipped when its file
is already there, so a cache directory can be reused across rollouts; a source on
/resolve/main/ can change and is fetched again. Fetches only the first 24 MB, then
64 MB when the metadata is longer. Usage:

    python3 -I fetch_gguf_meta.py --out <dir> [--registry <file>] [--url <url> ...]
"""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request

SKIP_TAGS = {'draft', 'dflash2', 'dspark', 'mtp'}
STRIPPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gguf_meta_only.py')


def registry_urls(path):
    picked = {}
    for m in json.load(open(path)):
        if m.get('engine') != '@qvac/llm-llamacpp' or SKIP_TAGS & set(m.get('tags', [])):
            continue
        src = m['source']
        name = src.rsplit('/', 1)[-1]
        if not src.startswith('https://huggingface.co/') or not name.endswith('.gguf'):
            continue
        if 'mmproj' in name.lower() or re.search(r'-0000[2-9]-of-', name):
            continue
        repo = '/'.join(src.split('/')[3:5])
        picked.setdefault(repo, src.replace('/blob/', '/resolve/'))
    return sorted(picked.items())


def slug_for(url):
    if url.startswith('https://huggingface.co/'):
        return '__'.join(url.split('/')[3:5])
    return re.sub(r'[^A-Za-z0-9._-]+', '_', url.rsplit('/', 1)[-1])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('--registry')
    ap.add_argument('--url', action='append', default=[])
    args = ap.parse_args()

    sources = registry_urls(args.registry) if args.registry else []
    sources += [(slug_for(u), u) for u in args.url]
    os.makedirs(args.out, exist_ok=True)
    failed = 0
    for repo, url in sources:
        slug = repo.replace('/', '__')
        meta = os.path.join(args.out, slug + '.meta.gguf')
        if os.path.exists(meta) and '/resolve/main/' not in url:
            print('cached', repo)
            continue
        raw = os.path.join(args.out, slug + '.head')
        ok = False
        for mb in (24, 64):
            req = urllib.request.Request(url, headers={'Range': 'bytes=0-%d' % (mb * 1024 * 1024 - 1)})
            try:
                with urllib.request.urlopen(req) as resp, open(raw, 'wb') as f:
                    f.write(resp.read())
            except OSError as e:
                print('FAILED', repo, url, e)
                break
            r = subprocess.run([sys.executable, '-I', STRIPPER, raw, meta], capture_output=True, text=True)
            if r.returncode == 0:
                print('ok', repo, url)
                ok = True
                break
        if os.path.exists(raw):
            os.remove(raw)
        failed += not ok
    print('%d sources, %d failed' % (len(sources), failed))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
