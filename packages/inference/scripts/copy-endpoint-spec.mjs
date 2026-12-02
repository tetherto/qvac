// Copies the generated src/endpoint/spec, which tsc skips, into the build
// output named by the last CLI arg (`dist` or `test/dist/src`).
import fs from 'node:fs'
import path from 'node:path'
import url from 'node:url'

const destRoot = process.argv[process.argv.length - 1]

const scriptDir = path.dirname(url.fileURLToPath(import.meta.url))
const packageRoot = path.join(scriptDir, '..')
const specDir = path.join('endpoint', 'spec')

fs.cpSync(path.join(packageRoot, 'src', specDir), path.join(packageRoot, destRoot, specDir), {
  recursive: true,
  filter: (source) => !source.endsWith('.d.ts')
})
