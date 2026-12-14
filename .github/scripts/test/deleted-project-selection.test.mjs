import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { select, combine, parseRunnerLabels } from '../select-projects.mjs'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const workflow = readFileSync(join(root, '.github/workflows/_select-projects.yml'), 'utf8')
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }

function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'qvac-deleted-selection-'))
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: directory, env, encoding: 'utf8' }).trim()
  const put = (path, content = '{}') => {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), content)
  }
  const commit = () => {
    git('add', '.')
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Fixture',
      '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  try {
    git('init', '--quiet')
    put('packages/removed/package.json')
    put('packages/removed/project.json')
    put('packages/removed/src/index.js')
    put('packages/keep/package.json')
    put('packages/keep/src/index.js')
    put('plugins/old/package.json')
    const base = commit()
    run({ directory, put, commit, base })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const project = (name, dir) => ({ name, dir, sources: [], providers: ['fabric'] })
const removed = project('@qvac/removed', 'packages/removed')
const keep = { ...project('@qvac/keep', 'packages/keep'), providers: ['removed'] }
const plugin = project('@qvac/old', 'plugins/old')
const selection = (projects = [removed, keep, plugin]) => ({
  projects,
  matrices: {
    lint: projects.map(({ name, dir }) => ({ project: name, dir, target: 'lint', meta: {} })),
    'build:providers': projects.map(({ name, dir }) => ({ project: name, dir, target: 'build', config: 'linux-x64' }))
  }
})

// Run the actual output-producing workflow step. Before the fix the workflow exposes
// the selector's output directly, reproducing the trusted-base package matrix.
function filter(directory, base, head, input, extraEnv = {}, transformOutput = (text) => text) {
  const selected = workflow.match(/projects: \$\{\{ steps\.(\w+)\.outputs\.projects \}\}/)?.[1]
  assert.ok(selected, 'workflow exposes a projects output')
  if (selected === 'select') return { status: 0, value: input, stderr: '' }
  assert.equal(selected, 'present')
  const step = workflow.slice(workflow.indexOf('      - id: present\n'))
  const body = step.match(/        run: \|\n([\s\S]*)$/)?.[1]
  assert.ok(body, 'filter is an inline run block from the PR workflow')
  const script = body.split('\n').map((line) => line.slice(10)).join('\n')
  const output = join(directory, 'outputs')
  let selectionFile
  if (step.includes('SELECTION_FILE:')) {
    const raw = [
      ['matrices', JSON.stringify(input.matrices)], ['projects', JSON.stringify(input.projects)],
      ['runners', '{}'], ['any', String(input.projects.length > 0)], ['base', base], ['head', head]
    ].map(([key, value]) => `${key}=${value}\n`).join('')
    const selectorOutput = join(directory, 'selector-outputs')
    writeFileSync(selectorOutput, raw)
    const selector = workflow.slice(workflow.indexOf('      - id: select\n'), workflow.indexOf('      # The trusted graph'))
    const capture = selector.match(/        run: \|\n([\s\S]*)$/)?.[1]
    assert.ok(capture, 'selector captures its output file in an inline run block')
    const captureLines = capture.trimEnd().split('\n').map((line) => line.slice(10))
    assert.equal(captureLines.shift(), 'node .github/scripts/select-projects.mjs')
    const saved = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', captureLines.join('\n')], {
      cwd: directory, encoding: 'utf8', env: { ...env, RUNNER_TEMP: directory, GITHUB_OUTPUT: selectorOutput }
    })
    assert.equal(saved.status, 0, saved.stderr)
    selectionFile = readFileSync(selectorOutput, 'utf8').trimEnd().split('\n').at(-1).slice('selection_file='.length)
    assert.equal(statSync(selectionFile).mode & 0o777, 0o600, 'snapshot is private')
    assert.equal(readFileSync(selectionFile, 'utf8'), raw, 'snapshot contains original fields only')
    writeFileSync(selectionFile, transformOutput(raw))
  }
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  const git = join(bin, 'git')
  writeFileSync(git, `#!/bin/bash
set -eu
if [ "$(pwd -P)" != "$FIXTURE_ROOT" ]; then exit 96; fi
case "$1" in
  diff|ls-tree) ;;
  *) echo "unexpected fixture subprocess: git $1" >&2; exit 97 ;;
esac
if [ -n "\${SELECTION_FILE:-}" ]; then
  if [ "\${MATRICES+x}" = x ] || [ "\${PROJECTS+x}" = x ]; then exit 94; fi
fi
printf '%s\\n' "$1" >> "$FIXTURE_GIT_LOG"
if [ "$1" = ls-tree ] && [ "\${FIXTURE_DENY_HEAD_TREE:-}" = 1 ]; then
  echo 'fixture head tree read denied' >&2
  exit 78
fi
exec /usr/bin/git "$@"
`)
  chmodSync(git, 0o755)
  const transport = selectionFile ? { SELECTION_FILE: selectionFile } : {
    BASE: base, HEAD: head, PROJECTS: JSON.stringify(input.projects), MATRICES: JSON.stringify(input.matrices)
  }
  const childEnv = { ...env, ...transport, GITHUB_OUTPUT: output, FIXTURE_ROOT: realpathSync(directory),
    FIXTURE_GIT_LOG: join(directory, 'git-calls'),
    PATH: `${bin}:${process.env.PATH}`, ...extraEnv }
  const maxEnvBytes = Math.max(...Object.entries(childEnv).map(([key, value]) => Buffer.byteLength(`${key}=${value}`) + 1))
  const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
    cwd: directory,
    encoding: 'utf8',
    env: childEnv
  })
  if (result.status !== 0) return { ...result, outputExists: existsSync(output) }
  const outputs = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => {
    const equals = line.indexOf('=')
    return [line.slice(0, equals), line.slice(equals + 1)]
  }))
  return { ...result, value: { projects: JSON.parse(outputs.projects), matrices: JSON.parse(outputs.matrices) }, any: outputs.any, maxEnvBytes,
    gitCalls: existsSync(childEnv.FIXTURE_GIT_LOG) ? readFileSync(childEnv.FIXTURE_GIT_LOG, 'utf8').trimEnd().split('\n') : [] }
}

test('trusted-base selection drops deleted package and renamed plugin from every output', () => {
  fixture(({ directory, put, commit, base }) => {
    rmSync(join(directory, 'packages/removed'), { recursive: true })
    rmSync(join(directory, 'plugins/old'), { recursive: true })
    put('plugins/new/package.json')
    const result = filter(directory, base, commit(), selection())
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.value, selection([keep]))
    assert.equal(result.any, 'true')
  })
})

test('a deletion-only matrix becomes empty rather than scheduling a missing package', () => {
  fixture(({ directory, commit, base }) => {
    rmSync(join(directory, 'packages/removed'), { recursive: true })
    const result = filter(directory, base, commit(), selection([removed]))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.value, selection([]))
    assert.equal(result.any, 'false')
  })
})

test('malformed existing manifest and a deleted source file retain package checks', () => {
  fixture(({ directory, put, commit, base }) => {
    put('packages/keep/package.json', 'not JSON')
    rmSync(join(directory, 'packages/keep/src/index.js'))
    const input = selection([keep])
    const result = filter(directory, base, commit(), input)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.value, input)
  })
})

test('deleting only the manifest retains checks when source and project.json survive', () => {
  fixture(({ directory, commit, base }) => {
    rmSync(join(directory, 'packages/removed/package.json'))
    const input = selection([removed, keep])
    const result = filter(directory, base, commit(), input)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.value, input)
  })
})

test('replacing a project directory with a tracked blob does not omit its checks', () => {
  fixture(({ directory, put, commit, base }) => {
    rmSync(join(directory, 'packages/removed'), { recursive: true })
    put('packages/removed', 'replacement file')
    const input = selection([removed, keep])
    const result = filter(directory, base, commit(), input)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.value, input)
  })
})

test('an unavailable compared commit fails closed without matrix output', () => {
  fixture(({ directory, base }) => {
    const result = filter(directory, base, 'f'.repeat(40), selection())
    assert.notEqual(result.status, 0)
    assert.equal(result.outputExists, false)
  })
})

test('failure reading the exact head tree does not emit a reduced matrix', () => {
  fixture(({ directory, base }) => {
    const result = filter(directory, base, base, selection(), { FIXTURE_DENY_HEAD_TREE: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /fixture head tree read denied/)
    assert.equal(result.outputExists, false)
  })
})

test('missing comparison head and malformed matrices fail closed', () => {
  for (const [input, missingHead] of [
    [selection(), true],
    [{ ...selection(), matrices: { lint: null } }, false],
    [{ ...selection(), matrices: 42 }, false],
    [{ ...selection(), projects: {} }, false],
    [{ ...selection(), projects: [{ name: 'bad-row' }] }, false]
  ]) {
    fixture(({ directory, base }) => {
      const result = filter(directory, base, missingHead ? '' : base, input)
      assert.notEqual(result.status, 0)
      assert.equal(result.outputExists, false)
    })
  }
})

test('workflow exposes consistent filtered matrices, projects and any without altering provenance', () => {
  const job = workflow.slice(workflow.indexOf('jobs:\n')).split('    steps:\n')[0]
  for (const key of ['matrices', 'projects', 'any'])
    assert.ok(job.includes(`${key}: ` + '${{ steps.present.outputs.' + key + ' }}'))
  for (const key of ['base', 'head', 'runners'])
    assert.ok(job.includes(`${key}: ` + '${{ steps.select.outputs.' + key + ' }}'))
  assert.ok(readFileSync(join(root, '.github/workflows/security-baseline.yml'), 'utf8')
    .includes('.github/scripts/test/deleted-project-selection.test.mjs'))
})

test('a run without a comparison keeps every selected row', () => {
  fixture(({ directory }) => {
    const input = selection()
    const result = filter(directory, '', '', input)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.value, input)
  })
})

test('a full combined matrix over 478 KB reaches bash, Node and Git with bounded environment entries', (t) => {
  fixture(({ directory, commit, base }) => {
    rmSync(join(directory, 'packages/removed'), { recursive: true })
    const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'))
    const defaults = read('nx.json').targetDefaults
    const nodes = {}
    for (const parent of ['packages', 'plugins']) for (const dir of readdirSync(join(root, parent))) {
      const path = `${parent}/${dir}`
      if (!existsSync(join(root, path, 'project.json'))) continue
      const project = read(`${path}/project.json`)
      const name = project.name ?? read(`${path}/package.json`).name
      const targets = Object.fromEntries(Object.entries(project.targets ?? {}).map(([target, own]) => [target, {
        ...defaults[target], ...own, metadata: { ...defaults[target]?.metadata, ...own.metadata }
      }]))
      nodes[name] = { name, data: { ...project, root: path, targets } }
    }
    const actual = select({ graph: { nodes }, affected: null,
      targets: ['ci:setup', 'build', 'cpp:lint', 'cpp:build', 'cpp:tests', 'test:integration', 'test:backend'],
      labels: parseRunnerLabels(readFileSync(join(root, '.github/workflows/reusable-runner-names.yml'), 'utf8')) })
    Object.assign(actual.matrices, combine(actual.matrices, 'desktop=test:integration+test:backend'))
    const input = { projects: [removed, ...actual.projects],
      matrices: { ...actual.matrices, fixture: selection([removed]).matrices.lint } }
    const bytes = Buffer.byteLength(JSON.stringify(input.matrices))
    assert.ok(bytes > 478342, `matrix is only ${bytes} bytes`)
    const result = filter(directory, base, commit(), input)
    assert.ok(result.maxEnvBytes < 128 * 1024, `environment entry is ${result.maxEnvBytes} bytes`)
    assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stderr}`)
    assert.deepEqual(result.gitCalls, ['diff', 'ls-tree'])
    assert.deepEqual(result.value, { projects: actual.projects, matrices: { ...actual.matrices, fixture: [] } })
    t.diagnostic(`matrix bytes=${bytes}; largest environment entry=${result.maxEnvBytes}; Git calls=${result.gitCalls.join(',')}`)
  })
})

test('missing, duplicated, unknown and unterminated selector fields fail closed', () => {
  for (const transform of [
    (text) => text.replace('runners={}\n', ''),
    (text) => text + 'base=\n',
    (text) => text.replace('runners={}\n', 'unknown={}\n'),
    (text) => text.slice(0, -1),
    (text) => text.replace('runners={}', 'runners=not-json'),
    (text) => text.replace('any=true', 'any=false')
  ]) {
    fixture(({ directory, base }) => {
      const result = filter(directory, base, base, selection(), {}, transform)
      assert.notEqual(result.status, 0)
      assert.equal(result.outputExists, false)
    })
  }
})

test('unreadable selector snapshot fails without matrix output', () => {
  fixture(({ directory, base }) => {
    const result = filter(directory, base, base, selection(), { SELECTION_FILE: join(directory, 'missing') })
    assert.notEqual(result.status, 0)
    assert.equal(result.outputExists, false)
  })
})
