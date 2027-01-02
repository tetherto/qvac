/** Writes what a function of a package returns, called with no argument: a text as it is, and any other value as JSON. */
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const [input, output] = process.argv.slice(2)
const { file, name } = JSON.parse(readFileSync(input, 'utf-8'))

const render = (await import(pathToFileURL(file).href))[name]
if (typeof render !== 'function') throw new Error(`${file} exports no function ${name}`)
const value = await render()
writeFileSync(output, typeof value === 'string' ? value : JSON.stringify(value ?? null))
process.exit(0)
