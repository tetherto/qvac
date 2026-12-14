import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [variant, host, fabricCommit] = process.argv.slice(2)
const directory = join('prebuilds', host)
const binary = join(directory, 'qvac__fabric-ios.bare')
const bytes = readFileSync(binary)
const symbols = execFileSync('xcrun', ['nm', '-g', binary], { encoding: 'utf8' })
for (const backend of ['cpu', 'metal']) {
  if (!symbols.includes('_ggml_backend_' + backend + '_reg')) {
    throw new Error('Missing ' + backend + ' backend')
  }
}
const hasService = symbols.includes('_qvac_fabric_server_create_ex')
if (hasService !== (variant === 'old-server') || !bytes.includes('QVAC_VM_TRACE')) {
  throw new Error('Unexpected service boundary or missing VM instrumentation')
}
const proof = {
  variant,
  host,
  fabricCommit,
  hasService,
  sha256BeforeStrip: createHash('sha256').update(bytes).digest('hex')
}
writeFileSync(join(directory, 'vm-trace-proof.json'), JSON.stringify(proof, null, 2) + '\n')
console.log(JSON.stringify(proof))
