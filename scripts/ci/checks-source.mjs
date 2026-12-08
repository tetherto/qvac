#!/usr/bin/env node
// pr-checks.yml's installs beside the workspace one: resolve finds the release train a run checks; install sets one package
// up alone as main's pod checks did (npm, its sdk-source:workspace script, the train's tarballs, or none for self);
// check installs it and runs each target. Usage: resolve | install <source> <dir> [tarballs] | check <source> <dir> <project> <targets> [tarballs]

import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// Windows' npm is npm.cmd, which Node only starts through a shell.
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: 'inherit', shell: cmd === 'npm' && process.platform === 'win32', ...opts })
const capture = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim()
const TRAIN = '.github/scripts/release-train.mjs'
const BARE_TOOLCHAIN_LOCK = new URL('../../.github/bare-toolchain/package-lock.json', import.meta.url)

// npm skips the workspace lockfile, so pin cmake-toolchains to the Bare toolchain's: 2.2+ builds Android without the NDK
// compiler. npm rejects an override that differs from a direct dependency, so a direct one gets the same version.
function pinCmakeToolchains(manifest, version) {
  for (const deps of ['dependencies', 'devDependencies', 'optionalDependencies'])
    if (manifest[deps]?.['cmake-toolchains']) manifest[deps]['cmake-toolchains'] = version
  manifest.overrides = { ...manifest.overrides, 'cmake-toolchains': version }
  return manifest
}

function resolve(env) {
  let train = env.TRAIN_INPUT || ''
  let source = train ? env.SOURCE_INPUT || 'train' : ''
  let ref = env.REF_INPUT || ''
  // A train's backmerge into the default branch checks the published train: the commit npm records as its gitHead,
  // with every package from npm, since the default branch's copies outside the train may hold unpublished changes.
  const backmerge = (env.HEAD_REF || '').match(
    /^backmerge\/(release-train-([a-z0-9][a-z0-9-]*)-\d+\.\d+\.\d+)$/
  )
  if (
    !train &&
    backmerge &&
    env.BASE_REF === env.DEFAULT_BRANCH &&
    env.HEAD_REPO === env.REPOSITORY
  ) {
    train = backmerge[2]
    source = 'published'
    ref = capture('node', [TRAIN, 'published-commit', backmerge[1]])
  }
  const projects = train ? capture('node', [TRAIN, 'projects', train]) : ''
  console.log(train ? `Train ${train}, source ${source}, projects ${projects}` : 'No release train')
  appendFileSync(
    env.GITHUB_OUTPUT,
    `train=${train}\nsource=${source}\nref=${ref}\nprojects=${projects}\n`
  )
}

// Main's order: workspace's script is the install; train stages before installing; both npm sources then run the
// package's sdk-source:<source> script if it has one.
function install([source, dir, tarballs]) {
  if (!['npm', 'workspace', 'self', 'train', 'published'].includes(source) || !dir)
    throw new Error('usage: install <npm|workspace|self|train|published> <package-dir> [tarball-dir]')
  // Its targets install what they need, such as a pin to a version only this commit builds; it may have no package.json.
  if (source === 'self') return
  run('git', ['checkout', 'HEAD', '--', 'package.json'], { cwd: dir })
  rmSync(join(dir, 'node_modules'), { recursive: true, force: true })
  rmSync(join(dir, 'package-lock.json'), { force: true })
  if (source === 'workspace') return run('npm', ['run', 'sdk-source:workspace'], { cwd: dir })
  if (source === 'train') {
    if (!tarballs) throw new Error('the train source needs the tarball directory')
    run('node', [TRAIN, 'stage', dir, tarballs])
  }
  const version = JSON.parse(readFileSync(BARE_TOOLCHAIN_LOCK, 'utf8')).packages['node_modules/cmake-toolchains'].version
  const manifest = join(dir, 'package.json')
  writeFileSync(manifest, `${JSON.stringify(pinCmakeToolchains(JSON.parse(readFileSync(manifest, 'utf8')), version), null, 2)}\n`)
  // --ignore-scripts: a dependency's lifecycle script would run with the registry token in reach.
  run('npm', ['install', '--ignore-scripts'], { cwd: dir })
  if (source !== 'npm') run('npm', ['run', '--if-present', `sdk-source:${source}`], { cwd: dir })
}

// check installs the package from one source, then runs each target with its dependencies excluded, since the other
// workspace packages are not installed; a failed target fails the run after the rest have run, as main's checks did.
// Selection reads the default branch's graph, so a package this commit moved out of a directory is selected as that
// directory's project. Until the default branch has it, it is checked here too, from the renames package-paths.cjs records.
// Without a base the caller selected from this commit's graph, which already names the moved package.
function onBase(path) {
  const base = process.env.BASE_SHA
  if (!base) return true
  try {
    execFileSync('git', ['fetch', '--quiet', '--depth=1', 'origin', base], { stdio: 'ignore' })
  } catch {}
  try {
    execFileSync('git', ['cat-file', '-e', `${base}:${path}`], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function checkedPackages(dir, project) {
  const { PREVIOUS_NAMES, getPackageDir } = createRequire(import.meta.url)('../sdk/package-paths.cjs')
  const packages = existsSync(dir) ? [{ dir, project }] : []
  for (const slug of Object.keys(PREVIOUS_NAMES).filter((name) => PREVIOUS_NAMES[name].dir === dir)) {
    const to = getPackageDir(slug)
    if (packages.length && onBase(join(to, 'project.json'))) continue
    const name = JSON.parse(readFileSync(join(to, 'project.json'), 'utf8')).name
    console.log(`::notice::${name} moved out of ${dir} and is not on the base yet; checking it with ${project}`)
    packages.push({ dir: to, project: name })
  }
  if (!packages.length) {
    throw new Error(`${project}: ${dir} does not exist in this commit and no rename in scripts/sdk/package-paths.cjs names it`)
  }
  return packages
}

function check([source, selectedDir, selectedProject, targets, tarballs]) {
  let failed = 0
  for (const { dir, project } of checkedPackages(selectedDir, selectedProject)) {
    install([source, dir, tarballs])
    for (const target of targets.split(',').filter(Boolean)) {
      try {
        // The installs above rewrite manifests pnpm's lockfile does not know, so pnpm must not reinstall before nx.
        run('pnpm', [
          '--config.verify-deps-before-run=false',
          'exec',
          'nx',
          'run-many',
          '-t',
          target,
          '-p',
          project,
          '--exclude-task-dependencies',
          '--outputStyle=stream'
        ])
      } catch {
        console.log(`::error::${project} ${target} failed with the ${source} source`)
        failed++
      }
    }
  }
  if (failed) process.exit(1)
}

const [command, ...args] = process.argv.slice(2)
if (command === 'resolve') resolve(process.env)
else if (command === 'install') install(args)
else if (command === 'check') check(args)
else
  throw new Error(
    'usage: checks-source.mjs resolve | install <source> <dir> [tarballs] | check <source> <dir> <project> <targets> [tarballs]'
  )
