import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { deletedPackageRoots, select } from '../select-projects.mjs'

const project = (name) => ({
  name,
  data: { root: `packages/${name}`, tags: ['ci:addons'], targets: { lint: {} } }
})

const graph = {
  nodes: Object.fromEntries(['removed', 'renamed', 'survivor'].map((name) => [name, project(name)]))
}

// Exercise Git's actual rename and deletion handling against two commits.
test('finds fully removed and relocated packages while keeping partial deletions', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'deleted-package-selection-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const git = (args) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' })
  const write = (path, content) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), content)
  }
  const commit = (subject) => {
    git(['add', '.'])
    git([
      '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', subject
    ])
    return git(['rev-parse', 'HEAD']).trim()
  }
  git(['init', '-q'])
  write('packages/removed/package.json', '{"name":"removed"}\n')
  write('packages/removed/project.json', '{}\n')
  write('packages/removed/src/index.js', 'export {}\n')
  write('packages/renamed/package.json', '{"name":"renamed"}\n')
  write('packages/renamed/project.json', '{}\n')
  write('packages/renamed/src/index.js', 'export {}\n')
  write('packages/survivor/package.json', '{"name":"survivor"}\n')
  write('packages/survivor/nested/package.json', '{}\n')
  write('packages/survivor/README.md', 'fixture\n')
  write('packages/partial/package.json', '{"name":"partial"}\n')
  write('packages/partial/project.json', '{}\n')
  write('packages/partial/src/index.js', 'export {}\n')
  const base = commit('base')
  rmSync(join(cwd, 'packages/removed'), { recursive: true })
  renameSync(join(cwd, 'packages/renamed'), join(cwd, 'relocated'))
  rmSync(join(cwd, 'packages/survivor/nested/package.json'))
  rmSync(join(cwd, 'packages/survivor/README.md'))
  rmSync(join(cwd, 'packages/partial/package.json'))
  const head = commit('remove package manifests')
  assert.deepEqual(
    deletedPackageRoots({ base, head }, git), new Set(['packages/removed', 'packages/renamed'])
  )
  assert.deepEqual(deletedPackageRoots({ base, head: base }, git), new Set())
})

for (const [label, affected] of [
  ['affected projects and surviving dependents', ['removed', 'renamed', 'survivor']],
  ['the shared CI sweep', null]
]) {
  test(`excludes package deletions from ${label}`, () => {
    const { matrices, projects } = select({
      graph,
      affected,
      targets: ['lint'],
      labels: {},
      deletedRoots: new Set(['packages/removed', 'packages/renamed'])
    })
    assert.deepEqual(projects.map(({ name }) => name), ['survivor'])
    assert.deepEqual(matrices.lint.map(({ project }) => project), ['survivor'])
  })
}

test('keeps the original selection when there are no package deletions', () => {
  const { projects } = select({ graph, affected: ['survivor', 'renamed'], targets: ['lint'], labels: {} })
  assert.deepEqual(projects.map(({ name }) => name), ['renamed', 'survivor'])
})

test('keeps a surviving consumer without building or restoring its removed provider', () => {
  const configurations = { 'linux-x64': { ci: { runner: 'linux' } } }
  const native = (name, dependsOn) => {
    const node = project(name)
    node.data.targets.build = { configurations, dependsOn }
    return node
  }
  const graph = {
    nodes: {
      removed: native('removed', []),
      shared: native('shared', []),
      survivor: native('survivor', [{ target: 'link:platform', projects: ['removed', 'shared'] }])
    }
  }
  const { matrices, projects } = select({
    graph,
    affected: ['removed', 'survivor'],
    targets: ['build'],
    labels: { linux: 'fixture-linux' },
    deletedRoots: new Set(['packages/removed'])
  })
  assert.deepEqual(projects.map(({ name, providers }) => [name, providers]), [['survivor', ['shared']]])
  assert.deepEqual(matrices.build.map(({ project }) => project), ['survivor'])
  assert.deepEqual(matrices['build:providers'].map(({ project }) => project), ['shared'])
})
