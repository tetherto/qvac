import { mkdir, readFile, writeFile, symlink, lstat, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The production slicer correctly requires CUDA. This private CPU fixture does
// not change that contract and must never be published as a platform package.
if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('The CPU PoC fixture currently validates linux-x64 only')
}
const fabric = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const addon = resolve(fabric, '../llm-llamacpp')
const runtime = resolve(fabric, 'poc/.runtime')
const manifest = JSON.parse(await readFile(resolve(fabric, 'package.json'), 'utf8'))

async function link(target, path) {
  await mkdir(dirname(path), { recursive: true })
  const old = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (old && !old.isSymbolicLink())
    throw new Error(`Refusing to replace an existing directory: ${path}`)
  if (old) await unlink(path)
  await symlink(target, path, 'dir')
}

await mkdir(runtime, { recursive: true })
await writeFile(
  resolve(runtime, 'package.json'),
  JSON.stringify(
    {
      name: '@qvac/fabric-linux-x64',
      version: manifest.version,
      private: true,
      main: 'index.js'
    },
    null,
    2
  ) + '\n'
)
await writeFile(resolve(runtime, 'index.js'), 'module.exports = require.addon()\n')
await link(resolve(fabric, 'prebuilds'), resolve(runtime, 'prebuilds'))
for (const root of [fabric, addon]) {
  await link(runtime, resolve(root, 'node_modules/@qvac/fabric-linux-x64'))
}
await link(fabric, resolve(addon, 'node_modules/@qvac/fabric'))
console.log(`Staged private CPU PoC runtime: ${runtime}`)
