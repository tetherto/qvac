"""Download the metadata of GGUF files and strip each to a metadata-only GGUF.

Sources, combinable:
  --repo <qvac> [--rev origin/main]
                                  the registry, read with `git show` from <repo> at <rev>
                                  (packages/registry-server/data/models.prod.json): one main
                                  GGUF per `@qvac/llm-llamacpp` Hugging Face repo (no drafters,
                                  no mmproj, first shard only); entries hosted elsewhere are
                                  printed as `skipped (non-HF source)`
  --registry <models.prod.json>   the same, from a file
  --url <https://...gguf>         an extra GGUF, e.g. the model a new fabric chat format serves

Writes <out>/<slug>.meta.gguf and, beside it, <slug>.meta.gguf.url with the source URL.
A cached file is reused only when it came from the same URL and that URL is pinned to a
revision; a source on /resolve/main/ can change and is fetched again. Metadata for any
source not in this run is pruned, so <out>/*.meta.gguf is exactly this run's models.
Fetches only the first 24 MB, then 64 MB when the metadata is longer; https only,
redirects included. A source that fails prints `FAILED` with the reason. Usage:

    python3 -I fetch_gguf_meta.py --out <dir> [--repo <qvac> [--rev <rev>] | --registry <file>] [--url <url> ...]
"""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

SKIP_TAGS = {'draft', 'dflash2', 'dspark', 'mtp'}
STRIPPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gguf_meta_only.py')
TIMEOUT = 60
META, URL_SUFFIX = '.meta.gguf', '.url'
REGISTRY_JSON = 'packages/registry-server/data/models.prod.json'


class HttpsOnlyRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith('https://'):
            raise urllib.error.HTTPError(newurl, code, 'redirect to a non-https URL refused', headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


OPENER = urllib.request.build_opener(HttpsOnlyRedirect())


def prune(out, keep):
    """Remove metadata of sources not in this run, so the harness glob sees only these."""
    for name in sorted(os.listdir(out)):
        base = name[:-len(URL_SUFFIX)] if name.endswith(META + URL_SUFFIX) else name
        if base.endswith(META) and base not in keep:
            os.remove(os.path.join(out, name))
            print('pruned', name)


def load_registry(args):
    if args.registry:
        with open(args.registry) as f:
            return json.load(f)
    r = subprocess.run(['git', '-C', args.repo, 'show', '%s:%s' % (args.rev, REGISTRY_JSON)],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit('cannot read %s at %s: %s' % (REGISTRY_JSON, args.rev, r.stderr.strip()))
    return json.loads(r.stdout)


def registry_urls(models):
    picked, skipped = {}, []
    for m in models:
        if m.get('engine') != '@qvac/llm-llamacpp' or SKIP_TAGS & set(m.get('tags', [])):
            continue
        src = m['source']
        name = src.rsplit('/', 1)[-1]
        if not name.endswith('.gguf') or 'mmproj' in name.lower() or re.search(r'-0000[2-9]-of-', name):
            continue
        if not src.startswith('https://huggingface.co/'):
            skipped.append(name)
            continue
        repo = '/'.join(src.split('/')[3:5])
        picked.setdefault(repo, src.replace('/blob/', '/resolve/'))
    return sorted(picked.items()), sorted(set(skipped))


def slug_for(url):
    name = url.rsplit('/', 1)[-1]
    if name.endswith('.gguf'):
        name = name[:-len('.gguf')]
    if url.startswith('https://huggingface.co/'):
        # The file name keeps it apart from a registry entry of the same repo.
        return '__'.join(url.split('/')[3:5] + [name])
    return re.sub(r'[^A-Za-z0-9._-]+', '_', name)


def read_text(path):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('--registry')
    ap.add_argument('--repo')
    ap.add_argument('--rev', default='origin/main')
    ap.add_argument('--url', action='append', default=[])
    args = ap.parse_args()
    if args.registry and args.repo:
        ap.error('pass --repo or --registry, not both')

    use_registry = args.registry or args.repo
    sources, skipped = registry_urls(load_registry(args)) if use_registry else ([], [])
    sources += [(slug_for(u), u) for u in args.url]
    for name in skipped:
        print('skipped (non-HF source)', name)
    os.makedirs(args.out, exist_ok=True)
    prune(args.out, {repo.replace('/', '__') + META for repo, _ in sources})
    failed = 0
    for repo, url in sources:
        slug = repo.replace('/', '__')
        meta = os.path.join(args.out, slug + META)
        src_file = meta + URL_SUFFIX
        if not url.startswith('https://'):
            print('FAILED', repo, url, 'not an https URL')
            failed += 1
            continue
        if os.path.exists(meta) and read_text(src_file) == url and '/resolve/main/' not in url:
            print('cached', repo)
            continue
        # A failed refetch must not leave the previous source's metadata to be audited.
        for stale in (meta, src_file):
            if os.path.exists(stale):
                os.remove(stale)
        raw = os.path.join(args.out, slug + '.head')
        ok = False
        err = None
        for mb in (24, 64):
            limit = mb * 1024 * 1024
            req = urllib.request.Request(url, headers={'Range': 'bytes=0-%d' % (limit - 1)})
            try:
                with OPENER.open(req, timeout=TIMEOUT) as resp, open(raw, 'wb') as f:
                    f.write(resp.read(limit))
            except OSError as e:
                err = e
                break
            r = subprocess.run([sys.executable, '-I', STRIPPER, raw, meta], capture_output=True, text=True)
            if r.returncode == 0:
                with open(src_file, 'w') as f:
                    f.write(url)
                print('ok', repo, url)
                ok = True
                break
            err = r.stderr.strip() or 'gguf_meta_only.py exited %d' % r.returncode
        if os.path.exists(raw):
            os.remove(raw)
        if not ok:
            print('FAILED', repo, url, err)
            failed += 1
    print('%d sources, %d failed, %d skipped (non-HF source)' % (len(sources), failed, len(skipped)))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
