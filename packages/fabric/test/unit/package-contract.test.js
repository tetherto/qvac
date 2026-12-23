'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { evaluate, packageRoot } = require('./helpers')
const packageJson = require('../../package.json')
const projectJson = require('../../project.json')
const vcpkgJson = require('../../vcpkg.json')

const ADDON_UNAVAILABLE = './addon-unavailable.js'
const slicerUrl = pathToFileURL(
  path.resolve(packageRoot, '../../scripts/ci/slice-platform-packages.mjs')
).href

function read(file) {
  return fs.readFileSync(path.join(packageRoot, file), 'utf8')
}

// ld64 `-exported_symbols_list` glob -> anchored RegExp (`*` and `?` only).
function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp('^' + escaped.replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
}

// Walk the conditional map the way Bare does: the first key that is `default`
// or one of the host's platform/arch conditions wins, recursively.
function importsTargetForHost(host) {
  const conditions = host.split('-')
  let target = packageJson.imports['#host-addon']
  while (target && typeof target === 'object' && !Array.isArray(target)) {
    const matched = Object.keys(target).find(
      (condition) => condition === 'default' || conditions.includes(condition)
    )
    target = target[matched]
  }
  return target
}

function loadUnavailable(host) {
  try {
    evaluate('addon-unavailable.js', () => {
      const fakeRequire = () => {
        throw new Error('addon-unavailable.js must not require anything')
      }
      fakeRequire.addon = { host }
      return fakeRequire
    })
  } catch (err) {
    return err
  }
  throw new Error('addon-unavailable.js must throw on load')
}

// Evaluates cmake/qvac-fabric-hosts.cmake, the mapping the native build names
// its module with, so it cannot drift from the imports map and the slicer.
function cmakeModuleNames(hosts) {
  const script = [
    `include("${path.join(packageRoot, 'cmake/qvac-fabric-hosts.cmake').replace(/\\/g, '/')}")`,
    ...hosts.flatMap((host) => [
      `qvac_fabric_module_name("${host}" name)`,
      `qvac_fabric_platform_package("${host}" package)`,
      `message(STATUS "${host} \${name} \${package}")`
    ])
  ].join('\n')
  const file = path.join(require('node:os').tmpdir(), `qvac-fabric-hosts-${process.pid}.cmake`)
  fs.writeFileSync(file, script)
  try {
    const result = spawnSync('cmake', ['-P', file], { encoding: 'utf8' })
    if (result.error && result.error.code === 'ENOENT') return null
    assert.equal(result.status, 0, result.stderr)
    const names = {}
    for (const line of result.stdout.split('\n')) {
      const match = /^-- (\S+) (\S+) (\S+)$/.exec(line.trim())
      if (match) names[match[1]] = { module: match[2], package: match[3] }
    }
    return names
  } finally {
    fs.rmSync(file, { force: true })
  }
}

test('binding.js is the one-line literal the module lexer can follow', () => {
  assert.equal(read('binding.js'), "module.exports = require('#host-addon')\n")
})

test('the meta is JavaScript only: no addon flag, no backends helper', () => {
  assert.equal(packageJson.addon, undefined, 'the runtime lives in the platform packages')
  assert.deepEqual(Object.keys(packageJson.exports).sort(), ['.', './package'])
  assert.equal(packageJson.exports['.'], './binding.js')
  for (const file of ['backends.js', 'backends.d.ts']) {
    assert.ok(!fs.existsSync(path.join(packageRoot, file)), file + ' is gone')
    assert.ok(!packageJson.files.includes(file), file)
  }
})

test('the imports map routes every published host straight to its platform package', async () => {
  const { SLICE_DEFINITIONS, hostToSliceSuffix } = await import(slicerUrl)
  for (const host of SLICE_DEFINITIONS.flatMap((definition) => definition.hosts)) {
    // A fallback array would hide a missing platform package from bare-pack,
    // which takes the first target it finds and bundles addon-unavailable.js.
    assert.equal(importsTargetForHost(host), '@qvac/fabric-' + hostToSliceSuffix(host), host)
  }
})

test('the imports map routes unpublished hosts to the actionable error', () => {
  for (const host of [
    'android-x64',
    'android-arm',
    'linux-riscv64',
    'darwin-ppc64',
    'freebsd-x64'
  ]) {
    assert.equal(importsTargetForHost(host), ADDON_UNAVAILABLE, host)
  }
})

test('the native module is named after the platform package that ships it', async (t) => {
  const { SLICE_DEFINITIONS, expectedAddonFile, slicePackageName } = await import(slicerUrl)
  const hosts = SLICE_DEFINITIONS.flatMap((definition) => definition.hosts)
  const names = cmakeModuleNames(hosts)
  if (!names) return t.skip('cmake is not on PATH')
  for (const definition of SLICE_DEFINITIONS) {
    for (const host of definition.hosts) {
      assert.equal(names[host].package, slicePackageName(packageJson.name, definition), host)
      assert.equal(names[host].module + '.bare', expectedAddonFile(packageJson.name, host), host)
    }
  }
  assert.match(
    read('CMakeLists.txt'),
    /add_bare_module\(qvac-fabric NAME \$\{_fabric_module_name\}/
  )
})

test('fabric exports its own C API on every platform', () => {
  const header = read('include/qvac-fabric.h')
  for (const symbol of [
    'qvac_fabric_load_backends',
    'qvac_fabric_backends_dir',
    'qvac_fabric_port_version'
  ]) {
    assert.match(header, new RegExp(`QVAC_FABRIC_API [^;(]+\\b${symbol}\\(void\\);`), symbol)
  }
  assert.match(read('symbols.map'), /^\s*qvac_fabric_\*;/m)
  assert.match(read('exports.txt'), /^_qvac_fabric_\*$/m)
  assert.match(
    read('CMakeLists.txt'),
    /install\(FILES include\/qvac-fabric\.h DESTINATION include\)/
  )
})

// What @qvac/decision-ggml's statically linked server-context leaves undefined
// in libcommon's jinja engine: four functions, and the vtables and typeinfo of
// the value classes it constructs and catches. ELF names; Mach-O adds a '_'.
const SERVER_CONTEXT_JINJA = [
  '_ZN5jinja16global_from_jsonI11common_jsonEEvRNS_7contextERKT_b',
  '_ZN5jinja6string6appendERKS0_',
  '_ZNK5jinja6string3strEv',
  '_ZNK5jinja9statement7executeERNS_7contextE',
  '_ZTIN5jinja11value_int_tE',
  '_ZTIN5jinja12value_bool_tE',
  '_ZTIN5jinja13value_array_tE',
  '_ZTIN5jinja13value_float_tE',
  '_ZTIN5jinja14value_string_tE',
  '_ZTVN5jinja11value_int_tE',
  '_ZTVN5jinja12value_bool_tE',
  '_ZTVN5jinja12value_none_tE',
  '_ZTVN5jinja13value_array_tE',
  '_ZTVN5jinja14value_object_tE',
  '_ZTVN5jinja14value_string_tE'
]

test('the runtime exports exactly the jinja symbols server-context needs', () => {
  // @qvac/decision-ggml links upstream server-context statically and resolves
  // its libcommon references (these jinja symbols, two helpers) from this
  // runtime. Exact names, not the namespace.
  const mapLines = read('symbols.map')
    .split(/\r?\n/)
    .map((line) => line.trim())
  // Every entry that mentions jinja, a pattern included, is one of the names.
  const mapJinja = mapLines.filter((line) => !line.startsWith('#') && /jinja/.test(line))
  assert.deepEqual(mapJinja.sort(), SERVER_CONTEXT_JINJA.map((name) => name + ';').sort())
  assert.ok(mapLines.includes('fs_validate_filename*;'))
  assert.ok(mapLines.includes('glob_match*;'))
  // A demangled-name pattern misses function templates, whose demangled names
  // start with the return type, so common_json::get<T>() is matched mangled.
  assert.ok(mapLines.includes('_ZNK11common_json3getI*;'))
  // common_json_error's typeinfo and vtable, which libcommon throws and
  // server-context catches; on Mach-O *common_* covers them, and MSVC needs
  // no export (it matches a catch by type name).
  for (const name of [
    '_ZTI17common_json_error',
    '_ZTS17common_json_error',
    '_ZTV17common_json_error'
  ]) {
    assert.ok(mapLines.includes(name + ';'), name)
  }
  assert.ok(read('exports.txt').split(/\r?\n/).includes('*common_*'))

  const exportsTxt = read('exports.txt').split(/\r?\n/)
  const exportsJinja = exportsTxt.filter((line) => !line.startsWith('#') && line.includes('jinja'))
  assert.deepEqual(exportsJinja.sort(), SERVER_CONTEXT_JINJA.map((name) => '_' + name).sort())
  assert.ok(exportsTxt.includes('__Z*fs_validate_filename*'))
  assert.ok(exportsTxt.includes('__Z*glob_match*'))

  // MSVC decorates differently: the same functions and the value classes by
  // decorated scope, never the whole "@jinja@@" namespace.
  const def = read('cmake/generate-windows-def.cmake')
  for (const fragment of [
    '"global_from_json@"',
    '"@string@jinja@@"',
    '"@statement@jinja@@"',
    '"@value_[a-z_]*t@jinja@@"',
    '"fs_validate_filename"',
    '"glob_match"'
  ]) {
    assert.ok(def.includes(fragment), fragment)
  }
  assert.ok(!def.includes('"@jinja@@"'))
  // No other allow-list entry names jinja.
  const allow = def
    .slice(def.indexOf('set(_allow'), def.indexOf('string(JOIN'))
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')
  const defJinja = [...allow.matchAll(/"([^"\n]*)"/g)]
    .map((m) => m[1])
    .filter((entry) => entry.includes('jinja'))
  assert.deepEqual(defJinja.sort(), [
    '@statement@jinja@@',
    '@string@jinja@@',
    '@value_[a-z_]*t@jinja@@'
  ])
})

test('the runtime exports the vendored helpers server-context calls', () => {
  // Since qvac-fabric 12429.0.0 server-context also calls vendor-hash's
  // hash_sha256 and cpp-httplib's hosted_at, which the runtime links but does
  // not call itself. hash_sha256 is named exactly: hash_sha256_hex is not one.
  const mapLines = read('symbols.map')
    .split(/\r?\n/)
    .map((line) => line.trim())
  assert.ok(mapLines.includes('_Z11hash_sha256PKvm;'))
  assert.ok(mapLines.includes('httplib::hosted_at*;'))
  assert.ok(!mapLines.some((line) => /^hash_sha256\*/.test(line)))
  const exportsTxt = read('exports.txt').split(/\r?\n/)
  assert.ok(exportsTxt.includes('__Z11hash_sha256PKvm'))
  assert.ok(exportsTxt.includes('__ZN7httplib9hosted_at*'))
  // Windows scans the two archives on their own, for these two only.
  const cmake = read('CMakeLists.txt')
  assert.match(cmake, /foreach\(_fabric_vendor_lib llama::vendor-hash llama::cpp-httplib\)/)
  assert.match(cmake, /"-DVENDOR_INPUTS=\$<JOIN:\$\{_fabric_vendor_export_libs\},\|>"/)
})

test('fabric neither builds nor ships server-context', () => {
  // The decision addon builds it from the qvac-fabric port itself.
  assert.ok(
    !vcpkgJson.dependencies.some(
      (dep) => dep.name === 'qvac-fabric' && (dep.features || []).includes('server-context')
    )
  )
  assert.doesNotMatch(read('CMakeLists.txt'), /server-context/)
})

test('the qvac-fabric port the runtime is built from is recorded', () => {
  // package.json records the pinned port; the build checks the record against
  // the port it installed and writes it into the CMake config, where
  // qvac_addon_link_fabric_server_context() compares an addon's own port build.
  const pinned = vcpkgJson.dependencies.find((dep) => dep.name === 'qvac-fabric')['version>=']
  assert.equal(packageJson.qvac['qvac-fabric'], pinned)
  const cmake = read('CMakeLists.txt')
  assert.match(
    cmake,
    /qvac_fabric_installed_port_version\("\$\{VCPKG_INSTALLED_PATH\}" QVAC_FABRIC_PORT_VERSION\)/
  )
  assert.match(cmake, /cmake\/qvac-fabric-port\.cmake\s[^)]*DESTINATION share\/qvac-fabric\/cmake/)
  // The runtime reports the same port, for the check when an addon loads,
  // from a generated header: CMake drops a compile definition holding '#'.
  assert.match(cmake, /target_sources\(\$\{qvac-fabric\} PRIVATE [^)]*addon\/port\.cpp/)
  // qvac_fabric_write_port_header() is the helper's too, where
  // port-version.test.js checks what it writes.
  assert.match(
    cmake,
    /qvac_fabric_write_port_header\(\s+"\$\{CMAKE_CURRENT_BINARY_DIR\}\/generated\/qvac-fabric-port-version\.h"\s+QVAC_FABRIC_PORT_VERSION "\$\{QVAC_FABRIC_PORT_VERSION\}"\)/
  )
  assert.doesNotMatch(cmake, /QVAC_FABRIC_PORT_VERSION="/)
  const port = read('addon/port.cpp')
  assert.match(port, /#include "qvac-fabric-port-version\.h"/)
  assert.match(port, /qvac_fabric_port_version\(void\) \{\s+return QVAC_FABRIC_PORT_VERSION;/)
  const config = read('cmake/qvac-fabricConfig.cmake.in')
  assert.match(config, /set\(QVAC_FABRIC_PORT_VERSION "@QVAC_FABRIC_PORT_VERSION@"\)/)
  assert.match(config, /include\("\$\{CMAKE_CURRENT_LIST_DIR\}\/qvac-fabric-port\.cmake"\)/)
})

test('the Mach-O export list does not re-export host symbols', () => {
  const imports = new Set()
  for (const file of fs.readdirSync(path.join(packageRoot, 'addon'))) {
    for (const [, name] of read(path.join('addon', file)).matchAll(/\b((?:js|napi)_\w+)\s*\(/g)) {
      imports.add('_' + name)
    }
  }
  assert.ok(imports.size > 0, 'no host imports found in addon/')
  const patterns = read('exports.txt')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map(globToRegExp)
  for (const name of imports) {
    assert.ok(!patterns.some((pattern) => pattern.test(name)), name + ' matches an export pattern')
  }
})

test('optionalDependencies are injected at publish, not declared in the source manifest', () => {
  assert.equal(packageJson.optionalDependencies, undefined)
  assert.equal(packageJson.peerDependencies, undefined)
})

test('Linux prebuilds enable RDMA and install its build dependencies', () => {
  const fabric = vcpkgJson.dependencies.find((dependency) => dependency.name === 'qvac-fabric')
  assert.ok(fabric)
  assert.ok(
    fabric.features.some((feature) => feature.name === 'rpc-rdma' && feature.platform === 'linux')
  )
  // Every Linux build configuration installs them through ci:system.
  const linux = Object.keys(projectJson.targets.build.configurations).filter((c) =>
    c.startsWith('linux-')
  )
  assert.ok(linux.length > 0)
  for (const config of linux) {
    const commands = projectJson.targets['ci:system'].configurations[config]?.commands ?? []
    for (const name of ['libibverbs-dev', 'librdmacm-dev']) {
      assert.ok(
        commands.some((c) => new RegExp(`install -y .*\\b${name}(?:\\s|\\)|$)`).test(c)),
        `${config}: ${name}`
      )
    }
  }
})

test('the meta package publishes the loader and the C++ SDK', () => {
  for (const file of ['binding.js', 'addon-unavailable.js']) {
    assert.ok(packageJson.files.includes(file), file)
  }
  for (const dir of ['prebuilds/include', 'prebuilds/share/qvac-fabric']) {
    assert.ok(packageJson.files.includes(dir), dir)
  }
})

test('an unpublished host is told which hosts have a runtime and to build from source', () => {
  const err = loadUnavailable('linux-riscv64')
  assert.match(err.message, /no prebuilt runtime for host linux-riscv64/)
  assert.match(
    err.message,
    /linux-x64, linux-arm64, darwin-arm64, darwin-x64, win32-x64, android-arm64 and ios/
  )
  assert.match(err.message, /bare-make/)
})
