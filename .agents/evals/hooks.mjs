// promptfoo extension hook: build one fixture repository per skill before the
// eval starts, and put the fake `gh` first on PATH for every agent run.
//
// For each skill named in the tests' `vars.skill`, two fixtures are written:
//   <run folder>/<skill>/with     every repo skill, as Claude Code and Codex see them
//   <run folder>/<skill>/without  the same, minus the skill under test (baseline arm)
// run.mjs creates the run folder, passes it in SKILL_EVAL_WORK_DIR, and removes it.
// Each fixture is a committed git repository, so promptfoo's copy_working_dir
// clones it per test and reports `workingDir` and `workspaceDiff` to asserts.

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FIXTURE_REF } from './lib/assert.mjs'

const EVALS_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(EVALS_DIR, '../..')
const WORK_DIR = process.env.SKILL_EVAL_WORK_DIR
const SKILLS_DIR = '.agents/skills'

// Context every agent gets in the real repository.
const BASE_FILES = ['AGENTS.md', 'CLAUDE.md', 'package.json']

// Copy what git tracks or would track, never ignored files: node_modules, build
// output, and a local .npmrc must not reach the fixture.
function copyIntoFixture(dir, relativePath, target = relativePath) {
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', relativePath],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
    .split('\0')
    .filter((file) => file && existsSync(join(REPO_ROOT, file)))
  if (!files.length) throw new Error(`Fixture path has no files: ${relativePath}`)
  for (const file of files) {
    const destination = join(dir, target, relative(relativePath, file))
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(join(REPO_ROOT, file), destination, { recursive: true, dereference: true })
  }
}

function readFixtureSpec(skill) {
  const specPath = join(EVALS_DIR, 'fixtures', skill, 'fixture.json')
  if (!existsSync(specPath)) return { include: [] }
  return JSON.parse(readFileSync(specPath, 'utf8'))
}

// The developer's own git configuration still applies, so turn off signing: the
// fixture identity has no key. A failure throws with git's message.
function git(dir, args) {
  execFileSync(
    'git',
    [
      '-c', 'user.name=skill-eval',
      '-c', 'user.email=skill-eval@example.invalid',
      '-c', 'commit.gpgsign=false',
      ...args,
    ],
    { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] }
  )
}

function buildFixture(skill, variant) {
  if (!existsSync(join(REPO_ROOT, SKILLS_DIR, skill, 'SKILL.md'))) {
    throw new Error(`Unknown skill: ${skill}`)
  }
  const dir = join(WORK_DIR, skill, variant)
  mkdirSync(dir, { recursive: true })

  const spec = readFixtureSpec(skill)
  for (const path of [...BASE_FILES, ...(spec.include ?? [])]) copyIntoFixture(dir, path)

  // Codex discovers .agents/skills; Claude Code discovers .claude/skills (what
  // `/setup claude` links). Copies, not links: copy_working_dir refuses links
  // that leave the fixture.
  for (const target of ['.agents/skills', '.claude/skills']) {
    copyIntoFixture(dir, SKILLS_DIR, target)
    if (variant === 'without') rmSync(join(dir, target, skill), { recursive: true, force: true })
  }

  // Harness output (the fake gh log) stays out of the workspace diff.
  writeFileSync(join(dir, '.gitignore'), '.eval/\nnode_modules/\n')
  git(dir, ['init', '--quiet', '--initial-branch=main'])
  git(dir, ['add', '--all', '--force'])
  git(dir, ['commit', '--quiet', '--no-verify', '--message', `fixture for ${skill} (${variant})`])
  // Assertions compare with this ref, because HEAD moves if the agent commits.
  git(dir, ['update-ref', FIXTURE_REF, 'HEAD'])
}

export async function extensionHook(hookName, context) {
  if (hookName !== 'beforeAll') return context
  if (!WORK_DIR) throw new Error('SKILL_EVAL_WORK_DIR is not set: start evals with run.mjs')

  process.env.PATH = `${join(EVALS_DIR, 'bin')}:${process.env.PATH}`

  const skills = new Set()
  for (const test of context.suite?.tests ?? []) {
    if (typeof test.vars?.skill === 'string') skills.add(test.vars.skill)
  }
  for (const skill of skills) {
    buildFixture(skill, 'with')
    buildFixture(skill, 'without')
  }
  return context
}
