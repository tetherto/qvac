#!/usr/bin/env node
// Run one skill's evals with promptfoo against Claude Code, Codex, or both.
//
//   node .agents/evals/run.mjs <skill> [--host claude|codex|all] [--baseline]
//                                      [--repeat N] [-- <extra promptfoo eval args>]
//
// promptfoo and the agent SDKs run through npx at pinned versions, so the
// repository's package.json and lockfile stay untouched.

import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// promptfoo 0.128 accepts @openai/codex-sdk >=0.156.1 <0.173.0.
const PACKAGES = [
  'promptfoo@0.128.0',
  '@anthropic-ai/claude-agent-sdk@0.3.352',
  '@openai/codex-sdk@0.172.0',
]

const EVALS_DIR = dirname(fileURLToPath(import.meta.url))
const HOSTS = ['claude', 'codex']
// promptfoo's exit status when some tests failed, as opposed to a broken run.
const TESTS_FAILED = 100
// failureReason of a provider error, as opposed to a failed assertion.
const PROVIDER_ERROR = 2

function usage(message) {
  if (message) console.error(`error: ${message}\n`)
  console.error(
    'usage: node .agents/evals/run.mjs <skill> [--host claude|codex|all] [--baseline] [--repeat N] [-- <promptfoo args>]'
  )
  process.exit(2)
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    host: { type: 'string', default: 'claude' },
    baseline: { type: 'boolean', default: false },
    repeat: { type: 'string', default: '3' },
    help: { type: 'boolean', short: 'h', default: false },
  },
})
if (values.help) usage()
const [skill, ...extra] = positionals
if (!skill) usage('missing <skill>')

const casesFile = join(EVALS_DIR, 'cases', `${skill}.yaml`)
if (!existsSync(casesFile)) usage(`no cases for ${skill}: expected ${casesFile}`)

const hosts = values.host === 'all' ? HOSTS : [values.host]
if (!hosts.every((host) => HOSTS.includes(host))) usage(`unknown host: ${values.host}`)
const labels = values.baseline ? hosts.flatMap((h) => [h, `${h}-baseline`]) : hosts

// Fixtures belong to one run: promptfoo reads them until its last test ends, so
// a second run of the same skill must not rebuild them.
const workRoot = join(EVALS_DIR, '.work')
mkdirSync(workRoot, { recursive: true })
const workDir = mkdtempSync(join(workRoot, `${skill}-`))
process.on('exit', () => rmSync(workDir, { recursive: true, force: true }))
// Ctrl-C reaches promptfoo too. Outlive it, so the fixtures go last.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {})

const resultsDir = join(EVALS_DIR, 'results')
mkdirSync(resultsDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
// The run folder's random suffix keeps runs started together apart.
const output = join(resultsDir, `${skill}-${stamp}-${workDir.slice(-6)}.json`)

const agentHome = createAgentHome()
if (hosts.includes('codex')) checkFakeGh(agentHome)

const args = [
  '--yes',
  ...PACKAGES.flatMap((pkg) => ['--package', pkg]),
  'promptfoo',
  'eval',
  '--config', join(EVALS_DIR, 'promptfooconfig.yaml'),
  '--tests', casesFile,
  '--filter-providers', `^(${labels.join('|')})$`,
  '--repeat', values.repeat,
  '--no-cache',
  '--output', output,
  ...extra,
]

console.error(`Running ${skill} on ${labels.join(', ')} (repeat ${values.repeat}); results: ${output}`)
const child = spawn('npx', args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    PROMPTFOO_DISABLE_TELEMETRY: '1',
    PROMPTFOO_DISABLE_SHARING: '1',
    SKILL_EVAL_WORK_DIR: workDir,
    SKILL_EVAL_HOME: agentHome,
  },
})
const status = await new Promise((done) => {
  child.on('error', (error) => {
    console.error(`error: could not start npx: ${error.message}`)
    done(1)
  })
  child.on('close', (code) => done(code ?? 1))
})
process.exit(existsSync(output) ? summarize(output, status) : status || 1)

// A home directory for Codex without the user's configuration, instructions,
// skills, or MCP servers. Only the sign-in is shared, as a link so that a token
// refresh reaches the real file. Its shell profiles put the fake `gh` first
// again after the system profile has rebuilt PATH in a login shell.
function createAgentHome() {
  const home = join(workDir, 'home')
  const codexHome = join(home, '.codex')
  mkdirSync(codexHome, { recursive: true })
  const auth = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json')
  if (existsSync(auth)) symlinkSync(auth, join(codexHome, 'auth.json'))

  const bin = join(EVALS_DIR, 'bin').replaceAll("'", "'\\''")
  for (const profile of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc', '.profile']) {
    writeFileSync(join(home, profile), `export PATH='${bin}':"$PATH"\n`)
  }
  return home
}

// Stop before spending tokens if a login shell would reach the real `gh`.
function checkFakeGh(home) {
  const expected = join(EVALS_DIR, 'bin', 'gh')
  const shell = process.env.SHELL || '/bin/sh'
  const { PATH, USER, TMPDIR } = process.env
  const found = spawnSync(shell, ['-lc', 'command -v gh'], {
    encoding: 'utf8',
    env: { HOME: home, PATH, USER, TMPDIR, SHELL: shell },
  }).stdout?.trim()
  if (found !== expected) {
    console.error(`error: ${basename(shell)} login shells resolve gh to ${found || 'nothing'}, not ${expected}`)
    process.exit(1)
  }
}

// Print per-agent pass rates and return the exit status. "behavior" leaves out
// the routing assertions, which a baseline run cannot pass by construction, so
// with/without compares what the agent actually did. Tests with only routing
// assertions do not count towards it. For the same reason a baseline agent's
// failed assertions do not fail the run, but its provider errors do.
function summarize(path, status) {
  const ROUTING = new Set(['skill-used', 'not-skill-used'])
  const rows = new Map()
  let skillRuns = 0
  let failed = status !== 0 && status !== TESTS_FAILED
  for (const run of JSON.parse(readFileSync(path, 'utf8')).results.results) {
    const { label } = run.provider
    const row = rows.get(label) ?? { runs: 0, passed: 0, behaviorRuns: 0, behavior: 0, cost: 0 }
    const errored = run.failureReason === PROVIDER_ERROR
    const isBehavior = (assertion) => !ROUTING.has(assertion?.type)
    row.runs++
    row.passed += run.success ? 1 : 0
    // An errored run has no graded assertions, so ask the test what it checks.
    if ((run.testCase?.assert ?? []).some(isBehavior)) {
      const graded = (run.gradingResult?.componentResults ?? []).filter((g) => isBehavior(g.assertion))
      row.behaviorRuns++
      row.behavior += !errored && graded.length > 0 && graded.every((g) => g.pass) ? 1 : 0
    }
    row.cost += run.cost ?? 0
    rows.set(label, row)

    const baseline = label.endsWith('-baseline')
    if (!baseline) skillRuns++
    if (errored || (!baseline && !run.success)) failed = true
  }
  console.error('\nagent             runs  all asserts  behavior only  cost')
  for (const [label, r] of rows) {
    const pct = (n, total) =>
      (total ? `${n}/${total} (${Math.round((100 * n) / total)}%)` : 'n/a').padEnd(13)
    console.error(`${label.padEnd(17)} ${String(r.runs).padEnd(5)} ${pct(r.passed, r.runs)} ${pct(r.behavior, r.behaviorRuns)}  $${r.cost.toFixed(2)}`)
  }
  return failed || skillRuns === 0 ? 1 : 0
}
