import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { expect, it } from 'vitest'
import { readPackages } from '../scripts/surface/build'

const WEBSITE = path.resolve(import.meta.dirname, '..')

it.each(['surface', 'reference'])('no script of the %s names a package: to add one needs only data', (folder) => {
  const packages = readPackages(path.join(WEBSITE, 'versions'))
  expect(packages.length).toBeGreaterThan(0)
  const names = new Set(packages.flatMap((item) => [item.name, item.package, ...item.entries.flatMap(({ entry, sources }) => [entry, ...(sources ?? [])].flatMap((file) => [file, file.split('/')[1]]))]))
  const scopes = [...new Set(packages.map((item) => item.package.split('/')[0]))]
  const dir = path.join(WEBSITE, 'scripts', folder)
  const files = readdirSync(dir, { recursive: true, encoding: 'utf-8' }).filter((file) => /\.(ts|mjs|py)$/.test(file)).map((file) => path.join(dir, file))
  expect(files.length).toBeGreaterThan(10)
  for (const file of [...files, path.join(WEBSITE, `scripts/build-${folder}.ts`)]) {
    // A comment can use a real name as its example.
    const text = readFileSync(file, 'utf-8').replace(/\/\*[\s\S]*?\*\/|^\s*(\/\/|#).*$|\s\/\/ .*$/gm, '')
    const strings = [...text.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g)].map((match) => match[1] ?? match[2] ?? match[3])
    expect(strings.filter((value) => names.has(value)), file).toEqual([])
    expect(scopes.filter((scope) => text.includes(`${scope}/`)), file).toEqual([])
    // Nor what one of them has: the choices are found, and not written here.
    expect(['loadModel', 'modelType', 'modelConfig'].filter((name) => text.includes(name)), file).toEqual([])
  }
})
