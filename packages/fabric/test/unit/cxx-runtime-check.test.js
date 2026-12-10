'use strict'

// cmake/qvac-addon/assert-fabric-cxx-runtime.cmake, the post-build check that a
// Linux addon module imports its C++ runtime from ggml-base, run against a fake
// readelf instead of a native build: which imports count as the runtime, and so
// must carry ggml-base's version node.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { packageRoot } = require('./helpers')

const checkCmake = path.resolve(
  packageRoot,
  '../../cmake/qvac-addon/assert-fabric-cxx-runtime.cmake'
)
const VERSION = 'QVAC_GGML_BASE_ABI_1'

function executable(binary) {
  try {
    fs.accessSync(binary, fs.constants.X_OK)
  } catch {
    fs.chmodSync(binary, 0o755)
  }
  return binary
}

const cmake = executable(require('cmake-runtime')())

// `readelf --dyn-syms -W <file>` lines: a defined export, or an import.
function exported(symbol, i) {
  return `    ${i}: 0000000000001000    16 FUNC    GLOBAL DEFAULT   12 ${symbol}`
}
function imported(symbol, i) {
  return `    ${i}: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND ${symbol}`
}

// Runs the check on a module importing `imports`, with a ggml-base that exports
// its runtime under VERSION. The fake readelf prints <file>.dynsyms.
function check(t, imports) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-cxx-runtime-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const readelf = path.join(dir, 'readelf')
  fs.writeFileSync(readelf, '#!/bin/sh\nexec cat "$3.dynsyms"\n', { mode: 0o755 })
  const provider = path.join(dir, 'libqvac-ggml-base-1.so')
  const module = path.join(dir, 'addon.bare')
  const header =
    "Symbol table '.dynsym' contains entries:\n   Num:    Value          Size Type    Bind   Vis      Ndx Name\n"
  fs.writeFileSync(
    `${provider}.dynsyms`,
    header +
      [`__cxa_throw@@${VERSION}`, `_ZTISt9exception@@${VERSION}`].map(exported).join('\n') +
      '\n'
  )
  fs.writeFileSync(`${module}.dynsyms`, header + imports.map(imported).join('\n') + '\n')
  return spawnSync(
    cmake,
    [
      '-D',
      `READELF=${readelf}`,
      '-D',
      `MODULE=${module}`,
      '-D',
      `PROVIDER=${provider}`,
      '-P',
      checkCmake
    ],
    { encoding: 'utf8' }
  )
}

const pinnedRuntime = [`__cxa_throw@${VERSION}`, `_ZTISt9exception@${VERSION}`]

test(
  'typeinfo and vtables of classes outside the runtime are not runtime imports',
  { skip: process.platform === 'win32' },
  (t) => {
    // What @qvac/decision-ggml imports from the fabric module, unversioned.
    const result = check(t, [
      ...pinnedRuntime,
      '_ZTI17common_json_error',
      '_ZTV17common_json_error',
      '_ZTIN5jinja11value_int_tE',
      '_ZTVN5jinja14value_object_tE'
    ])
    assert.equal(result.status, 0, result.stderr)
  }
)

test(
  'unversioned runtime typeinfo and vtables still fail the check',
  { skip: process.platform === 'win32' },
  async (t) => {
    for (const symbol of [
      '_ZTISt9exception',
      '_ZTSSt9exception',
      '_ZTVSt9bad_alloc',
      '_ZTINSt3__112bad_weak_ptrE',
      '_ZTTNSt3__113basic_ostreamIcNS_11char_traitsIcEEEE',
      '_ZTVN10__cxxabiv117__class_type_infoE',
      '_ZTIi',
      '_ZTIPKc',
      '_ZTIDn'
    ]) {
      await t.test(symbol, (t) => {
        const result = check(t, [...pinnedRuntime, symbol])
        assert.notEqual(result.status, 0, `${symbol} passed unversioned`)
        assert.match(result.stderr, new RegExp(`imports 1 C\\+\\+ runtime symbol`))
        assert.ok(result.stderr.includes(symbol), result.stderr)
      })
    }
  }
)
