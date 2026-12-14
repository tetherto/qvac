'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')
const test = require('node:test')
const { spawnSync } = require('node:child_process')
const { builtinModules } = require('node:module')

const PACKAGE_ROOT = path.resolve(__dirname, '..', '..')
const PACKAGE_NAME = '@qvac/translation-nmtcpp'
const FABRIC_PACKAGE_ROOT = path.join(PACKAGE_ROOT, '..', 'fabric')
const PATCHED_BROTLI_BASELINE = '61d7eaeb094a6acbc23d9c2e54de9208175fda47'
const NPM_COMMAND = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const BARE_COMMAND = process.platform === 'win32' ? 'bare.cmd' : 'bare'
const JAVASCRIPT_FILE_PATTERN = /\.(?:cjs|js|mjs)$/
const TEST_FILE_PREFIX = 'test/integration/'
const IMPORT_PATTERNS = [
  /\b(?:require|loadModule)\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bimport\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
]
const BUILTIN_MODULES = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]))
const REQUIRED_FILES = [
  'index.js',
  'index.d.ts',
  'lib/bergamot-model-fetcher.js',
  'lib/bergamot-model-fetcher.d.ts',
  'lib/indictrans-model-fetcher.js',
  'lib/indictrans-model-fetcher.d.ts',
  'test/integration/bergamot.test.js',
  'test/mobile/integration-runtime.cjs'
]
const OPTIONAL_MODULES = ['bare-fetch', '@qvac/registry-client']
const LAZY_DEV_OPTIONAL_MODULES = new Set(['@qvac/registry-client'])
const TRANSITIVE_MISSING_MODULE = 'translation-nmtcpp-transitive-missing'
const NODE_BARE_MODULE_SHIM = `
const Module = require('node:module')
const nodePath = require('node:path')
const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'bare-fs') return {}
  if (request === 'bare-path') return nodePath
  return originalLoad.call(this, request, parent, isMain)
}
`

test('Brotli resolves exclusively from its patched native registry', () => {
  const configuration = JSON.parse(
    fs.readFileSync(path.join(PACKAGE_ROOT, 'vcpkg-configuration.json'), 'utf8')
  )
  const registries = configuration.registries.filter((registry) =>
    registry.packages.includes('brotli')
  )

  assert.equal(registries.length, 1)
  assert.equal(registries[0].kind, 'git')
  assert.equal(registries[0].repository, 'https://github.com/microsoft/vcpkg')
  assert.equal(registries[0].baseline, PATCHED_BROTLI_BASELINE)
  assert.deepEqual(registries[0].packages, ['brotli'])
})

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  return result.stdout
}

function packTarball(packageRoot, packDestination) {
  const output = run(
    NPM_COMMAND,
    ['pack', '--json', '--ignore-scripts', '--pack-destination', packDestination],
    packageRoot
  )
  return JSON.parse(output)[0]
}

function installTarball(consumerRoot, tarballPath, fabricTarballPath) {
  fs.mkdirSync(consumerRoot)
  fs.writeFileSync(
    path.join(consumerRoot, 'package.json'),
    `${JSON.stringify({ name: 'translation-package-consumer', private: true }, null, 2)}\n`
  )
  run(
    NPM_COMMAND,
    [
      'install',
      '--ignore-scripts',
      '--omit=dev',
      '--omit=optional',
      '--no-audit',
      '--no-fund',
      '--no-package-lock',
      ...(fabricTarballPath ? [fabricTarballPath] : []),
      tarballPath
    ],
    consumerRoot
  )
}

function packageNameFromSpecifier(specifier) {
  return specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0]
}

function importedModules(source) {
  return IMPORT_PATTERNS.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1])
  )
}

function isExternalModule(specifier) {
  return (
    !specifier.startsWith('.') &&
    !specifier.startsWith('/') &&
    !specifier.startsWith('node:') &&
    !BUILTIN_MODULES.has(specifier) &&
    packageNameFromSpecifier(specifier) !== PACKAGE_NAME
  )
}

function optionalPeerModules(packageJson) {
  return new Set(
    Object.keys(packageJson.peerDependencies || {}).filter(
      (moduleName) => packageJson.peerDependenciesMeta?.[moduleName]?.optional === true
    )
  )
}

function declaredModulesForFile(packageJson, filePath) {
  const dependencies = filePath.startsWith(TEST_FILE_PREFIX)
    ? { ...packageJson.dependencies, ...packageJson.devDependencies }
    : packageJson.dependencies
  return new Set([...Object.keys(dependencies || {}), ...optionalPeerModules(packageJson)])
}

function assertFileImportsDeclared(packageRoot, filePath, packageJson) {
  const source = fs.readFileSync(path.join(packageRoot, filePath), 'utf8')
  const declaredModules = declaredModulesForFile(packageJson, filePath)
  importedModules(source)
    .filter(isExternalModule)
    .forEach((specifier) => {
      const moduleName = packageNameFromSpecifier(specifier)
      if (LAZY_DEV_OPTIONAL_MODULES.has(moduleName)) return
      assert.ok(declaredModules.has(moduleName), `${filePath} declares ${moduleName}`)
    })
}

function assertDeclaredImports(packageRoot, packageJson, packedFiles) {
  packedFiles
    .filter((filePath) => JAVASCRIPT_FILE_PATTERN.test(filePath))
    .forEach((filePath) => assertFileImportsDeclared(packageRoot, filePath, packageJson))
}

function assertRuntimeProbe(consumerRoot, installedRoot) {
  const probe = `
const bergamot = require('@qvac/translation-nmtcpp/lib/bergamot-model-fetcher')
const indictrans = require('@qvac/translation-nmtcpp/lib/indictrans-model-fetcher')

if (bergamot.getBergamotFileNames('en', 'it').modelName !== 'model.enit.intgemm.alphas.bin') {
  throw new Error('Bergamot model fetcher probe failed')
}
if (indictrans.getIndicTransFileName() !== 'ggml-indictrans2-en-indic-dist-200M-q4_0.bin') {
  throw new Error('IndicTrans model fetcher probe failed')
}
require(${JSON.stringify(path.join(installedRoot, 'test/mobile/integration-runtime.cjs'))})
require.resolve('@qvac/translation-nmtcpp')
require.resolve('@qvac/translation-nmtcpp/addonLogging')
require.resolve('@qvac/translation-nmtcpp/marian')
`
  const result = spawnSync(BARE_COMMAND, ['-e', probe], {
    cwd: consumerRoot,
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
}

function optionalModuleRoot(consumerRoot, moduleName) {
  return path.join(consumerRoot, 'node_modules', ...moduleName.split('/'))
}

function removeOptionalModules(consumerRoot) {
  OPTIONAL_MODULES.forEach((moduleName) => {
    fs.rmSync(optionalModuleRoot(consumerRoot, moduleName), { recursive: true, force: true })
  })
}

function writeOptionalModule(consumerRoot, moduleName, source) {
  const moduleRoot = optionalModuleRoot(consumerRoot, moduleName)
  fs.mkdirSync(moduleRoot, { recursive: true })
  fs.writeFileSync(
    path.join(moduleRoot, 'package.json'),
    `${JSON.stringify({ name: moduleName, main: 'index.js' })}\n`
  )
  fs.writeFileSync(path.join(moduleRoot, 'index.js'), source)
}

function writeOptionalModules(consumerRoot, sourceForModule) {
  OPTIONAL_MODULES.forEach((moduleName) => {
    writeOptionalModule(consumerRoot, moduleName, sourceForModule(moduleName))
  })
}

function optionalDependencyProbe(expectedBergamotMessage, expectedIndicTransMessage) {
  return `
const bergamot = require('@qvac/translation-nmtcpp/lib/bergamot-model-fetcher')
const indictrans = require('@qvac/translation-nmtcpp/lib/indictrans-model-fetcher')

async function rejectionMessage(action) {
  try {
    await action()
  } catch (error) {
    return error.message
  }
  throw new Error('Expected model download to fail')
}

async function verify() {
  const bergamotMessage = await rejectionMessage(() =>
    bergamot.downloadBergamotFromFirefox('en', 'it', 'unused')
  )
  const indictransMessage = await rejectionMessage(() =>
    indictrans.downloadIndicTransFromRegistry('en-indic-200M-q4_0', 'unused')
  )
  if (!bergamotMessage.includes(${JSON.stringify(expectedBergamotMessage)})) {
    throw new Error(bergamotMessage)
  }
  if (!indictransMessage.includes(${JSON.stringify(expectedIndicTransMessage)})) {
    throw new Error(indictransMessage)
  }
}

verify().catch((error) => {
  console.error(error)
  if (globalThis.Bare) {
    Bare.exit(1)
  } else {
    globalThis.process.exitCode = 1
  }
})
`
}

function assertProbe(command, consumerRoot, probe) {
  const result = spawnSync(command, ['-e', probe], {
    cwd: consumerRoot,
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, `${command}\n${result.stdout}${result.stderr}`)
}

function assertProbeAcrossRuntimes(consumerRoot, probe) {
  assertProbe(process.execPath, consumerRoot, `${NODE_BARE_MODULE_SHIM}\n${probe}`)
  assertProbe(BARE_COMMAND, consumerRoot, probe)
}

function assertDirectMissingOptionalDependencies(consumerRoot) {
  removeOptionalModules(consumerRoot)
  assertProbeAcrossRuntimes(
    consumerRoot,
    optionalDependencyProbe(
      'Install bare-fetch to download Bergamot translation models',
      'Install @qvac/registry-client to download IndicTrans translation models'
    )
  )
}

function assertOptionalDependencyInitializationErrors(consumerRoot) {
  writeOptionalModules(
    consumerRoot,
    (moduleName) => `throw new Error(${JSON.stringify(`${moduleName} initialization failed`)})\n`
  )
  assertProbeAcrossRuntimes(
    consumerRoot,
    optionalDependencyProbe(
      'bare-fetch initialization failed',
      '@qvac/registry-client initialization failed'
    )
  )
}

function assertTransitiveMissingDependencies(consumerRoot) {
  writeOptionalModules(
    consumerRoot,
    () => `require(${JSON.stringify(TRANSITIVE_MISSING_MODULE)})\n`
  )
  assertProbeAcrossRuntimes(
    consumerRoot,
    optionalDependencyProbe(TRANSITIVE_MISSING_MODULE, TRANSITIVE_MISSING_MODULE)
  )
}

function assertOptionalDependencyErrors(consumerRoot) {
  assertDirectMissingOptionalDependencies(consumerRoot)
  assertOptionalDependencyInitializationErrors(consumerRoot)
  assertTransitiveMissingDependencies(consumerRoot)
}

test('Brittle is a development-only dependency', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  assert.equal(packageJson.dependencies.brittle, undefined)
  assert.equal(packageJson.devDependencies.brittle, '^3.4.0')
})

test('packed tarball preserves the public package contract', () => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-package-'))

  try {
    const packed = packTarball(PACKAGE_ROOT, temporaryRoot)
    const packedFiles = packed.files.map((entry) => entry.path)
    const packedFileSet = new Set(packedFiles)
    REQUIRED_FILES.forEach((filePath) => assert.ok(packedFileSet.has(filePath), filePath))

    const consumerRoot = path.join(temporaryRoot, 'consumer')
    const tarballPath = path.join(temporaryRoot, packed.filename)
    // A Fabric version introduced alongside the addon may not be on npm yet.
    const fabricTarballPath = fs.existsSync(path.join(FABRIC_PACKAGE_ROOT, 'package.json'))
      ? path.join(temporaryRoot, packTarball(FABRIC_PACKAGE_ROOT, temporaryRoot).filename)
      : undefined
    installTarball(consumerRoot, tarballPath, fabricTarballPath)

    const installedRoot = path.join(consumerRoot, 'node_modules', '@qvac', 'translation-nmtcpp')
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(installedRoot, 'package.json'), 'utf8')
    )
    assert.equal(packageJson.dependencies['bare-fs'], '^4.5.1')
    assert.equal(packageJson.dependencies['bare-os'], '^3.9.3')
    assert.equal(packageJson.dependencies['bare-process'], '^4.2.2')
    assert.equal(packageJson.dependencies['bare-url'], '^2.1.6')
    assert.equal(packageJson.devDependencies['bare-os'], undefined)
    assert.equal(packageJson.devDependencies['bare-process'], undefined)
    assert.equal(packageJson.peerDependencies['bare-fetch'], '^3.0.1')
    assert.equal(packageJson.peerDependencies['@qvac/registry-client'], undefined)
    assert.equal(packageJson.dependencies['@qvac/registry-client'], undefined)
    assert.equal(packageJson.devDependencies['@qvac/registry-client'], '^0.6.1')
    assert.equal(packageJson.peerDependenciesMeta['bare-fetch'].optional, true)
    assert.equal(packageJson.peerDependenciesMeta['@qvac/registry-client'], undefined)
    assertDeclaredImports(installedRoot, packageJson, packedFiles)
    assertRuntimeProbe(consumerRoot, installedRoot)
    assertOptionalDependencyErrors(consumerRoot)
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true })
  }
})
