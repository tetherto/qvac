import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import {
  windowsProbe,
  fingerprint
} from '../../actions/vcpkg-toolchain-hash/vcpkg-toolchain-hash.mjs'

test('Windows cache fingerprint distinguishes CRT servicing versions', () => {
  const tools = {
    toolsVersion: '14.44.35207',
    sdkVersion: '10.0.26100.0',
    vcpkgVersion: 'vcpkg version'
  }
  assert.notEqual(
    fingerprint(windowsProbe({ ...tools, crtVersion: '14.44.35211.0' })),
    fingerprint(windowsProbe({ ...tools, crtVersion: '14.44.35212.0' }))
  )
})

test(
  'Windows selection activates the exact installed pins and rejects missing versions',
  {
    skip: process.platform !== 'win32'
  },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'qvac-windows-toolchain-'))
    const script = fileURLToPath(new URL('../../bare-toolchain/windows.ps1', import.meta.url))
    const policy = JSON.parse(
      readFileSync(new URL('../../bare-toolchain/windows.json', import.meta.url))
    )
    const output = join(dir, 'environment')
    const invoke = (...args) =>
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          '-EnvironmentFile',
          output,
          ...args
        ],
        { encoding: 'utf8' }
      )
    try {
      const result = invoke()
      assert.equal(result.status, 0, result.stdout + result.stderr)
      const env = Object.fromEntries(
        readFileSync(output, 'utf8')
          .trim()
          .split(/\r?\n/)
          .map((line) => {
            const at = line.indexOf('=')
            return [line.slice(0, at), line.slice(at + 1)]
          })
      )
      assert.equal(env.QVAC_MSVC_VERSION, policy.toolset)
      assert.equal(env.QVAC_MSVC_CRT_VERSION, policy.crt)
      assert.equal(env.VCToolsVersion.replace(/\\$/, ''), policy.toolset)
      assert.ok(env.INCLUDE.includes(policy.toolset))
      assert.ok(env.LIB.includes(policy.toolset))
      const before = readFileSync(output, 'utf8')
      for (const missing of [{ toolset: '14.44.99999' }, { crt: '14.44.99999.0' }]) {
        const file = join(dir, 'missing.json')
        writeFileSync(file, JSON.stringify({ ...policy, ...missing }))
        const rejected = invoke('-PolicyFile', file)
        assert.notEqual(rejected.status, 0)
        assert.match(rejected.stderr, /No fallback/)
        assert.equal(readFileSync(output, 'utf8'), before)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
