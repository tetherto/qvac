// Stage the exact published comparison packages; never compile or alter their native payloads.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const pkg = process.argv[2]
const version = { fabric: '0.36.1', 'llm-llamacpp': '0.77.0' }[pkg]
if (!version) throw new Error('Expected fabric or llm-llamacpp')
const stage = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'ios-published-'))
const out = resolve('prebuilds')
if (existsSync(out)) throw new Error('Refusing to replace an existing prebuilds directory')
mkdirSync(out)
function pack(name) {
  const dir = join(stage, name.replaceAll('/', '_'))
  mkdirSync(dir)
  const rows = JSON.parse(
    execFileSync(
      'npm',
      ['pack', `${name}@${version}`, '--ignore-scripts', '--json', '--pack-destination', dir],
      { encoding: 'utf8' }
    )
  )
  const archive = join(dir, rows[0].filename)
  execFileSync('tar', ['-xzf', archive, '-C', dir])
  const root = join(dir, 'package')
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (manifest.name !== name || manifest.version !== version)
    throw new Error('Published identity mismatch')
  return { root, name, version, integrity: rows[0].integrity }
}
try {
  const meta = pack('@qvac/' + pkg)
  const native = pkg === 'fabric' ? pack('@qvac/fabric-ios') : meta
  for (const host of ['ios-arm64', 'ios-arm64-simulator', 'ios-x64-simulator']) {
    const dest = join(out, host)
    cpSync(join(native.root, 'prebuilds', host), dest, { recursive: true })
    const file = pkg === 'fabric' ? 'qvac__fabric-ios.bare' : 'qvac__llm-llamacpp.bare'
    const record = {
      source: `${native.name}@${version}`,
      integrity: native.integrity,
      nativeFile: file,
      sha256: createHash('sha256')
        .update(readFileSync(join(dest, file)))
        .digest('hex')
    }
    writeFileSync(join(dest, 'published-baseline.json'), JSON.stringify(record, null, 2) + '\n')
    console.log(JSON.stringify(record))
  }
  if (pkg === 'fabric') {
    for (const dir of ['include', 'share'])
      cpSync(join(meta.root, 'prebuilds', dir), join(out, dir), { recursive: true })
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}
