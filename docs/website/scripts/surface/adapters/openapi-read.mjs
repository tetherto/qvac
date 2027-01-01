/** Writes the OpenAPI document that a function of a package returns, as text or as an object. */
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const [input, output] = process.argv.slice(2)
const { file, name } = JSON.parse(readFileSync(input, 'utf-8'))

const render = (await import(pathToFileURL(file).href))[name]
if (typeof render !== 'function') throw new Error(`${file} exports no function ${name}`)
const document = await render()
writeFileSync(output, typeof document === 'string' ? document : JSON.stringify(document))
process.exit(0)
