#!/usr/bin/env node
// The one selection pass. It resolves the commits a run compares, lets `nx show projects --affected` pick the packages
// on the CI contract, checks their project.json against the standard (docs/ci/workflow-standard.md), and turns each
// target's configurations into job rows.

import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CPP_TEST_KEYS, PREBUILD_KEYS } from './prebuild-status/lib.mjs'
import { PACKAGE_NAME } from './workspace-install.mjs'

export const TAG = 'ci:addons'
// Every group of packages on the contract: ci:addons runs in the shared groups, ci:sdk (the SDK pod) in sdk-checks.yml and
// sdk-e2e.yml; the publish, benchmark and cache groups serve both. ci:libs (JavaScript libraries) joins only the publish groups.
export const TAGS = ['ci:addons', 'ci:sdk']

// The standard target names. The groups run only these, and a package on the contract declares only these.
export const TARGETS = [
  'lint',
  'typecheck',
  'test:unit',
  'verify:generated',
  'verify:deps',
  'ci:setup',
  'ci:system',
  'build',
  'link:platform',
  'cpp:lint',
  'cpp:build',
  'cpp:tests',
  'test:integration',
  'test:backend',
  'test:mobile',
  'cache:models',
  'benchmark',
  'publish:pre',
  'publish',
  'publish:post'
]

// A configuration is named <platform>-<arch>[-<variant>] and holds only args or commands and a ci
// object with its runner, any extra host setup and the labels that select it.
export const CONFIG_NAME = /^(linux|android|ios|darwin|win32)-(x64|arm64)(-[a-z0-9]+)?$/
const CONFIG_KEYS = ['args', 'commands', 'ci']
const CI_KEYS = ['runner', 'setup', 'labels']
// A labels key is a PR label, base:<branch> with an optional trailing * for a PR into that branch, or dispatch:<name>
// for a configuration that only a dispatch naming <name> runs.
const LABEL_KEY = /^(base:[a-z0-9._-]+\*?|dispatch:[a-z0-9-]+|[a-z0-9-]+)$/
// Host setup a configuration may ask for; each is one workflow step, its version pinned in nx.json. cuda-jetson puts
// CUDA 12 for Jetson beside the host's CUDA 13 and exports only QVAC_CUDA_JETSON_PATH; java is JDK 17 and android the
// Android SDK, for a desktop leg that builds Kotlin; node22 runs the leg on Node 22 instead of the LTS; xdna provisions
// XRT and IRON for fabric's XDNA backend.
const SETUP = ['cuda', 'cuda-jetson', 'rocm', 'python', 'java', 'android', 'node22', 'xdna']

// The metadata a target may carry, and on which targets. toolchain is nx.json's, merged into every build target.
const METADATA = {
  timeoutMinutes: null,
  toolchain: ['build'],
  workspaceInstall: ['build'],
  mobile: ['test:mobile'],
  publish: ['publish'],
  // Prebuild directories besides the platform ones that the meta package ships, such as fabric's include and share.
  prebuildExtraDirs: ['publish'],
  secrets: ['test:integration', 'test:backend', 'benchmark', 'test:mobile', 'cpp:tests', 'cache:models'],
  // A model directory no manifest lists: { path, keyFiles }, relative to the package; cache:models fills it.
  // { path, plan: true } instead: the target plans its own models (_desktop.yml).
  modelCache: ['test:integration'],
  baseline: ['cpp:tests'],
  perfReport: ['test:integration'],
  // Toolkits a check target needs on pr-checks' runner, from CHECK_SETUP.
  setup: ['lint', 'typecheck', 'test:unit', 'verify:generated', 'verify:deps'],
  // The runner key (reusable-runner-names.yml) a package's checks job runs on instead of Ubuntu, such as macos_26 for a
  // package only Apple's toolchain builds. Every check target that names one names the same.
  runner: ['lint', 'typecheck', 'test:unit', 'verify:generated', 'verify:deps'],
  // How the checks install the package in place of the pnpm workspace: npm alone, as a consumer would, its own
  // sdk-source:workspace script, or self, its targets alone; published also checks against npm on its release branch.
  sources: ['test:unit']
}
export const CHECK_SETUP = ['python', 'java', 'android-ndk', 'bare']
const CHECK_TARGETS = METADATA.setup
const SOURCES = ['npm', 'workspace', 'self', 'published']
// Secrets a target may ask for by name; each is named once in _desktop.yml, _mobile.yml or _cpp-tests.yml, never indexed.
export const SECRETS = [
  'QASE_API_TOKEN',
  'HF_TOKEN',
  'MODEL_S3_BUCKET',
  'GITHUB_TOKEN',
  'MQTT_HOST',
  'MQTT_USERNAME',
  'MQTT_PASSWORD',
  'MQTT_CA_CERT',
  'MQTT_CLIENT_CERT',
  'MQTT_CLIENT_KEY'
]
// platformPackages publishes one npm package per platform before the meta; nameTransform renames the GPR build;
// githubRelease names the GitHub release created after the npm publish; releaseGuard checks the release PR
// (pr-checks.yml); releaseNotes needs the version's CHANGELOG section before the npm publish; maxTarballBytes warns on a
// platform package packed over that many bytes and publishes it first.
const PUBLISH_KEYS = [
  'tagPrefix',
  'platformPackages',
  'nameTransform',
  'githubRelease',
  'releaseGuard',
  'releaseNotes',
  'maxTarballBytes'
]
const MOBILE_KEYS = [
  'devicefarmProject',
  'enablesPerf',
  'jobTimeoutMinutes',
  'mochaTimeoutMs',
  'perTestTimeoutMinutes',
  'perfReport',
  'waitforTimeoutMs',
  'mode',
  'devicePoolsVar',
  'projectArnVar'
]
// A producer row builds its own app and drives the device itself; its pools and project come from repository variables.
const VAR_NAME = /^[A-Z][A-Z0-9_]*$/
// Each needs its secret named in _mobile.yml's PROJECT_ARN.
export const DEVICEFARM_PROJECTS = [
  'LLAMACPP_EMBED',
  'LLM',
  'OCR_FASTTEXT',
  'NMTCPP',
  'ASR_GGML',
  'TTS_GGML',
  'AUDIOGEN_GGML',
  'WHISPERCPP',
  'DECODER_AUDIO'
]

// benchmark's report configuration reads every other configuration's results, so it runs once, after them, never as a row.
export const REPORT = 'report'
const isReport = (target, config) => target === 'benchmark' && config === REPORT

export function configurations(project, target) {
  const entries = Object.entries(project.targets[target].configurations ?? {})
  return entries.filter(([config]) => !isReport(target, config)).map(([config, cfg]) => {
    const where = `${project.name} ${target} configuration ${config}`
    const m = config.match(CONFIG_NAME)
    if (!m) throw new Error(`${where}: the name must be <platform>-<arch>[-<variant>]`)
    const extra = Object.keys(cfg).filter((k) => !CONFIG_KEYS.includes(k))
    if (extra.length)
      throw new Error(
        `${where}: only ${CONFIG_KEYS.join(', ')} are allowed, found ${extra.join(', ')}`
      )
    const ciExtra = Object.keys(cfg.ci ?? {}).filter((k) => !CI_KEYS.includes(k))
    if (ciExtra.length)
      throw new Error(`${where}: ci holds only ${CI_KEYS.join(', ')}, found ${ciExtra.join(', ')}`)
    if (!cfg.ci?.runner) throw new Error(`${where}: ci.runner names the runner key it runs on`)
    const setup = cfg.ci.setup ?? []
    const unknown = setup.filter((s) => !SETUP.includes(s))
    if (unknown.length)
      throw new Error(`${where}: ci.setup takes ${SETUP.join(', ')}, found ${unknown.join(', ')}`)
    const labels = cfg.ci.labels ?? null
    if (labels !== null && target !== 'test:integration')
      throw new Error(`${where}: ci.labels routes test:integration configurations only`)
    if (labels !== null) {
      const bad = Object.entries(labels).filter(([k, v]) => !LABEL_KEY.test(k) || typeof v !== 'string')
      if (!Object.keys(labels).length || bad.length)
        throw new Error(`${where}: ci.labels maps each PR label or base:<branch> to the suite it passes`)
    }
    return {
      config,
      runnerKey: cfg.ci.runner,
      platform: m[1],
      arch: m[2],
      tags: m[3] ?? '',
      setup,
      labels
    }
  })
}

export function checkMetadata(project, target) {
  const meta = project.targets[target]?.metadata ?? {}
  for (const key of Object.keys(meta)) {
    const on = METADATA[key]
    if (on === undefined || (on && !on.includes(target)))
      throw new Error(
        `${project.name} ${target}: metadata.${key} is not part of the package standard`
      )
  }
  if (meta.workspaceInstall && Object.entries(meta.workspaceInstall).some(([platform, names]) =>
    !CONFIG_NAME.test(`${platform}-x64`) ||
    !Array.isArray(names) ||
    names.some((name) => typeof name !== 'string' || !PACKAGE_NAME.test(name))
  )) throw new Error(`${project.name} ${target}: metadata.workspaceInstall maps platforms to package names`)
  if (meta.mobile) {
    const extra = Object.keys(meta.mobile).filter((k) => !MOBILE_KEYS.includes(k))
    if (extra.length)
      throw new Error(
        `${project.name} ${target}: metadata.mobile takes ${MOBILE_KEYS.join(', ')}, found ${extra.join(', ')}`
      )
    if (meta.mobile.mode === 'producer') {
      const pools = Object.entries(meta.mobile.devicePoolsVar ?? {})
      if (
        !VAR_NAME.test(meta.mobile.projectArnVar ?? '') ||
        !pools.length ||
        pools.some(([p, v]) => !['Android', 'iOS'].includes(p) || !VAR_NAME.test(v))
      )
        throw new Error(
          `${project.name} ${target}: a producer names projectArnVar and devicePoolsVar ({Android, iOS}) as variable names`
        )
    } else if (meta.mobile.mode !== undefined)
      throw new Error(`${project.name} ${target}: metadata.mobile.mode takes producer only`)
    else if (!DEVICEFARM_PROJECTS.includes(meta.mobile.devicefarmProject))
      throw new Error(
        `${project.name} ${target}: no Device Farm project secret is mapped for '${meta.mobile.devicefarmProject}'`
      )
  }
  const badSetup = (meta.setup ?? []).filter((s) => !CHECK_SETUP.includes(s))
  if (badSetup.length)
    throw new Error(`${project.name} ${target}: metadata.setup takes ${CHECK_SETUP.join(', ')}, found ${badSetup.join(', ')}`)
  const badSources = (meta.sources ?? []).filter((s) => !SOURCES.includes(s))
  if (badSources.length)
    throw new Error(`${project.name} ${target}: metadata.sources takes ${SOURCES.join(', ')}, found ${badSources.join(', ')}`)
  const unknownSecrets = (meta.secrets ?? []).filter((s) => !SECRETS.includes(s))
  if (unknownSecrets.length)
    throw new Error(
      `${project.name} ${target}: metadata.secrets takes ${SECRETS.join(', ')}, found ${unknownSecrets.join(', ')}`
    )
  if (meta.modelCache) {
    const { path, keyFiles, plan, ...extra } = meta.modelCache
    const keyed = Array.isArray(keyFiles) && keyFiles.length > 0 && plan === undefined
    const planned = plan === true && keyFiles === undefined
    if (typeof path !== 'string' || !(keyed || planned) || Object.keys(extra).length)
      throw new Error(
        `${project.name} ${target}: metadata.modelCache takes path and either a non-empty keyFiles or plan: true`
      )
  }
  if (meta.publish) {
    const extra = Object.keys(meta.publish).filter((k) => !PUBLISH_KEYS.includes(k))
    if (extra.length)
      throw new Error(
        `${project.name} ${target}: metadata.publish takes ${PUBLISH_KEYS.join(', ')}, found ${extra.join(', ')}`
      )
    const max = meta.publish.maxTarballBytes
    if (max !== undefined && !(Number.isSafeInteger(max) && max > 0 && meta.publish.platformPackages))
      throw new Error(
        `${project.name} ${target}: metadata.publish.maxTarballBytes is a positive byte count and needs platformPackages`
      )
  }
  return meta
}

// One row per configuration; a target without any is one job per package, on whatever runner the group picks.
export function rows(project, target, labels) {
  const meta = checkMetadata(project, target)
  const base = {
    project: project.name,
    dir: project.root,
    target,
    timeout: meta.timeoutMinutes ?? 0,
    meta,
    jsBuild: jsBuild({ data: { targets: project.targets } }),
    // The workspace toolchain pins live on nx.json's build target defaults.
    toolchain: project.targets.build?.metadata?.toolchain ?? {},
    config: '',
    platform: '',
    arch: '',
    tags: '',
    setup: [],
    labels: null,
    runner: ''
  }
  // Nx gives every target a configurations object, empty when it has none. publish:post's configurations only name
  // the platforms its dependencies run on after publishing, so it stays one row per package.
  if (target === 'publish:post' || !Object.keys(project.targets[target]?.configurations ?? {}).length) return [base]
  return configurations(project, target).map((cfg) => {
    const runner = labels[cfg.runnerKey]
    if (!runner)
      throw new Error(
        `${project.name} ${target} configuration ${cfg.config}: unknown runner key ${cfg.runnerKey}`
      )
    const workspaceInstall = project.targets.build?.metadata?.workspaceInstall?.[cfg.platform] ?? []
    return { ...base, ...cfg, runner, workspaceInstall }
  })
}

export function parseRunnerLabels(yaml) {
  return Object.fromEntries(
    [...yaml.matchAll(/echo "([a-z0-9_]+)=([^"]+)" >> "\$GITHUB_OUTPUT"/g)].map((m) => [m[1], m[2]])
  )
}

// A build with configurations builds native prebuilds; one without is a JavaScript build, which gets no build row and
// no prebuilds to restore, and which the publish groups run before packing.
export const nativeBuild = (n) =>
  Object.keys(n.data.targets.build?.configurations ?? {}).length > 0
export const jsBuild = (n) => Boolean(n.data.targets.build) && !nativeBuild(n)

// The runner label of a package's checks job, from its check targets' metadata.runner; empty runs it on Ubuntu.
export function checkRunner(n, labels) {
  const keys = [...new Set(CHECK_TARGETS.map((t) => n.data.targets[t]?.metadata?.runner).filter(Boolean))]
  if (keys.length > 1)
    throw new Error(`${n.name}: its check targets name different runners: ${keys.join(', ')}`)
  if (!keys.length) return ''
  if (!labels[keys[0]]) throw new Error(`${n.name}: metadata.runner names unknown runner key ${keys[0]}`)
  return labels[keys[0]]
}

// configs, when set, keeps only those configurations: a mobile dispatch runs its one platform. prLabels and baseRef
// route the configurations that declare ci.labels; see routeLabelled. releasedProviders builds consumers against
// their providers' installed npm release: no provider rows for them, and no provider prebuilds to restore.
export function select({
  graph: trustedGraph,
  affected,
  targets,
  labels,
  configs = [],
  prLabels = [],
  baseRef = '',
  dispatch = false,
  tags = [TAG],
  releasedProviders = false,
  deletedRoots = new Set()
}) {
  // Omit deletions from the trusted graph before selecting packages or resolving their native providers.
  const graph = deletedRoots.size
    ? {
        ...trustedGraph,
        nodes: Object.fromEntries(
          Object.entries(trustedGraph.nodes).filter(([, n]) => !deletedRoots.has(n.data.root))
        )
      }
    : trustedGraph
  // tags names the groups a workflow serves.
  const tagged = Object.values(graph.nodes).filter((n) => n.data.tags?.some((t) => tags.includes(t)))
  const chosen = tagged.filter((n) => affected === null || affected.includes(n.name))
  const out = { matrices: {}, projects: [] }
  for (const t of targets) out.matrices[t] = []
  const common = (n) => {
    const dir = n.data.root.split('/').pop()
    const slug = slugOf(n)
    const providers = providersOf(graph, n.name)
    return {
      slug,
      npm: npmName(n),
      key: dir,
      // The npm name whose platform packages provide the addon's symbols, and the slugs whose prebuilds it restores.
      provider: providers.length ? npmName(graph.nodes[providers[0]]) : '',
      providers: releasedProviders ? [] : providers.map((p) => graph.nodes[p].data.root.split('/').pop()),
      targets: ['build'],
      // A package without a native build has no prebuilds to restore.
      hasBuild: nativeBuild(n),
      jsBuild: jsBuild(n),
      sources: n.data.targets['test:unit']?.metadata?.sources ?? []
    }
  }
  for (const n of chosen) {
    const project = { name: n.name, root: n.data.root, targets: n.data.targets }
    const own = targets.filter((t) => n.data.targets[t] && (t !== 'build' || nativeBuild(n)))
    if (!own.length) continue
    const c = { ...common(n), targets: own }
    out.projects.push({
      name: n.name,
      dir: n.data.root,
      ...c,
      benchmarkReport: Boolean(n.data.targets.benchmark?.configurations?.[REPORT]),
      cppBaseline: Boolean(n.data.targets['cpp:tests']?.metadata?.baseline),
      perfReport: n.data.targets['test:integration']?.metadata?.perfReport ?? null,
      checkSetup: [
        ...new Set(CHECK_TARGETS.flatMap((t) => n.data.targets[t]?.metadata?.setup ?? []))
      ],
      checkRunner: checkRunner(n, labels),
      releaseGuard: Boolean(n.data.targets.publish?.metadata?.publish?.releaseGuard),
      prebuildStatus: PREBUILD_KEYS.includes(c.key),
      cppStatus: CPP_TEST_KEYS.includes(c.key)
    })
    for (const t of own) {
      for (const r of rows(project, t, labels)) {
        if (configs.length && r.config && !configs.includes(r.config)) continue
        out.matrices[t].push({ ...r, ...c })
      }
    }
  }
  if (out.matrices['test:integration']) {
    const routed = routeLabelled(out.matrices['test:integration'], { prLabels, baseRef, dispatch })
    out.matrices['test:integration'] = routed.plain
    out.matrices['test:integration:labelled'] = routed.labelled
  }
  // A baseline package runs its C++ tests on every pull request, without the label, so new tests cannot land skipped
  // (QVAC-25289); these rows build and test it alone.
  const baseline = new Set(out.projects.filter((p) => p.cppBaseline).map((p) => p.name))
  if (out.matrices['cpp:tests']) {
    const tests = out.matrices['cpp:tests'].filter((r) => baseline.has(r.project))
    out.matrices['cpp:tests:baseline'] = tests
    // Only the builds those test hosts restore, not the package's every platform.
    const hosts = new Set(tests.map((r) => `${r.project}@${r.platform}-${r.arch}`))
    if (out.matrices.build)
      out.matrices['build:baseline'] = out.matrices.build.filter((r) => hosts.has(`${r.project}@${r.config}`))
  }
  // Providers build first, once per configuration, for the rows each build matrix and C++ lint feed.
  if (out.matrices.build) {
    const lint = out.matrices['cpp:lint'] ?? []
    const feeds = {
      'build:providers': [...out.matrices.build, ...lint],
      'build:baseline:providers': [...(out.matrices['build:baseline'] ?? []), ...lint],
      'cpp:lint:providers': lint
    }
    for (const [name, consumers] of Object.entries(feeds))
      out.matrices[name] = providerRows(graph, releasedProviders ? [] : consumers, { labels, common })
    // A selected provider's own build rows move into its provider rows, so each configuration builds once.
    const id = (r) => `${r.project}@${r.config}`
    for (const [name, into] of [
      ['build', 'build:providers'],
      ['build:baseline', 'build:baseline:providers']
    ]) {
      if (!out.matrices[name]) continue
      const providing = providersIn(graph, out.matrices[name])
      const have = new Set(out.matrices[into].map(id))
      for (const r of out.matrices[name])
        if (providing.has(r.project) && !have.has(id(r))) out.matrices[into].push(r)
      out.matrices[name] = out.matrices[name].filter((r) => !providing.has(r.project))
    }
  }
  return out
}

// Rows whose configuration declares ci.labels run only when a label, the PR's base branch or a dispatch selects them,
// never on the stage labels; the first matching key in declaration order gives the suite the command reads as CI_SUITE.
export function routeLabelled(matrix, { prLabels = [], baseRef = '', dispatch = false }) {
  const plain = []
  const labelled = []
  const matches = (key) =>
    key.startsWith('base:')
      ? key.endsWith('*')
        ? baseRef.startsWith(key.slice(5, -1))
        : baseRef === key.slice(5)
      : key.startsWith('dispatch:')
        ? dispatch && prLabels.includes(key.slice(9))
        : prLabels.includes(key)
  for (const row of matrix) {
    if (!row.labels) {
      plain.push(row)
      continue
    }
    const hit = Object.keys(row.labels).find(matches)
    if (hit !== undefined) labelled.push({ ...row, label: hit, suite: row.labels[hit] })
  }
  return { plain, labelled }
}

const npmName = (n) => n.data.metadata?.js?.packageName ?? n.name
// The name in a package's release branches, tags and artifacts: its directory under packages/, else its unscoped npm
// name, so plugins/opencode releases from release-opencode-plugin-<x.y.z>.
export const slugOf = (n) =>
  n.data.root.startsWith('packages/')
    ? n.data.root.split('/').pop()
    : npmName(n).replace(/^@[^/]+\//, '')

// The contract packages whose link:platform one of this package's targets depends on, in declaration order. A
// provider off the contract is still built inside each consumer job, through the target's own dependencies.
export function providersOf(graph, name) {
  const out = []
  for (const target of Object.values(graph.nodes[name]?.data.targets ?? {}))
    for (const dep of target.dependsOn ?? [])
      if (dep?.target === 'link:platform')
        for (const p of dep.projects ?? [])
          if (p !== name && graph.nodes[p]?.data.tags?.some((t) => TAGS.includes(t)) && !out.includes(p)) out.push(p)
  return out
}

// The selected rows' packages that another package in the graph links through link:platform.
function providersIn(graph, selected) {
  const all = new Set(Object.keys(graph.nodes).flatMap((name) => providersOf(graph, name)))
  return new Set(selected.map((r) => r.project).filter((p) => all.has(p)))
}

// One build row per provider and configuration the consumer rows use; a configuration the provider lacks fails.
export function providerRows(graph, consumers, { labels, common }) {
  const out = []
  const seen = new Set()
  for (const row of consumers) {
    for (const name of providersOf(graph, row.project)) {
      const key = `${name}@${row.config}`
      if (seen.has(key)) continue
      seen.add(key)
      const n = graph.nodes[name]
      if (!n.data.targets.build)
        throw new Error(`${name}: ${row.project} links its link:platform, but it has no build target`)
      const project = { name, root: n.data.root, targets: n.data.targets }
      const match = rows(project, 'build', labels).find((r) => r.config === row.config)
      if (!match)
        throw new Error(
          `${name}: ${row.project} ${row.target} configuration ${row.config} needs ${name}'s build configuration ${row.config}, which it does not define`
        )
      out.push({ ...match, ...common(n) })
    }
  }
  return out
}

// "desktop=test:integration+test:backend" adds one matrix holding both targets' rows, for targets that share a job.
export function combine(matrices, spec = '') {
  const out = {}
  for (const part of spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [name, targets] = part.split('=')
    out[name] = targets.split('+').flatMap((t) => matrices[t] ?? [])
  }
  return out
}

const git = (args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim()

// Whether a changed path matches one of the globs (* within a directory, ** across them).
export function touchesAny(globs, paths) {
  const res = globs.map(
    (g) =>
      new RegExp(
        `^${g
          .split('**')
          .map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
          .join('.*')}$`
      )
  )
  return paths.some((p) => res.some((re) => re.test(p)))
}
const ZERO = /^0+$/

// Which commits a run compares. A pull request, on either PR event, is compared from its common ancestor with the
// base, as GitHub's "Files changed" shows it. workflow_call carries its caller's event, so it needs no row of its own.
export function resolveRange({ eventName, event, packages = [], defaultBranch, sha, ref }) {
  if (packages.length) return { explicit: packages }
  // A release-<dir>-<x.y.z> push publishes exactly the package its name holds, never its dependents.
  const release =
    eventName === 'push' && (ref ?? '').match(/^refs\/heads\/release-(.+)-\d+\.\d+\.\d+$/)
  if (release) return { explicit: [release[1]] }
  const pr = event.pull_request
  if (pr)
    return {
      base: pr.base.sha,
      head: pr.head.sha,
      mergeBase: true,
      headRepo: pr.head.repo?.full_name
    }
  if (eventName === 'merge_group')
    return { base: event.merge_group.base_sha, head: event.merge_group.head_sha }
  if (eventName === 'push') {
    const head = event.after || sha
    if (event.before && !ZERO.test(event.before)) return { base: event.before, head }
    return { base: `origin/${defaultBranch}`, head, mergeBase: true }
  }
  if (eventName === 'workflow_dispatch' && defaultBranch && ref !== `refs/heads/${defaultBranch}`) {
    return { base: `origin/${defaultBranch}`, head: sha, mergeBase: true }
  }
  return { all: true }
}

// The base and head commits, fetched (commits and trees only) so Nx can diff them; a merge base for a PR or a new branch.
export function shas(range, run = git) {
  const fetch = (rev, from = 'origin') =>
    run(['fetch', '--no-tags', '--filter=blob:none', from, rev])
  for (const rev of [range.base, range.head]) {
    if (rev.startsWith('origin/')) continue
    try {
      fetch(rev)
    } catch (e) {
      if (rev !== range.head || !range.headRepo) throw e
      fetch(rev, `https://github.com/${range.headRepo}.git`)
    }
  }
  return {
    base: range.mergeBase ? run(['merge-base', range.base, range.head]) : range.base,
    head: range.head
  }
}

// The trusted graph still contains removed packages. Disabling rename detection finds moved manifests
// at their original paths. Keep a project in CI if any tracked files remain under its root.
export function deletedPackageRoots({ base, head }, run = git) {
  const paths = run([
    'diff', '--name-only', '-z', '--no-renames', '--diff-filter=D', base, head, '--', 'packages/'
  ])
  const roots = paths.split('\0').flatMap((path) => {
    const match = /^(packages\/[^/]+)\/package\.json$/.exec(path)
    return match ? [match[1]] : []
  })
  if (!roots.length) return new Set()
  const remaining = new Set(run(['ls-tree', '--name-only', '-z', head, '--', ...roots]).split('\0'))
  return new Set(roots.filter((root) => !remaining.has(root)))
}

const LOCKFILE_SELECTION = join(
  dirname(fileURLToPath(import.meta.url)),
  '../actions/nx-project-matrix/lockfile-selection.mjs'
)

// main's lockfile selection, which Nx misses since nx.json sets projectsAffectedByDependencyUpdates to []: a lockfile
// change adds the packages whose installed dependencies changed and their dependents, and a root package.json, .npmrc
// or pnpmfile change selects every package. Returns lockfile-selection.mjs's { mode: 'all' | '', extra: [names] }.
export function lockfileSelection({ base, head }, run = git, root = '.') {
  const paths = run(['diff', '--name-only', base, head])
  if (!paths.split('\n').includes('pnpm-lock.yaml')) return { mode: '', extra: [] }
  const dir = mkdtempSync(join(tmpdir(), 'lockfile-'))
  const files = []
  for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    for (const [rev, side] of [
      [base, 'base'],
      [head, 'head']
    ]) {
      const file = join(dir, `${side}-${name}`)
      // A revision without the file leaves no file, which lockfile-selection.mjs reads as every package.
      try {
        writeFileSync(file, run(['show', `${rev}:${name}`]))
      } catch {}
      files.push(file)
    }
  }
  return JSON.parse(
    execFileSync('node', [LOCKFILE_SELECTION, root, ...files], {
      input: `${paths}\n`,
      encoding: 'utf8'
    })
  )
}

// The graph's projects a list names, by Nx name, package directory or slug.
const byName = (graph, names) =>
  Object.values(graph.nodes)
    .filter(
      (n) =>
        names.includes(n.name) ||
        names.includes(n.data.root.split('/').pop()) ||
        names.includes(slugOf(n))
    )
    .map((n) => n.name)

function main(env) {
  // A workflow_run build passes its PR's event, rebuilt from the API; any other run reads its own.
  const event = JSON.parse(env.PR_EVENT || readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
  const targets = env.TARGETS.split(/[\s,]+/).filter(Boolean)
  const unknown = targets.filter((t) => !TARGETS.includes(t))
  if (unknown.length) throw new Error(`not standard targets: ${unknown.join(', ')}`)
  const nx = (args, opts = {}) =>
    execFileSync('pnpm', ['exec', 'nx', ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      ...opts
    })
  const tmp = join(env.RUNNER_TEMP, 'nx-graph.json')
  nx(['graph', `--file=${tmp}`], { stdio: 'inherit' })
  const graph = JSON.parse(readFileSync(tmp, 'utf8')).graph
  const range = resolveRange({
    eventName: env.GITHUB_EVENT_NAME,
    event,
    sha: env.GITHUB_SHA,
    ref: env.GITHUB_REF,
    packages: (env.PACKAGES || '').split(/[\s,]+/).filter(Boolean),
    defaultBranch: event.repository?.default_branch
  })
  // affected stays null for "every tagged package": no change worth comparing, or commits that could not be fetched.
  let affected = null
  let deletedRoots = new Set()
  // The commits compared, for a package's own checks to diff; empty when nothing was compared.
  let compared = { base: '', head: '' }
  if (range.explicit) {
    affected = byName(graph, range.explicit)
  } else if (!range.all) {
    try {
      const { base, head } = shas(range)
      compared = { base, head }
      console.log(`Comparing ${base}..${head}`)
      deletedRoots = deletedPackageRoots(compared)
      affected = JSON.parse(
        nx(['show', 'projects', '--affected', `--base=${base}`, `--head=${head}`, '--json'])
      )
      const lock = lockfileSelection({ base, head })
      if (lock.mode === 'all') {
        console.log(
          '::notice::pnpm-lock.yaml changed in a way no single package owns; selecting every tagged package'
        )
        affected = null
      } else if (lock.extra.length) {
        console.log(
          `::notice::installed dependencies changed in ${lock.extra.join(' ')} and their dependents; selected too`
        )
        affected = [...new Set([...affected, ...byName(graph, lock.extra)])]
      }
    } catch (e) {
      affected = null
      console.log(
        `::warning::could not compare ${range.base}..${range.head}, selecting every tagged package: ${e.message}`
      )
    }
  }
  // Shared CI files belong to no package, so nx affects none; a caller that lists them checks every package, as main's
  // Merge Guard ran sanity checks across every addon for them.
  const allOn = (env.ALL_ON || '').split(/[\s,]+/).filter(Boolean)
  if (affected !== null && allOn.length && compared.base) {
    if (touchesAny(allOn, git(['diff', '--name-only', compared.base, compared.head]).split('\n'))) {
      console.log('::notice::shared CI files changed; selecting every tagged package')
      affected = null
    }
  }
  const labels = parseRunnerLabels(
    readFileSync('.github/workflows/reusable-runner-names.yml', 'utf8')
  )
  // As main's label-triggered runs: a label routes when it is the one just applied, a base branch on a PR's opening or
  // push; a dispatch names its labels.
  const pr = event.pull_request
  const prLabels = pr
    ? event.action === 'labeled' && event.label
      ? [event.label.name]
      : []
    : (env.LABELS || '').split(/[\s,]+/).filter(Boolean)
  const result = select({
    graph,
    affected,
    targets,
    labels,
    prLabels,
    baseRef: pr && ['opened', 'synchronize'].includes(event.action) ? pr.base.ref : '',
    dispatch: !pr && env.GITHUB_EVENT_NAME === 'workflow_dispatch',
    tags: (env.TAGS || TAG).split(/[\s,]+/).filter(Boolean),
    configs: (env.CONFIGS || '').split(/[\s,]+/).filter(Boolean),
    releasedProviders: env.RELEASED_PROVIDERS === 'true',
    deletedRoots
  })
  Object.assign(result.matrices, combine(result.matrices, env.COMBINE))
  for (const [t, r] of Object.entries(result.matrices))
    console.log(
      `${t}: ${r.map((x) => `${x.project}${x.config ? `@${x.config}` : ''}`).join(' ') || 'none'}`
    )
  appendFileSync(
    env.GITHUB_OUTPUT,
    `matrices=${JSON.stringify(result.matrices)}\nprojects=${JSON.stringify(result.projects)}\nrunners=${JSON.stringify(labels)}\nany=${result.projects.length > 0}\nbase=${compared.base}\nhead=${compared.head}\n`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.env)
