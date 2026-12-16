'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

test(
  'Windows CRT versions satisfy the consumer toolset and servicing floor',
  {
    skip: process.platform !== 'win32'
  },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-crt-version-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const script = path.resolve(__dirname, '../../../../cmake/qvac-addon/check-windows-runtime.ps1')
    const powershell = (args) =>
      spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', ...args], {
        encoding: 'utf8'
      })

    // Compile PE assemblies with real file-version resources. The production
    // checker reads these through Windows, just as it reads native CRT DLLs.
    for (const version of ['14.40.33810.0', '14.44.35210.0', '14.44.35211.0', '14.51.36231.0']) {
      const source = path.join(root, version + '.cs')
      const dll = path.join(root, version + '.dll')
      fs.writeFileSync(
        source,
        `[assembly: System.Reflection.AssemblyFileVersion("${version}")] public class Marker {}`
      )
      const command = `Add-Type -TypeDefinition (Get-Content -Raw -LiteralPath '${source.replaceAll("'", "''")}') -OutputAssembly '${dll.replaceAll("'", "''")}'`
      const result = powershell([
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64')
      ])
      assert.ifError(result.error)
      assert.equal(result.status, 0, result.stdout + result.stderr)
    }

    const reference = path.join(root, 'reference')
    const packaged = path.join(root, 'packaged')
    fs.mkdirSync(reference)
    fs.mkdirSync(packaged)
    const names = ['msvcp140.dll', 'vcruntime140.dll']
    const references = path.join(root, 'references.txt')
    fs.writeFileSync(references, names.map((name) => path.join(reference, name)).join('\n'))
    for (const name of names)
      fs.copyFileSync(path.join(root, '14.44.35211.0.dll'), path.join(reference, name))
    function check(version, compiler = '1944') {
      for (const name of names)
        fs.copyFileSync(path.join(root, version + '.dll'), path.join(packaged, name))
      return powershell([
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '-Directory',
        packaged,
        '-References',
        references,
        '-MsvcVersion',
        compiler
      ])
    }

    await t.test('matching and newer packaged runtimes pass', () => {
      for (const version of ['14.44.35211.0', '14.51.36231.0']) {
        const result = check(version)
        assert.equal(result.status, 0, result.stdout + result.stderr)
      }
    })
    await t.test('older runtimes fail, including servicing updates within a toolset', () => {
      for (const version of ['14.40.33810.0', '14.44.35210.0']) {
        const result = check(version)
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /older than the build toolset's redistributable/)
      }
    })
    await t.test('an old selected redist cannot mask a newer compiler', () => {
      const result = check('14.51.36231.0', '1951')
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /Selected MSVC redistributable.*older than compiler toolset/)
    })
    await t.test('missing and unversioned packaged DLLs fail closed', () => {
      check('14.44.35211.0')
      for (const contents of [null, 'not a versioned DLL']) {
        const file = path.join(packaged, 'vcruntime140.dll')
        if (contents === null) fs.unlinkSync(file)
        else fs.writeFileSync(file, contents)
        const result = powershell([
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          '-Directory',
          packaged,
          '-References',
          references,
          '-MsvcVersion',
          '1944'
        ])
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /Missing MSVC runtime (DLL|file version)/)
      }
    })
  }
)
