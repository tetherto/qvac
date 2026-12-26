import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const checker = fileURLToPath(new URL('./verify-prebuild-linking.mjs', import.meta.url))

function elf(dependencies, symbols = []) {
  const names = Buffer.from(
    '\0' + [...dependencies, ...symbols.map((s) => s.name)].join('\0') + '\0'
  )
  const dynamicOffset = 0x180
  const dynamicSize = (dependencies.length + 1) * 16
  const symbolsOffset = dynamicOffset + dynamicSize
  const symbolsSize = (symbols.length + 1) * 24
  const stringsOffset = symbolsOffset + symbolsSize
  const buffer = Buffer.alloc(stringsOffset + names.length)
  buffer.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])
  buffer.writeBigUInt64LE(0x80n, 0x28)
  buffer.writeUInt16LE(64, 0x3a)
  buffer.writeUInt16LE(4, 0x3c)
  function section(index, type, offset, size, link = 0, entrySize = 0) {
    const start = 0x80 + index * 64
    buffer.writeUInt32LE(type, start + 4)
    buffer.writeBigUInt64LE(BigInt(offset), start + 0x18)
    buffer.writeBigUInt64LE(BigInt(size), start + 0x20)
    buffer.writeUInt32LE(link, start + 0x28)
    buffer.writeBigUInt64LE(BigInt(entrySize), start + 0x38)
  }
  section(1, 6, dynamicOffset, dynamicSize, 2, 16)
  section(2, 3, stringsOffset, names.length)
  section(3, 11, symbolsOffset, symbolsSize, 2, 24)
  let offset = 1
  dependencies.forEach((name, index) => {
    buffer.writeBigUInt64LE(1n, dynamicOffset + index * 16)
    buffer.writeBigUInt64LE(BigInt(offset), dynamicOffset + index * 16 + 8)
    offset += Buffer.byteLength(name) + 1
  })
  symbols.forEach((symbol, index) => {
    const start = symbolsOffset + (index + 1) * 24
    buffer.writeUInt32LE(offset, start)
    buffer[start + 4] = (symbol.weak ? 2 : 1) << 4
    buffer.writeUInt16LE(symbol.defined ? 1 : 0, start + 6)
    offset += Buffer.byteLength(symbol.name) + 1
  })
  names.copy(buffer, stringsOffset)
  return buffer
}

function pe(imports) {
  const header = 0x80
  const optional = header + 24
  const sizeOfOptionalHeader = 112 + 16 * 8
  const sectionTable = optional + sizeOfOptionalHeader
  const rawOffset = 0x400
  const rva = 0x1000
  const buffer = Buffer.alloc(rawOffset + 0x200)
  buffer.write('MZ', 0, 'latin1')
  buffer.writeUInt32LE(header, 0x3c)
  buffer.writeUInt32LE(0x00004550, header)
  buffer.writeUInt16LE(1, header + 6)
  buffer.writeUInt16LE(sizeOfOptionalHeader, header + 20)
  buffer.writeUInt16LE(0x20b, optional)
  buffer.writeUInt32LE(16, optional + 108)
  buffer.writeUInt32LE(rva, optional + 112 + 8) // data directory 1: imports
  buffer.writeUInt32LE(rva, sectionTable + 12)
  buffer.writeUInt32LE(0x200, sectionTable + 16)
  buffer.writeUInt32LE(rawOffset, sectionTable + 20)
  let nameRva = rva + (imports.length + 1) * 20
  imports.forEach((name, index) => {
    buffer.writeUInt32LE(nameRva, rawOffset + index * 20 + 12)
    buffer.write(name + '\0', rawOffset + (nameRva - rva), 'latin1')
    nameRva += name.length + 1
  })
  return buffer
}

function fixture(t, { platform = 'linux', dependencies, privateBackend = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'diffusion-shared-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const host = `${platform}-x64`
  const moduleName = `qvac__diffusion-cpp-${host}`
  const target = path.join(directory, host)
  fs.mkdirSync(target)
  const names =
    dependencies ??
    (platform === 'linux'
      ? ['libc.so.6', 'libqvac-ggml-base-1.so']
      : ['kernel32.dll', 'qvac-ggml-base-1.dll'])
  fs.writeFileSync(
    path.join(target, `${moduleName}.bare`),
    platform === 'linux' ? elf(names) : pe(names)
  )
  if (privateBackend) {
    fs.mkdirSync(path.join(target, moduleName))
    fs.writeFileSync(path.join(target, moduleName, 'libqvac-diffusion-ggml-vulkan.so'), '')
  }
  const result = spawnSync(process.execPath, [checker, directory], {
    encoding: 'utf8',
    env: { ...process.env, BUILD_PLATFORM: platform }
  })
  return { status: result.status, output: result.stdout + result.stderr }
}

for (const platform of ['linux', 'win32']) {
  test(`${platform} addon links Fabric without private GPU modules`, (t) => {
    const result = fixture(t, { platform })
    assert.equal(result.status, 0, result.output)
  })
  test(`${platform} addon rejects a missing Fabric core`, (t) => {
    const result = fixture(t, { platform, dependencies: [] })
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /shared Fabric core/)
  })
  test(`${platform} addon rejects stale private backends`, (t) => {
    const result = fixture(t, { platform, privateBackend: true })
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /private backend remains/)
  })
}

for (const library of ['libvulkan.so.1', 'libcudart.so.13', 'libstdc++.so.6']) {
  test(`Linux addon rejects ${library}`, (t) => {
    const result = fixture(t, { dependencies: ['libqvac-ggml-base-1.so', library] })
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /addon hard-links/)
  })
}

for (const library of ['vulkan-1.dll', 'cudart64_13.dll', 'vcruntime140d.dll', 'msvcp140.dll']) {
  test(`Windows addon rejects unprovided runtime ${library}`, (t) => {
    const result = fixture(t, {
      platform: 'win32',
      dependencies: ['qvac-ggml-base-1.dll', library]
    })
    assert.equal(result.status, 1, result.output)
  })
}
