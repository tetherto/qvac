'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { builtinModules } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')
const { spawnSync } = require('node:child_process')
const packageJson = require('../../package.json')
const textChunker = require('@qvac/tts-ggml/text-chunker')
const textStreamAccumulator = require('@qvac/tts-ggml/text-stream-accumulator')
const legacyTextStreamAccumulator = require('../../lib/textStreamAccumulator.js')
const { npmCommand } = require('../npm-cli')

const packageRoot = path.resolve(__dirname, '../..')
const registryScript = 'scripts/download-tts-ggml-models.js'
const runtimeExtensions = new Set(['.cjs', '.js', '.mjs'])
const externalSpecifierPattern =
  /(?:require\s*\(\s*|import\s*\(\s*|(?:import|export)\s+(?:[^'"]*?\s+from\s+)?)(['"])([^'"]+)\1/g
const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)])
const runtimeProbes = [
  '@qvac/tts-ggml',
  '@qvac/tts-ggml/text-chunker',
  '@qvac/tts-ggml/text-stream-accumulator',
  '@qvac/langdetect-text',
  'bare-https',
  'bare-process',
  'bare-stream',
  'bare-url'
]
const developmentOnlyModules = ['@qvac/asr-ggml', 'bare-subprocess', 'brittle']
const werAsrPackage = '@qvac/asr-ggml'
const caretRangePattern = /^\^\d+\.\d+\.\d+$/
const lazilyLoadedDevDependencies = new Set(['@qvac/registry-client'])
const lazilyLoadedDevDependenciesByFile = new Map([
  ['examples/pcm-chunk-player.js', new Set(['bare-subprocess'])]
])

function runNpm(arguments_, cwd) {
  const [command, args] = npmCommand(arguments_)
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  return result.stdout
}

function runPack(destination) {
  const arguments_ = ['pack', '--json', '--ignore-scripts']
  if (destination) arguments_.push('--pack-destination', destination)
  else arguments_.push('--dry-run')
  return JSON.parse(runNpm(arguments_, packageRoot))[0]
}

function packedFileNames() {
  return new Set(runPack().files.map(({ path: filePath }) => filePath))
}

function packageName(specifier) {
  return specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0]
}

function declaredRuntimePackages() {
  return new Set([
    ...Object.keys(packageJson.dependencies || {}),
    ...Object.keys(packageJson.optionalDependencies || {}),
    ...Object.keys(packageJson.peerDependencies || {})
  ])
}

function externalSpecifiers(source) {
  const specifiers = []
  for (const match of source.matchAll(externalSpecifierPattern)) {
    const specifier = match[2]
    if (
      !specifier.startsWith('.') &&
      !specifier.startsWith('/') &&
      !specifier.startsWith('#') &&
      !nodeBuiltins.has(specifier)
    ) {
      specifiers.push(specifier)
    }
  }
  return specifiers
}

function declaredPackagesFor(filePath) {
  const runtime = declaredRuntimePackages()
  if (filePath.startsWith('test/')) {
    return new Set([...runtime, ...Object.keys(packageJson.devDependencies || {})])
  }
  return runtime
}

function isLazilyLoadedDevDependency(filePath, name) {
  if (lazilyLoadedDevDependencies.has(name)) return true
  return lazilyLoadedDevDependenciesByFile.get(filePath)?.has(name) === true
}

function undeclaredImports(filePath, declaredPackages) {
  if (!runtimeExtensions.has(path.extname(filePath))) return []
  const source = fs.readFileSync(path.join(packageRoot, filePath), 'utf8')
  return externalSpecifiers(source)
    .map(packageName)
    .filter((name) => name !== packageJson.name && !declaredPackages.has(name))
    .filter((name) => !isLazilyLoadedDevDependency(filePath, name))
    .map((name) => `${filePath}: ${name}`)
}

// What a relative specifier can name: a file, the file with a module
// extension, or a directory's index.js.
function relativeImportCandidates(filePath, specifier) {
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(filePath), specifier))
  const base = target.replace(/\/$/, '')
  if (base === '.' || base === '') return ['index.js']
  return [base, `${base}.js`, `${base}.cjs`, `${base}.json`, `${base}/index.js`]
}

// The packaged integration suite runs from the tarball, where a module the
// files list leaves out does not exist even though the repository has it.
function readPackageFile(filePath) {
  return fs.readFileSync(path.join(packageRoot, filePath), 'utf8')
}

function unpackedRelativeImports(files, read = readPackageFile) {
  const missing = []
  for (const filePath of files) {
    if (!runtimeExtensions.has(path.extname(filePath))) continue
    const source = read(filePath)
    for (const match of source.matchAll(externalSpecifierPattern)) {
      const specifier = match[2]
      if (!specifier.startsWith('.')) continue
      if (
        !relativeImportCandidates(filePath, specifier).some((candidate) => files.has(candidate))
      ) {
        missing.push(`${filePath}: ${specifier}`)
      }
    }
  }
  return [...new Set(missing)].sort()
}

function undeclaredPublishedImports(files) {
  const undeclared = []
  for (const filePath of files) {
    undeclared.push(...undeclaredImports(filePath, declaredPackagesFor(filePath)))
  }
  return [...new Set(undeclared)].sort()
}

function writeConsumerPackage(consumerRoot) {
  const consumerPackage = { name: 'tts-ggml-contract-probe', private: true }
  fs.writeFileSync(path.join(consumerRoot, 'package.json'), `${JSON.stringify(consumerPackage)}\n`)
}

function installTarball(consumerRoot, tarballPath) {
  runNpm(
    [
      'install',
      '--ignore-scripts',
      '--omit=dev',
      '--no-audit',
      '--no-fund',
      '--no-package-lock',
      tarballPath
    ],
    consumerRoot
  )
}

function resolveFrom(consumerRoot, specifier) {
  const probe = `require.resolve(${JSON.stringify(specifier)})`
  return spawnSync(process.execPath, ['-e', probe], { cwd: consumerRoot, encoding: 'utf8' })
}

function assertRuntimeProbesResolve(consumerRoot) {
  runtimeProbes.forEach((specifier) => {
    const result = resolveFrom(consumerRoot, specifier)
    assert.equal(result.status, 0, `${specifier}: ${result.stdout}${result.stderr}`)
  })
}

function assertDevelopmentModulesAbsent(consumerRoot) {
  developmentOnlyModules.forEach((specifier) => {
    const result = resolveFrom(consumerRoot, specifier)
    assert.notEqual(result.status, 0, `production install must not include ${specifier}`)
  })
}

test('enhanced examples have package scripts', () => {
  assert.equal(
    packageJson.scripts['example:chatterbox-enhanced'],
    'bare examples/chatterbox-enhanced.js "Hello from enhanced Chatterbox."'
  )
  assert.equal(
    packageJson.scripts['example:supertonic-enhanced'],
    'bare examples/supertonic-enhanced.js "Hello from enhanced Supertonic."'
  )
  assert.equal(
    packageJson.scripts['example:parler-enhanced'],
    'bare examples/parler-enhanced.js "Hello from enhanced Parler."'
  )
})

test('WER helper uses asr-ggml as a development dependency', () => {
  assert.equal(packageJson.dependencies['@qvac/transcription-whispercpp'], undefined)
  assert.equal(packageJson.dependencies['@qvac/asr-ggml'], undefined)
  assert.match(packageJson.devDependencies[werAsrPackage], caretRangePattern)
  const source = fs.readFileSync(path.join(packageRoot, 'test/utils/runWhisper.js'), 'utf8')
  assert.match(source, /@qvac\/asr-ggml/)
  assert.doesNotMatch(source, /transcription-whispercpp/)
  assert.match(source, /function loadAsrGgml/)
})

test('WER asr-ggml binding links in a mobile app: it loads through #host-addon alone', () => {
  const binding = fs.readFileSync(
    path.join(packageRoot, 'node_modules', werAsrPackage, 'binding.js'),
    'utf8'
  )
  assert.match(binding, /require\('#host-addon'\)/)
  assert.doesNotMatch(binding, /require\.addon\s*\(/)
})

test('workspace installs link the speech development dependencies across version bumps', () => {
  const lockfile = fs
    .readFileSync(path.join(packageRoot, '../../pnpm-lock.yaml'), 'utf8')
    .replace(/\r\n/g, '\n')
  for (const [consumer, provider] of [
    ['asr-ggml', 'decoder-audio'],
    ['tts-ggml', 'asr-ggml']
  ]) {
    const importer = lockfile.split(`\n  packages/${consumer}:\n`)[1]?.split(/\n {0,2}\S/, 1)[0]
    assert.ok(importer, `missing workspace importer for ${consumer}`)
    assert.ok(
      importer.includes(
        `      '@qvac/${provider}':\n        specifier: workspace:*\n        version: link:../${provider}`
      ),
      `${consumer} must link local ${provider} regardless of the registry range`
    )
  }
})

test('bare-subprocess and brittle are development dependencies', () => {
  assert.equal(packageJson.dependencies['bare-subprocess'], undefined)
  assert.equal(packageJson.devDependencies['bare-subprocess'], '^6.2.1')
  assert.equal(packageJson.dependencies.brittle, undefined)
  assert.equal(packageJson.devDependencies.brittle, '^3.17.0')
})

test('published commands include their runtime files', () => {
  // Download tooling only: keep `@qvac/registry-client` off the published
  // runtime graph so consumer installs do not pull a second hyperdb copy.
  // ^0.6.1 keeps the transitive hyperdb on the v6 line used in-repo.
  assert.equal(packageJson.devDependencies['@qvac/registry-client'], '^0.6.1')
  assert.equal(packageJson.dependencies['@qvac/registry-client'], undefined)
  const files = packedFileNames()
  assert.ok(files.has(registryScript))
  assert.ok(files.has('examples/chatterbox-enhanced.js'))
  assert.ok(files.has('examples/supertonic-enhanced.js'))
  assert.ok(files.has('examples/parler-enhanced.js'))
  for (const helper of [
    'mossBackend',
    'mossGpuValidation',
    'gpuOnly',
    'testThreads',
    'perf-helper'
  ]) {
    assert.ok(files.has(`test/utils/${helper}.js`))
  }
})

test('published runtime files declare their external imports', () => {
  assert.deepEqual(undeclaredPublishedImports(packedFileNames()), [])
})

test('published files find every relative import inside the tarball', () => {
  const files = packedFileNames()
  assert.ok(files.has('test/integration/chatterbox-kv-cache-gpu.test.js'))
  assert.deepEqual(unpackedRelativeImports(files), [])
})

test('the relative import check names a module the tarball leaves out', () => {
  const sources = {
    'index.js': "require('./lib/engine')\n",
    'lib/engine.js': '',
    'examples/tts.js': "require('../')\n",
    'test/integration/kv.test.js': [
      "require('../..')",
      "require('../utils/runTTS')",
      "require('../utils/kvCacheMatrix')"
    ].join('\n'),
    'test/utils/runTTS.js': ''
  }
  const files = new Set(Object.keys(sources))
  assert.deepEqual(
    unpackedRelativeImports(files, (filePath) => sources[filePath]),
    ['test/integration/kv.test.js: ../utils/kvCacheMatrix']
  )
})

test('production tarball install includes promoted runtime modules', () => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-ggml-contract-'))

  try {
    const packed = runPack(temporaryRoot)
    const consumerRoot = path.join(temporaryRoot, 'consumer')
    fs.mkdirSync(consumerRoot)
    writeConsumerPackage(consumerRoot)
    installTarball(consumerRoot, path.join(temporaryRoot, packed.filename))
    assertRuntimeProbesResolve(consumerRoot)
    assertDevelopmentModulesAbsent(consumerRoot)
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true })
  }
})

test('package root exposes runtime and type entry points', () => {
  assert.equal(packageJson.exports['.'].types, './index.d.ts')
  assert.equal(packageJson.exports['.'].default, './index.js')
})

test('public helper subpaths include stable and compatible names', () => {
  assert.equal(
    packageJson.exports['./text-stream-accumulator'].default,
    './lib/textStreamAccumulator.js'
  )
  assert.equal(
    packageJson.exports['./lib/textStreamAccumulator.js'].default,
    './lib/textStreamAccumulator.js'
  )
  assert.equal(packageJson.exports['./text-chunker'].default, './lib/textChunker.js')
  assert.equal(typeof textChunker.splitTtsText, 'function')
  assert.equal(typeof textStreamAccumulator.accumulateTextStream, 'function')
  assert.equal(
    textStreamAccumulator.accumulateTextStream,
    legacyTextStreamAccumulator.accumulateTextStream
  )
})
