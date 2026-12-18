"""Judge chat_format_audit.cpp output against what the llm addon and the SDK do.

    python3 -I chat_format_report.py --repo <qvac checkout> [--rev origin/main] <audit.jsonl>...

Reads two facts from <repo> at <rev>:
  * whether llm-llamacpp renders a chat format's preserved tokens as text
    (`rendersTokenAsText` in packages/llm-llamacpp/addon/src). Without it the addon
    prints only tokens that are not special, whatever the format preserves;
  * the SDK's tool dialect mapping (packages/inference/src/utils/tools/dialect-match.ts,
    or dialect.ts at revisions before it was split out): the model-name regexes and
    ARCHITECTURE_DIALECTS.

Findings, per model (all scenarios merged):
  LOST         a preserved marker the addon drops from the generated text: a special
               token (hidden without `special`) that is end-of-generation, or any such
               token when the addon does not render preserved tokens
  TAG-DROPPED  a special token inside a thinking tag that the format does not preserve,
               so the addon drops it from the generated text
  NO-DIALECT   the format preserves markers other than its thinking tags, none is
               `<tool_call>`, and neither the architecture nor the model name (the
               `.meta.gguf` name: `owner__repo` for a registry model, plus the file stem
               for a --url model) maps to an SDK tool dialect, so the SDK falls back to
               `hermes` and parses none of them
  NOT-AUDITED  the model could not be loaded or rendered
  INCOMPLETE   the model loaded but the audit output lacks some of its four tools x thinking
               scenarios (the audit stopped early or a file is missing)
A NOT-AUDITED model whose template rendered on a stand-in (the fallback run with
TEMPLATE_FILE=<model stem>.jinja, passed in the same invocation) is printed as
`covered` and not counted; the stand-in's own line carries the findings.
Exit status 1 when anything is reported, 2 when the audit files hold no rows.
"""
import argparse
import json
import re
import subprocess
from collections import OrderedDict

DIALECT_TS = (
    'packages/inference/src/utils/tools/dialect-match.ts',
    'packages/inference/src/utils/tools/dialect.ts',
)
ADDON_SRC = 'packages/llm-llamacpp/addon/src'


def git(repo, *args):
    return subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True)


def sdk_dialects(repo, rev):
    read_any = False
    git_error = ''
    for path in DIALECT_TS:
        r = git(repo, 'show', '%s:%s' % (rev, path))
        if r.returncode != 0:
            git_error = r.stderr.strip()
            continue
        read_any = True
        src = r.stdout
        names = [(re.compile(p), d) for p, d in re.findall(r"if \(/(.+?)/\.test\(tag\)\) return '(\w+)'", src)]
        block = re.search(r'ARCHITECTURE_DIALECTS\s*=\s*new Map<[^>]*>\(\[(.*?)\]\)', src, re.S)
        archs = dict(re.findall(r"\['([^']+)',\s*'([^']+)'\]", block.group(1))) if block else {}
        if names and archs:
            return names, archs
    if not read_any:
        raise SystemExit('cannot read any of %s at %s: %s' % (', '.join(DIALECT_TS), rev, git_error))
    raise SystemExit('could not parse the dialect mapping at %s in any of %s; update chat_format_report.py'
                     % (rev, ', '.join(DIALECT_TS)))


def addon_renders_preserved(repo, rev):
    return git(repo, 'grep', '-q', 'rendersTokenAsText', rev, '--', ADDON_SRC).returncode == 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--repo', required=True)
    ap.add_argument('--rev', default='origin/main')
    ap.add_argument('audit', nargs='+')
    args = ap.parse_args()

    names, archs = sdk_dialects(args.repo, args.rev)
    renders_preserved = addon_renders_preserved(args.repo, args.rev)
    print('llm renders preserved tokens at %s: %s' % (args.rev, 'yes' if renders_preserved else 'no'))
    print('SDK architecture dialects: %s' % ', '.join('%s=%s' % kv for kv in sorted(archs.items())))
    print()

    models = OrderedDict()
    for audit in args.audit:
        with open(audit) as f:
            for line in f:
                line = line.strip()
                if line.startswith('{'):
                    row = json.loads(line)
                    key = (row['model'], row.get('template_file', ''))
                    models.setdefault(key, []).append(row)
    if not models:
        print('no audit rows in %s' % ' '.join(args.audit))
        raise SystemExit(2)

    def stem(path, suffix):
        name = path.rsplit('/', 1)[-1]
        return name[:-len(suffix)] if name.endswith(suffix) else name

    # Fallback runs that rendered: template stem -> stand-in label.
    covered_by = {}
    for (model, template), rows in models.items():
        if template and not any('error' in r for r in rows):
            covered_by[stem(template, '.jinja')] = '%s with template %s' % (
                model.rsplit('/', 1)[-1], template.rsplit('/', 1)[-1])

    flagged = 0
    for (model, _template), rows in models.items():
        if not _template and all('error' in r for r in rows):
            standin = covered_by.get(stem(model, '.meta.gguf'))
            if standin:
                print('covered     %s  [not loaded here; its template audited on %s]' % (
                    model.rsplit('/', 1)[-1], standin))
                continue
        findings = OrderedDict()
        arch = rows[0].get('arch', '')
        for row in rows:
            scen = 'tools=%d thinking=%d' % (row.get('tools', 0), row.get('thinking', 0))
            if 'error' in row:
                findings.setdefault('NOT-AUDITED %s' % row['error'], []).append(scen)
                continue
            for p in row['preserved']:
                tok = p.get('token')
                if not tok or not tok['hidden_by_default']:
                    continue
                if tok['eog'] or not renders_preserved:
                    why = 'end-of-generation' if tok['eog'] else 'addon renders no preserved token'
                    note = ', also in the generation prompt' if p['string'] in row['generation_prompt'] else ''
                    key = 'LOST %s (%s, %s%s)' % (p['string'], tok['attr'], why, note)
                    findings.setdefault(key, []).append(scen)
            for t in row['tag_special_tokens']:
                if not t['preserved']:
                    key = 'TAG-DROPPED %s in thinking tag %r (%s, not preserved)' % (t['text'], t['tag'], t['attr'])
                    findings.setdefault(key, []).append(scen)
            # fabric preserves the reasoning tags too; they are not tool markers.
            tags = {row.get('thinking_start') or ''} | set(row.get('thinking_end') or [])
            tags = {t.strip() for t in tags if t.strip()}
            strings = [p['string'] for p in row['preserved'] if p['string'].strip() not in tags]
            slug = model.rsplit('/', 1)[-1].lower()
            mapped = archs.get(arch) or next((d for rx, d in names if rx.search(slug)), None)
            if strings and '<tool_call>' not in strings and not mapped:
                key = 'NO-DIALECT arch %s maps to no SDK tool dialect; markers: %s' % (arch, ' '.join(strings))
                findings.setdefault(key, []).append(scen)
        # A model-level error row (load or template init) has no tools/thinking keys.
        if not any('error' in r and 'tools' not in r for r in rows):
            seen = {(bool(r['tools']), bool(r['thinking'])) for r in rows if 'tools' in r}
            missing = ['tools=%d thinking=%d' % (t, k)
                       for t in (0, 1) for k in (1, 0) if (bool(t), bool(k)) not in seen]
            if missing:
                findings['INCOMPLETE no audit row for %s' % ', '.join(missing)] = None
        label = model.rsplit('/', 1)[-1]
        template_file = rows[0].get('template_file')
        if template_file:
            label += ' with template %s' % template_file.rsplit('/', 1)[-1]
        fmt = next((r.get('format') for r in rows if r.get('format')), '?')
        if not findings:
            print('ok          %s  [%s, %s]' % (label, arch, fmt))
            continue
        flagged += 1
        print('FLAGGED     %s  [%s, %s]' % (label, arch, fmt))
        for key, scens in findings.items():
            if scens is None:
                print('  - %s' % key)
                continue
            where = 'all scenarios' if len(scens) == len(rows) else ', '.join(scens)
            print('  - %s  [%s]' % (key, where))
    print()
    print('%d models, %d flagged' % (len(models), flagged))
    raise SystemExit(1 if flagged else 0)


if __name__ == '__main__':
    main()
