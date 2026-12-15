'use strict'

const fs = require('bare-fs')
const path = require('bare-path')
const test = require('brittle')

const packageRoot = path.join(__dirname, '..', '..')

function readPackageFile(relativePath) {
  return fs.readFileSync(path.join(packageRoot, relativePath), 'utf8')
}

const packageJson = JSON.parse(readPackageFile('package.json'))
const projectJson = JSON.parse(readPackageFile('project.json'))
const vcpkgManifest = JSON.parse(readPackageFile('vcpkg.json'))
const cmakeSource = readPackageFile('CMakeLists.txt')
const testsCmakeSource = readPackageFile('addon/tests/CMakeLists.txt')
const bindingSource = readPackageFile('binding.js')
const nativeBindingSource = readPackageFile('addon/src/js-interface/binding.cpp')
const bciModelSource = readPackageFile('addon/src/model-interface/bci/BCIModel.cpp')
const gpuSmokeSource = readPackageFile('test/integration/gpu-smoke.test.js')

const FABRIC = '@qvac/fabric'
const FABRIC_PORT = 'qvac-fabric'
const GGML_SPEECH_PORT = 'ggml-speech'
const SPEECH_PORT = 'speech-cpp'
const DESKTOP_HOSTS = ['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64', 'win32-x64']
const MOBILE_HOSTS = ['android-arm64', 'ios']
const CUDA_CMAKE_OPTION = 'ENABLE_CUDA'
const CUDA_SCRIPTS = ['build:cuda', 'build:native:cuda']

function dependenciesNamed(port) {
  return vcpkgManifest.dependencies.filter((dependency) => dependency.name === port)
}

function statementsOf(source) {
  return source.split('\n').filter((line) => line.trim() !== '' && !line.trim().startsWith('//'))
}

test('[build] the ggml runtime is the shared @qvac/fabric prebuild', (t) => {
  t.ok(/qvac_addon_use_fabric\(\)/.test(cmakeSource))
  t.ok(/qvac_addon_link_fabric\(/.test(cmakeSource))
  t.ok(/qvac_addon_finalize\(/.test(cmakeSource))
  t.is(
    /find_package\(ggml/.test(cmakeSource),
    false,
    'ggml comes from fabric, not from a vcpkg port'
  )
  t.is(
    /GGML_AVAILABLE_BACKENDS/.test(cmakeSource),
    false,
    'fabric ships and loads its own backends'
  )
  t.is(/qvac-speech-ggml/.test(cmakeSource), false, 'no ggml-speech module pickup remains')
})

test('[build] the whisper engine links the fabric headers in place of the ggml archives', (t) => {
  t.ok(/qvac_addon_speech_engines\(whisper\)/.test(cmakeSource))
  t.is(/add_library\(ggml::/.test(cmakeSource), false, 'no ggml target is declared by hand')
})

test('[build] binding.js pre-loads @qvac/fabric, then resolves the addon, with literal specifiers only', (t) => {
  t.alike(statementsOf(bindingSource), [`require('${FABRIC}')`, 'module.exports = require.addon()'])
})

test('[build] the native module binds its fabric imports before exporting', (t) => {
  t.ok(/#include <qvac-addon\/fabric-bind\.h>/.test(nativeBindingSource))
  t.ok(/qvacAddonBindFabric\(\)/.test(nativeBindingSource))
})

test('[build] package.json declares the fabric runtime and its platform packages at one range', (t) => {
  const range = packageJson.dependencies[FABRIC]
  t.ok(range, `${FABRIC} must be a dependency`)
  DESKTOP_HOSTS.forEach((host) =>
    t.is(packageJson.optionalDependencies[`${FABRIC}-${host}`], range, host)
  )
  MOBILE_HOSTS.forEach((host) => {
    t.is(packageJson.peerDependencies[`${FABRIC}-${host}`], range, host)
    t.is(packageJson.peerDependenciesMeta[`${FABRIC}-${host}`].optional, true, host)
    t.is(packageJson.devDependencies[`${FABRIC}-${host}`], range, host)
  })
  t.is(packageJson.qvac, undefined, 'no ggml-speech build is recorded: the runtime is fabric')
})

test('[build] vcpkg does not acquire an independent runtime', (t) => {
  t.is(dependenciesNamed(GGML_SPEECH_PORT).length, 0)
  t.is(dependenciesNamed(FABRIC_PORT).length, 0)
  t.is(dependenciesNamed(SPEECH_PORT).length, 0)
})

test('[build] CUDA comes with the runtime: no CUDA option, feature, script or toolkit remains', (t) => {
  t.is(new RegExp(CUDA_CMAKE_OPTION).test(cmakeSource), false)
  t.is(/CUDA::/.test(cmakeSource), false)
  t.is(vcpkgManifest.features.cuda, undefined)
  CUDA_SCRIPTS.forEach((script) => t.is(packageJson.scripts[script], undefined, script))
  t.is(projectJson.targets.build.options.includeCuda, undefined)
  t.is(projectJson.targets.build.options.platformCmakeDefines, undefined)
})

test('[build] the published prebuilds need no Vulkan SDK', (t) => {
  t.is(projectJson.targets.build.options.includeVulkanSdk, undefined)
  t.is(vcpkgManifest.features.vulkan, undefined)
})

test('[build] backends are loaded on every platform, only through fabric', (t) => {
  t.ok(/qvac_fabric_load_backends\(\)/.test(bciModelSource))
  t.is(
    /ggml_backend_load_all_from_path\(/.test(bciModelSource),
    false,
    'a caller directory is never scanned'
  )
  t.is(
    /#if defined\(__ANDROID__\) \|\| defined\(__linux__\)/.test(bciModelSource),
    false,
    'the fabric runtime loads its backends as modules on Windows too'
  )
  t.is(
    /ggml_backend_load_all\(\)/.test(bciModelSource),
    false,
    'no default-search-path fallback remains'
  )
})

test('[build] the C++ tests link and stage the shared fabric runtime', (t) => {
  t.ok(/add_subdirectory\(addon\/tests\)/.test(cmakeSource))
  t.ok(
    /qvac_addon_stage_fabric_for_test\(test-bci-core \$\{qvac_fabric_target\}\)/.test(
      testsCmakeSource
    )
  )
  t.is(
    /ggml::/.test(testsCmakeSource),
    false,
    'the tests take ggml from the runtime, not from static archives'
  )
})

test('[build] the GPU smoke test accepts CUDA as a desktop backend', (t) => {
  t.ok(/id === 2 \|\| id === 3/.test(gpuSmokeSource))
})
