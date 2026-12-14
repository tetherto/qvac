// Build evidence for the isolated iOS PoC validation branch. Runs on the Mac builder.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [pkg, host] = process.argv.slice(2)
if (
  !['fabric', 'llm-llamacpp'].includes(pkg) ||
  !/^(ios-(arm64|x64)(-simulator)?|darwin-arm64)$/.test(host)
) {
  throw new Error('Expected fabric|llm-llamacpp and an Apple host')
}
const directory = resolve('prebuilds', host)
const stem =
  pkg === 'fabric'
    ? host === 'darwin-arm64'
      ? 'qvac__fabric-darwin-arm64'
      : 'qvac__fabric-ios'
    : 'qvac__llm-llamacpp'
const file = join(directory, stem + '.bare')
if (!existsSync(file)) throw new Error('Missing native module: ' + file)
const symbols = execFileSync('xcrun', ['nm', '-g', file], { encoding: 'utf8' })
const service = ['abi', 'create_ex', 'run', 'destroy', 'job_begin', 'job_cancel', 'finetune_ex']
for (const name of service) {
  const re = new RegExp(`^.*\\b([A-Za-z]) _qvac_fabric_server_${name}$`, 'm')
  const type = re.exec(symbols)?.[1]
  if (!type || (pkg === 'fabric' ? type === 'U' : type !== 'U')) {
    throw new Error(`${pkg}: incorrect boundary for qvac_fabric_server_${name}: ${type}`)
  }
}
if (pkg === 'fabric' && host.startsWith('ios-')) {
  for (const backend of ['cpu', 'metal']) {
    if (!new RegExp(`\\b[TDBS] _ggml_backend_${backend}_reg$`, 'm').test(symbols)) {
      throw new Error('Missing packaged backend: ' + backend)
    }
  }
}
if (pkg === 'llm-llamacpp' && /^.*\b[TDBS] _llama_decode$/m.test(symbols)) {
  throw new Error('The addon must not define llama_decode')
}
const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const path = join(dir, e.name)
        return e.isDirectory() ? walk(path) : [path]
      })
    : []
const compile = walk('build').filter((f) => f.endsWith('compile_commands.json'))
if (pkg === 'llm-llamacpp') {
  const sources = compile
    .flatMap((f) => JSON.parse(readFileSync(f, 'utf8')))
    .filter((c) => c.file.includes('/llm-llamacpp/addon/'))
    .map((c) => c.file)
  if (!sources.length || sources.some((f) => !f.endsWith('/server-binding.cpp'))) {
    throw new Error('Expected only server-binding.cpp, found ' + sources.join(', '))
  }
}
const record = {
  status: 'passed',
  pkg,
  host,
  qvacCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  fabricCommit: readFileSync(
    resolve('../fabric/poc/overlay-ports/qvac-fabric/portfile.cmake'),
    'utf8'
  ).match(/\bREF ([a-f0-9]{40})/)[1],
  serviceBoundary:
    pkg === 'fabric'
      ? 'defines service ABI'
      : 'imports service ABI; wrapper source only; no decode definition',
  nativeFile: stem + '.bare',
  sha256: createHash('sha256').update(readFileSync(file)).digest('hex')
}
writeFileSync(join(directory, 'server-poc-validation.json'), JSON.stringify(record, null, 2) + '\n')
console.log(JSON.stringify(record))
