'use strict'

// cmake/generate-windows-def.cmake, which writes the Windows runtime's EXPORTS
// from the archives it links, run against a fake nm instead of a Windows build:
// the port's vendored helper archives export only what server-context calls.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { packageRoot } = require('./helpers')

const generator = path.join(packageRoot, 'cmake/generate-windows-def.cmake')

function executable(binary) {
  try {
    fs.accessSync(binary, fs.constants.X_OK)
  } catch {
    fs.chmodSync(binary, 0o755)
  }
  return binary
}

const cmake = executable(require('cmake-runtime')())

// `nm --defined-only --extern-only --no-sort <lib>` lines for code symbols.
function nmLines(symbols) {
  return symbols.map((symbol, i) => `${(i * 16).toString(16).padStart(8, '0')} T ${symbol}`)
}

// Runs the generator with `inputs` and `vendorInputs` ({ name: [symbols] }),
// and returns the exported names. The fake nm prints <lib>.syms.
function generate(t, inputs, vendorInputs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-fabric-def-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const nm = path.join(dir, 'nm')
  fs.writeFileSync(nm, '#!/bin/sh\nexec cat "$4.syms"\n', { mode: 0o755 })
  const write = (libs) =>
    Object.entries(libs).map(([name, symbols]) => {
      const lib = path.join(dir, name)
      fs.writeFileSync(lib, '')
      fs.writeFileSync(`${lib}.syms`, nmLines(symbols).join('\n') + '\n')
      return lib
    })
  const output = path.join(dir, 'exports.def')
  const result = spawnSync(
    cmake,
    [
      '-D',
      `NM=${nm}`,
      '-D',
      `OUTPUT=${output}`,
      '-D',
      `INPUTS=${write(inputs).join('|')}`,
      '-D',
      `VENDOR_INPUTS=${write(vendorInputs).join('|')}`,
      '-P',
      generator
    ],
    { encoding: 'utf8' }
  )
  assert.equal(result.status, 0, result.stderr)
  const lines = fs.readFileSync(output, 'utf8').split(/\r?\n/)
  assert.equal(lines[0], 'EXPORTS')
  return lines
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
}

const hashSha256 = '?hash_sha256@@YA_KPEBX_K@Z'
const hashSha256Hex =
  '?hash_sha256_hex@@YA?AV?$basic_string@DU?$char_traits@D@std@@V?$allocator@D@2@@std@@PEBX_K@Z'
const hostedAt =
  '?hosted_at@httplib@@YAXAEBV?$basic_string@DU?$char_traits@D@std@@V?$allocator@D@2@@std@@AEAV?$vector@V?$basic_string@DU?$char_traits@D@std@@V?$allocator@D@2@@std@@V?$allocator@V?$basic_string@DU?$char_traits@D@std@@V?$allocator@D@2@@std@@@2@@3@@Z'
const httplibString =
  '?make_host_and_port_string_always_port@detail@httplib@@YA?AV?$basic_string@DU?$char_traits@D@std@@V?$allocator@D@2@@std@@AEBV34@H@Z'

test(
  'vendored helper archives export only what server-context calls',
  { skip: process.platform === 'win32' },
  (t) => {
    const names = generate(
      t,
      { 'llama-common.lib': ['?common_tokenize@@YAXXZ', '?unrelated@@YAXXZ'] },
      {
        'vendor-hash.lib': [hashSha256, hashSha256Hex, 'sha256_init'],
        'cpp-httplib.lib': [hostedAt, httplibString, '?llama_like@httplib@@YAXXZ']
      }
    )
    assert.deepEqual(names.sort(), ['?common_tokenize@@YAXXZ', hashSha256, hostedAt].sort())
  }
)

test(
  'the general entries still apply to the other archives',
  { skip: process.platform === 'win32' },
  (t) => {
    // The same names in a general input follow the general entries: string_
    // matches there, hash_sha256 does not.
    const names = generate(t, { 'llama-common.lib': [httplibString, hashSha256] }, {})
    assert.deepEqual(names, [httplibString])
  }
)
