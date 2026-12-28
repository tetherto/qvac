'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { packageRoot } = require('./helpers')

const version = '0.40.0'
const engines = ['bergamot', 'indictrans']
const dependencies = { sentencepiece: '0.2.0#2', protobuf: 'onnxruntime', abseil: 'onnxruntime#1' }
const cmakePath = (file) => file.replace(/\\/g, '/')

function configure(
  t,
  host,
  {
    packageVersion = version,
    missing,
    mixed = false,
    consumerDependencies,
    explicitPrefix = false
  } = {}
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-translation-imports-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  function stage(packageDir) {
    const prebuilds = path.join(packageDir, 'prebuilds')
    const directory = path.join(prebuilds, host, 'qvac__fabric-' + host, 'translation')
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(
      path.join(packageDir, 'package.json'),
      JSON.stringify({ version: packageVersion })
    )
    fs.writeFileSync(
      path.join(directory, 'translation-dependencies.json'),
      JSON.stringify(dependencies)
    )
    const files = engines.map((engine) =>
      path.join(
        directory,
        host === 'win32-x64' ? `qvac-fabric-${engine}.lib` : `libqvac-fabric-${engine}.archive`
      )
    )
    for (const [index, file] of files.entries()) {
      if (engines[index] !== missing) fs.writeFileSync(file, '')
    }
    return { prebuilds, files }
  }

  const { prebuilds, files } = stage(path.join(root, 'platform'))
  const second = mixed ? stage(path.join(root, 'other')).prebuilds : prebuilds
  const installed = path.join(root, 'vcpkg-installed')
  for (const [name, versionInfo] of Object.entries(consumerDependencies ?? {})) {
    const share = path.join(installed, 'share', name)
    fs.mkdirSync(share, { recursive: true })
    fs.writeFileSync(
      path.join(share, 'vcpkg.spdx.json'),
      JSON.stringify({ packages: [{ name, versionInfo }] })
    )
  }
  const fallback = explicitPrefix ? path.join(root, 'unused') : installed
  const prefix = explicitPrefix ? ` "${cmakePath(installed)}"` : ''
  const cmakeDir = cmakePath(path.join(packageRoot, 'cmake'))
  const statements = [
    'cmake_minimum_required(VERSION 3.25)',
    'project(packaged_translation LANGUAGES NONE)',
    'add_library(qvac-fabric::headers INTERFACE IMPORTED)',
    `set(qvac-fabric_VERSION "${version}")`,
    ...(consumerDependencies ? [`set(VCPKG_INSTALLED_PATH "${cmakePath(fallback)}")`] : []),
    `include("${cmakeDir}/qvac-fabric-hosts.cmake")`,
    `include("${cmakeDir}/qvac-fabric-translation.cmake")`,
    `qvac_fabric_import_translation_engines("${cmakePath(prebuilds)}" "${host}"${prefix})`,
    `qvac_fabric_import_translation_engines("${cmakePath(second)}" "${host}"${prefix})`,
    'foreach(engine bergamot indictrans)',
    '  get_target_property(location qvac-fabric::${engine} IMPORTED_LOCATION)',
    '  get_target_property(type qvac-fabric::${engine} TYPE)',
    '  get_target_property(deps qvac-fabric::${engine} INTERFACE_LINK_LIBRARIES)',
    '  file(APPEND "${CMAKE_BINARY_DIR}/imports.txt" "${location}\\n${type}\\n${deps}\\n")',
    'endforeach()'
  ]
  fs.writeFileSync(path.join(root, 'CMakeLists.txt'), statements.join('\n'))
  const build = path.join(root, 'build')
  const result = spawnSync('cmake', ['-S', root, '-B', build], { encoding: 'utf8' })
  assert.ifError(result.error)
  return {
    ...result,
    files,
    imports: result.status === 0 ? fs.readFileSync(path.join(build, 'imports.txt'), 'utf8') : ''
  }
}

test('repeated translation imports reuse the Linux and Windows targets', (t) => {
  for (const host of ['linux-x64', 'win32-x64']) {
    const result = configure(t, host)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(
      result.imports.trimEnd().split('\n'),
      result.files.flatMap((file) => [cmakePath(file), 'STATIC_LIBRARY', 'qvac-fabric::headers'])
    )
  }
})

test('translation imports reject a missing engine archive', (t) => {
  for (const missing of engines) {
    const result = configure(t, 'linux-x64', { missing })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Missing Fabric translation engine/)
    assert.ok(result.stderr.includes(`libqvac-fabric-${missing}.archive`))
  }
})

test('translation imports reject different SDK and platform package versions', (t) => {
  const result = configure(t, 'win32-x64', { packageVersion: '0.39.0' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Install matching Fabric versions/)
})

test('translation imports reject a second platform package', (t) => {
  const result = configure(t, 'linux-x64', { mixed: true })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Cannot mix Fabric translation packages/)
})

test('translation imports validate the consumer dependency versions', (t) => {
  const match = configure(t, 'linux-x64', { consumerDependencies: dependencies })
  assert.equal(match.status, 0, match.stderr)
  const explicit = configure(t, 'win32-x64', {
    consumerDependencies: dependencies,
    explicitPrefix: true
  })
  assert.equal(explicit.status, 0, explicit.stderr)
  for (const port of Object.keys(dependencies)) {
    const mismatch = configure(t, 'linux-x64', {
      consumerDependencies: { ...dependencies, [port]: '999' }
    })
    assert.notEqual(mismatch.status, 0)
    assert.match(
      mismatch.stderr.replace(/\s+/g, ' '),
      new RegExp(`IndicTrans was built with ${port} .*consumer has 999`)
    )
  }
})

test('translation source keeps the released tag with a newer overlay port', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-translation-source-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const stage = cmakePath(path.join(packageRoot, 'cmake/stage-translation.cmake'))
  const source = path.join(root, 'staged')
  fs.mkdirSync(source)
  fs.writeFileSync(
    path.join(root, 'CMakeLists.txt'),
    [
      'cmake_minimum_required(VERSION 3.25)',
      'project(translation_source LANGUAGES NONE)',
      'set(QVAC_FABRIC_PORT_VERSION "999.0.0")',
      `include("${stage}")`,
      'qvac_fabric_fetch_translation_source(source)',
      `file(WRITE "\${CMAKE_BINARY_DIR}/source.txt" "\${source}")`
    ].join('\n')
  )
  const build = path.join(root, 'build')
  const result = spawnSync(
    'cmake',
    ['-S', root, '-B', build, `-DFETCHCONTENT_SOURCE_DIR_QVAC_TRANSLATION=${cmakePath(source)}`],
    { encoding: 'utf8' }
  )
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  const diagnostics = result.stderr.replace(/\s+/g, ' ')
  assert.match(diagnostics, /CMake Warning .*installed port is 999\.0\.0/)
  assert.match(diagnostics, /Using the pinned engine source for overlay validation/)
  assert.equal(
    fs.readFileSync(path.join(build, 'source.txt'), 'utf8'),
    cmakePath(path.join(source, 'engines', 'translation'))
  )
})
