import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  Refusal,
  builtCommit,
  commandData,
  github,
  main,
  parseRef,
  pin
} from '../../actions/mobile-pin-commit/mobile-pin-commit.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const REPO = 'tetherto/qvac'
const FORK = 'someone/qvac'
const DISPATCHED = 'd'.repeat(40)
const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const PR_BUILD = '.github/workflows/pr-build-test.yml'

// Paths under repos/<repo>/ to bodies; a missing path is the API's 404. Records every path asked for.
function fake(bodies = {}) {
  const calls = []
  const get = async (path) => {
    calls.push(path)
    return path in bodies ? bodies[path] : null
  }
  return { calls, get }
}

const approval = (state = 'success') => ({ statuses: [{ context: 'qvac/fork-verified', state }] })
const pr = (sha, repo, state = 'open') => ({ state, head: { sha, repo: repo ? { full_name: repo } : null } })
const pinWith = (bodies, args = {}) => {
  const api = fake(bodies)
  return { api, result: pin({ ref: '', dispatchedSha: DISPATCHED, repo: REPO, get: api.get, ...args }) }
}

test('parseRef sorts every ref form', () => {
  assert.deepEqual(parseRef(''), { kind: 'default' })
  assert.deepEqual(parseRef('  '), { kind: 'default' })
  assert.deepEqual(parseRef(HEAD), { kind: 'sha', sha: HEAD })
  assert.deepEqual(parseRef('refs/pull/42/head'), { kind: 'pull', number: 42 })
  assert.deepEqual(parseRef('main'), { kind: 'name', candidates: ['refs/heads/main', 'refs/tags/main'] })
  assert.deepEqual(parseRef('refs/heads/infra/x'), { kind: 'name', candidates: ['refs/heads/infra/x'] })
  assert.deepEqual(parseRef('refs/tags/v1.0.0'), { kind: 'name', candidates: ['refs/tags/v1.0.0'] })
  for (const bad of ['refs/pull/42/merge', 'refs/remotes/x', 'refs/heads/', 'a..b', '-x', 'x/', 'x.lock', 'x y', '/x'])
    assert.equal(parseRef(bad).kind, 'invalid', bad)
})

test('an empty ref pins the dispatched commit without asking the API', async () => {
  const { api, result } = pinWith({})
  assert.deepEqual(await result, { sha: DISPATCHED, why: 'the commit this run was dispatched on' })
  assert.deepEqual(api.calls, [])
})

test('no valid dispatched commit is refused', async () => {
  await assert.rejects(pinWith({}, { dispatchedSha: '' }).result, Refusal)
  await assert.rejects(pinWith({}, { dispatchedSha: 'main' }).result, Refusal)
})

test('an invalid ref is refused before any API call', async () => {
  const { api, result } = pinWith({}, { ref: 'a..b' })
  await assert.rejects(result, /is not a branch, tag/)
  assert.deepEqual(api.calls, [])
})

test('a branch name resolves through refs/heads, slashes kept', async () => {
  const { api, result } = pinWith({ 'commits/refs/heads/infra/QVAC-1-x': { sha: HEAD } }, { ref: 'infra/QVAC-1-x' })
  assert.deepEqual(await result, { sha: HEAD, why: `refs/heads/infra/QVAC-1-x in ${REPO}` })
  assert.deepEqual(api.calls, ['commits/refs/heads/infra/QVAC-1-x'])
})

test('a bare name falls back to a tag', async () => {
  const { result } = pinWith({ 'commits/refs/tags/v1': { sha: HEAD } }, { ref: 'v1' })
  assert.equal((await result).sha, HEAD)
})

test('a name that is neither a branch nor a tag is refused, never tried as a commit', async () => {
  const { api, result } = pinWith({ 'commits/abc1234': { sha: HEAD } }, { ref: 'abc1234' })
  await assert.rejects(result, /is not a branch or tag/)
  assert.deepEqual(api.calls, ['commits/refs/heads/abc1234', 'commits/refs/tags/abc1234'])
})

test('a same-repo PR head needs no approval', async () => {
  const { api, result } = pinWith({ 'pulls/7': pr(HEAD, REPO) }, { ref: 'refs/pull/7/head' })
  assert.equal((await result).sha, HEAD)
  assert.ok(!api.calls.some((c) => c.endsWith('/status')))
})

test('a fork PR head needs fork-ci approval on that SHA', async () => {
  const ref = 'refs/pull/7/head'
  const status = `commits/${HEAD}/status`
  await assert.rejects(pinWith({ 'pulls/7': pr(HEAD, FORK) }, { ref }).result, /no fork-ci approval/)
  const failed = { 'pulls/7': pr(HEAD, FORK), [status]: approval('failure') }
  await assert.rejects(pinWith(failed, { ref }).result, /no fork-ci approval/)
  const ok = pinWith({ 'pulls/7': pr(HEAD, FORK), [status]: approval() }, { ref })
  assert.deepEqual(await ok.result, {
    sha: HEAD,
    why: 'the head of fork PR #7, with fork-ci approval on this commit'
  })
})

test('a PR whose fork was deleted counts as a fork', async () => {
  await assert.rejects(pinWith({ 'pulls/7': pr(HEAD, null) }, { ref: 'refs/pull/7/head' }).result, /from a fork/)
})

test('a missing PR is refused', async () => {
  await assert.rejects(pinWith({}, { ref: 'refs/pull/7/head' }).result, /no pull request #7/)
})

test('a SHA equal to the dispatched commit needs no API call', async () => {
  const { api, result } = pinWith({}, { ref: DISPATCHED })
  assert.equal((await result).sha, DISPATCHED)
  assert.deepEqual(api.calls, [])
})

test('a SHA behind the dispatched commit is allowed', async () => {
  for (const status of ['ahead', 'identical']) {
    const { result } = pinWith({ [`compare/${HEAD}...${DISPATCHED}`]: { status } }, { ref: HEAD })
    assert.equal((await result).why, 'an ancestor of the commit this run was dispatched on')
  }
})

test('a SHA heading an open same-repo PR is allowed, a closed or fork one is not', async () => {
  const bodies = (pulls) => ({
    [`compare/${HEAD}...${DISPATCHED}`]: { status: 'diverged' },
    [`commits/${HEAD}/pulls`]: pulls
  })
  assert.equal((await pinWith(bodies([pr(HEAD, REPO)]), { ref: HEAD }).result).why, 'the head of an open same-repo PR')
  await assert.rejects(pinWith(bodies([pr(HEAD, REPO, 'closed')]), { ref: HEAD }).result, Refusal)
  await assert.rejects(pinWith(bodies([pr(HEAD, FORK)]), { ref: HEAD }).result, Refusal)
  await assert.rejects(pinWith(bodies([pr(OTHER, REPO)]), { ref: HEAD }).result, Refusal)
})

test('an unrelated SHA needs fork-ci approval', async () => {
  await assert.rejects(pinWith({}, { ref: HEAD }).result, /has no fork-ci approval/)
  const { result } = pinWith({ [`commits/${HEAD}/status`]: approval() }, { ref: HEAD })
  assert.equal((await result).why, 'a commit with fork-ci approval')
})

test('builtCommit reads a PR build from its run name and nothing else from a workflow_run', async () => {
  const prRun = {
    id: 99,
    path: PR_BUILD,
    event: 'workflow_run',
    head_sha: DISPATCHED,
    display_title: `PR build and test ${HEAD}`
  }
  const none = fake()
  assert.equal(await builtCommit(prRun, none.get), HEAD)
  assert.equal(await builtCommit({ ...prRun, display_title: 'PR build and test main' }, none.get), '')
  const own = { repository: { id: 1 }, head_repository: { id: 1 } }
  const plain = { ...prRun, ...own, event: 'workflow_dispatch', display_title: 'PR build and test main' }
  assert.equal(await builtCommit(plain, none.get), DISPATCHED)
  const sdkE2e = { path: '.github/workflows/sdk-e2e.yml', event: 'workflow_run', head_sha: HEAD }
  assert.equal(await builtCommit(sdkE2e, none.get), '')
  const branchRun = { ...own, path: '.github/workflows/publish-gpr.yml', event: 'workflow_dispatch', head_sha: HEAD }
  assert.equal(await builtCommit(branchRun, none.get), HEAD)
  assert.equal(await builtCommit({ ...branchRun, event: 'schedule' }, none.get), HEAD)
  // Only a branch event on this repository's own code, as prebuild-reuse.mjs's trusted() requires.
  const forkPr = { ...branchRun, event: 'pull_request', head_repository: { id: 2 } }
  assert.equal(await builtCommit(forkPr, none.get), '')
  assert.equal(await builtCommit({ ...forkPr, event: 'workflow_dispatch' }, none.get), '')
  assert.equal(await builtCommit({ ...branchRun, event: 'pull_request' }, none.get), '')
  assert.equal(await builtCommit({ ...branchRun, repository: undefined, head_repository: undefined }, none.get), '')
  assert.equal(await builtCommit(null, none.get), '')
  assert.deepEqual(none.calls, [])
})

// A dispatch's sha input lands in the run name either way, but only a dispatch that also names the PR builds it.
test('builtCommit believes a dispatched PR build only when its own status proves the commit', async () => {
  const dispatched = {
    id: 99,
    path: PR_BUILD,
    event: 'workflow_dispatch',
    head_sha: DISPATCHED,
    display_title: `PR build and test ${HEAD}`
  }
  const run = 'https://github.com/tetherto/qvac/actions/runs'
  const build = (id, context = 'qvac/pr-build-test') => ({ context, target_url: `${run}/${id}` })
  const history = (...pages) =>
    Object.fromEntries(pages.map((p, i) => [`commits/${HEAD}/statuses?per_page=100&page=${i + 1}`, p]))
  assert.equal(await builtCommit(dispatched, fake().get), '')
  assert.equal(await builtCommit(dispatched, fake(history([build(99)])).get), HEAD)
  assert.equal(await builtCommit(dispatched, fake(history([build(12)])).get), '')
  assert.equal(await builtCommit(dispatched, fake(history([build(199)])).get), '')
  assert.equal(await builtCommit(dispatched, fake(history([build(99, 'qvac/sdk-e2e')])).get), '')
  // A newer build of the same commit is listed first; the older run's own status still proves it.
  assert.equal(await builtCommit(dispatched, fake(history([build(120), build(99)])).get), HEAD)
  const fullPage = Array.from({ length: 100 }, (_, i) => build(1000 + i))
  assert.equal(await builtCommit(dispatched, fake(history(fullPage, [build(99)])).get), HEAD)
  const short = fake(history([build(120)], [build(99)]))
  assert.equal(await builtCommit(dispatched, short.get), '', 'a page under 100 is the last')
  assert.deepEqual(short.calls, [`commits/${HEAD}/statuses?per_page=100&page=1`])
  const own = fake()
  const selfNamed = { ...dispatched, display_title: `PR build and test ${DISPATCHED}` }
  assert.equal(await builtCommit(selfNamed, own.get), DISPATCHED)
  assert.deepEqual(own.calls, [])
})

test('the prebuild run must have built the pinned commit', async () => {
  const prRun = (sha) => ({
    path: PR_BUILD,
    event: 'workflow_run',
    head_sha: DISPATCHED,
    display_title: `PR build and test ${sha}`
  })
  const same = { 'pulls/7': pr(HEAD, REPO), 'actions/runs/99': prRun(HEAD) }
  assert.equal((await pinWith(same, { ref: 'refs/pull/7/head', prebuildRunId: '99' }).result).sha, HEAD)

  const moved = { 'pulls/7': pr(HEAD, REPO), 'actions/runs/99': prRun(OTHER) }
  await assert.rejects(pinWith(moved, { ref: 'refs/pull/7/head', prebuildRunId: '99' }).result, /run 99 built b{40}/)

  // A dispatch given sha but no PR builds its own branch, whatever its run name says.
  const named = { 'pulls/7': pr(HEAD, REPO), 'actions/runs/99': { ...prRun(HEAD), event: 'workflow_dispatch' } }
  await assert.rejects(pinWith(named, { ref: 'refs/pull/7/head', prebuildRunId: '99' }).result, /cannot tell/)

  const unknown = { 'actions/runs/99': { path: '.github/workflows/sdk-e2e.yml', event: 'workflow_run' } }
  await assert.rejects(pinWith(unknown, { prebuildRunId: '99' }).result, /cannot tell which commit/)
  await assert.rejects(pinWith({}, { prebuildRunId: '99' }).result, /no workflow run 99/)
})

test('github() maps 404 and 422 to null and fails closed on anything else', async () => {
  const seen = []
  const request = async (url, init) => {
    seen.push([url, init.headers.authorization])
    const status = Number(url.split('/').pop())
    return { ok: status === 200, status, json: async () => ({ status }) }
  }
  const get = github({ GITHUB_API_URL: 'https://api.test', GITHUB_REPOSITORY: REPO, GH_TOKEN: 't' }, request)
  assert.deepEqual(await get('x/200'), { status: 200 })
  assert.equal(await get('x/404'), null)
  assert.equal(await get('x/422'), null)
  await assert.rejects(get('x/500'), /HTTP 500/)
  assert.deepEqual(seen[0], [`https://api.test/repos/${REPO}/x/200`, 'Bearer t'])
})

test('main writes the pinned SHA, and refuses with an error and exit 1', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = {
    GITHUB_REPOSITORY: REPO,
    GITHUB_SHA: DISPATCHED,
    GITHUB_OUTPUT: join(dir, 'out'),
    GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    GH_TOKEN: 't',
    REF: '',
    PREBUILD_RUN_ID: ''
  }
  const none = async () => ({ ok: false, status: 404, json: async () => ({}) })
  const log = t.mock.method(console, 'log', () => {})

  assert.equal(await main(env, none), 0)
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), `sha=${DISPATCHED}\n`)
  assert.match(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'), new RegExp(DISPATCHED))

  assert.equal(await main({ ...env, REF: 'refs/pull/7/head' }, none), 1)
  assert.equal(await main({ ...env, PREBUILD_RUN_ID: '9; rm' }, none), 1)
  assert.equal(await main({ ...env, REF: 'x\n::stop-commands::t' }, none), 1)
  const lines = log.mock.calls.map((c) => String(c.arguments[0]))
  assert.ok(lines.every((l) => !l.includes('\n')), 'a dispatch input cannot start a second workflow command')
  assert.ok(lines.some((l) => l.includes("ref 'x%0A::stop-commands::t'")))
  const broken = async () => ({ ok: false, status: 500, json: async () => ({}) })
  assert.equal(await main({ ...env, REF: 'main' }, broken), 1)
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), `sha=${DISPATCHED}\n`)
  assert.ok(log.mock.calls.some((c) => String(c.arguments[0]).startsWith('::error title=Mobile tests refused::')))
})

test('commandData escapes what would end a workflow command line', () => {
  assert.equal(commandData('a%b\r\nc'), 'a%25b%0D%0Ac')
})

// Jobs in a workflow file as name -> text, split on two-space job keys under `jobs:`.
function jobs(file) {
  const text = readFileSync(join(root, '.github/workflows', file), 'utf8')
  const body = text.slice(text.indexOf('\njobs:\n'))
  const parts = body.split(/^ {2}([A-Za-z0-9_-]+):\n/m).slice(1)
  const out = {}
  for (let i = 0; i < parts.length; i += 2) out[parts[i]] = parts[i + 1]
  return out
}

test('_mobile.yml checks out only the pinned commit', () => {
  const text = readFileSync(join(root, '.github/workflows/_mobile.yml'), 'utf8')
  assert.doesNotMatch(text, /inputs\.ref \|\|/)
  const { pin: pinJob, check, test: testJob } = jobs('_mobile.yml')
  assert.match(pinJob, /uses: \.\/\.github\/actions\/mobile-pin-commit/)
  assert.doesNotMatch(pinJob, /environment:|secrets\./)
  for (const job of [check, testJob]) {
    assert.match(job, /needs: (pin|\[pin, check\])\n/)
    assert.match(job, /ref: \$\{\{ needs\.pin\.outputs\.sha \}\}/)
  }
})

test('every caller of _mobile.yml grants the pin job statuses: read', () => {
  const callers = readdirSync(join(root, '.github/workflows'))
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) => Object.entries(jobs(f)).map(([name, job]) => [`${f}:${name}`, job]))
    .filter(([, job]) => /uses: \.\/\.github\/workflows\/_mobile\.yml/.test(job))
  assert.ok(callers.length >= 5, `found ${callers.length} callers`)
  for (const [name, job] of callers) assert.match(job, /^ {6}statuses: read$/m, name)
})
