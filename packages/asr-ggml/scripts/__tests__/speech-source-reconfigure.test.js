'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const addonCmake = path.resolve(__dirname, '../../../../cmake/qvac-addon')
const ARCHIVE_MTIME = '2000-01-01 00:00:00'
const SOURCE_ARCHIVE_URL = 'https://github.com/${repository}/archive/${revision}.tar.gz'
const FIXTURE_ARCHIVE_PATH = '${CMAKE_CURRENT_FUNCTION_LIST_DIR}/${revision}.tar.gz'
const SPEECH_PATH = 'nested/speech'
const FORWARDING_OFF = '0'
const ENGINE_CMAKE = `
add_library(fixture_speech STATIC revision.c)
target_compile_definitions(fixture_speech PUBLIC
  FORWARD_GGML_LOG="$<BOOL:\${PARAKEET_FORWARD_GGML_LOG}>")
`

const project = `
cmake_minimum_required(VERSION 3.25)
project(SpeechPinTest LANGUAGES C)
set(APPLE OFF)
add_library(qvac-fabric::headers INTERFACE IMPORTED)
include(speech-engines.cmake)
qvac_addon_speech_engines(parakeet)
add_executable(speech-fixture main.c)
target_link_libraries(speech-fixture PRIVATE fixture_speech)
`

const main = `
#include <stdio.h>

const char *revision(void);

int main(void) {
    printf("%s %s\\n", revision(), FORWARD_GGML_LOG);
    return 0;
}
`

function prepareRuntime(binary) {
  if (process.platform !== 'win32') {
    try {
      fs.accessSync(binary, fs.constants.X_OK)
    } catch {
      fs.chmodSync(binary, 0o755)
    }
  }
  return binary
}

function run(binary, args, cwd) {
  const result = spawnSync(binary, args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr)
  return result.stdout.trim()
}

function functionSource(name, value) {
  return `const char *${name}(void) { return "${value}"; }\n`
}

function createArchive(cmake, root, revision) {
  const source = path.join(root, 'sources', revision)
  const engine = path.join(source, SPEECH_PATH, 'parakeet')
  fs.mkdirSync(engine, { recursive: true })
  fs.writeFileSync(path.join(engine, 'CMakeLists.txt'), ENGINE_CMAKE)
  fs.writeFileSync(path.join(engine, 'revision.c'), functionSource('revision', revision))

  const archive = path.join(root, `${revision}.tar.gz`)
  run(
    cmake,
    ['-E', 'tar', 'czf', archive, `--mtime=${ARCHIVE_MTIME}`, revision],
    path.dirname(source)
  )
  return {
    repository: 'fixture/speech',
    revision,
    sha512: createHash('sha512').update(fs.readFileSync(archive)).digest('hex'),
    path: SPEECH_PATH
  }
}

test('the same Ninja build recompiles after a speech pin change, without ggml log forwarding', (t) => {
  const cmake = prepareRuntime(require('cmake-runtime')())
  const ninja = prepareRuntime(require('ninja-runtime')())
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-speech-pin-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const helper = fs.readFileSync(path.join(addonCmake, 'speech-engines.cmake'), 'utf8')
  assert.ok(helper.includes(SOURCE_ARCHIVE_URL))
  fs.writeFileSync(
    path.join(root, 'speech-engines.cmake'),
    helper.replace(SOURCE_ARCHIVE_URL, FIXTURE_ARCHIVE_PATH)
  )
  fs.writeFileSync(path.join(root, 'CMakeLists.txt'), project)
  fs.writeFileSync(path.join(root, 'main.c'), main)

  const first = createArchive(cmake, root, 'first')
  const second = createArchive(cmake, root, 'second')
  const manifest = path.join(root, 'speech-source.json')
  fs.writeFileSync(manifest, JSON.stringify(first))

  const build = path.join(root, 'build')
  run(cmake, ['-S', root, '-B', build, '-G', 'Ninja', `-DCMAKE_MAKE_PROGRAM=${ninja}`])
  const executable = path.join(
    build,
    process.platform === 'win32' ? 'speech-fixture.exe' : 'speech-fixture'
  )
  run(cmake, ['--build', build])
  assert.equal(run(executable, []), `first ${FORWARDING_OFF}`)

  fs.writeFileSync(manifest, JSON.stringify(second))
  run(cmake, ['--build', build])
  assert.equal(run(executable, []), `second ${FORWARDING_OFF}`)
})

test('the conversation build requires matching Fabric chat headers', (t) => {
  const cmake = prepareRuntime(require('cmake-runtime')())
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-conversation-abi-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const source = path.join(root, 'engines', 'speech', 'conversation')
  const sourceCommon = path.join(root, 'common')
  const packagedCommon = path.join(root, 'include', 'llama', 'common')
  const chatHeader = 'struct common_chat_params {};\n'
  for (const dir of [source, sourceCommon, packagedCommon]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.copyFileSync(
    path.join(addonCmake, 'speech-engines.cmake'),
    path.join(root, 'speech-engines.cmake')
  )
  fs.writeFileSync(path.join(sourceCommon, 'chat.h'), chatHeader)
  fs.writeFileSync(
    path.join(source, 'CMakeLists.txt'),
    'add_library(conversation INTERFACE)\ntarget_link_libraries(conversation INTERFACE llama-common)\n'
  )
  fs.writeFileSync(
    path.join(root, 'CMakeLists.txt'),
    `cmake_minimum_required(VERSION 3.25)
project(ConversationAbiTest LANGUAGES NONE)
add_library(qvac-fabric::headers INTERFACE IMPORTED)
target_include_directories(qvac-fabric::headers INTERFACE "\${CMAKE_CURRENT_SOURCE_DIR}/include/llama")
include(speech-engines.cmake)
qvac_addon_speech_engine(conversation "\${CMAKE_CURRENT_SOURCE_DIR}/engines/speech" "\${CMAKE_CURRENT_BINARY_DIR}")
`
  )

  const installedHeader = path.join(packagedCommon, 'chat.h')
  const configure = ['-S', root, '-B', path.join(root, 'build')]
  fs.writeFileSync(installedHeader, chatHeader)
  run(cmake, configure)

  fs.writeFileSync(installedHeader, 'struct common_chat_params { int old_field; };\n')
  const result = spawnSync(cmake, configure, { encoding: 'utf8' })
  assert.equal(result.status, 1, result.error?.message ?? result.stdout + result.stderr)
  assert.match(result.stderr, /Build @qvac\/fabric from the revision in conversation-source\.json/)
})
