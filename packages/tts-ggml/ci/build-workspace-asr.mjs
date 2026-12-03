import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { linkLocalPlatformPackages } from '../../../scripts/ci/slice-platform-packages.mjs'

const PKG = fileURLToPath(new URL('..', import.meta.url))
const ASR = join(PKG, '../asr-ggml')
const ASR_DEP = join(PKG, 'node_modules/@qvac/asr-ggml')
const HOST = `${process.platform}-${process.arch}`

function usesWorkspaceAsr() {
  return realpathSync(ASR_DEP) === realpathSync(ASR)
}

function runAsr(command, args) {
  const result = spawnSync(command, args, {
    cwd: ASR,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function buildNativeAsr() {
  const build = ['--build', join('build', `tts-wer-${HOST}`)]
  runBareMake('generate', [
    ...build,
    `--platform=${process.platform}`,
    `--arch=${process.arch}`,
    '-D',
    'BUILD_TESTING=OFF'
  ])
  runBareMake('build', build)
  runBareMake('install', build)
}

function runBareMake(command, args) {
  runAsr('npx', ['--no-install', 'bare-make', command, ...args])
}

export function stageWorkspaceAsr() {
  if (!usesWorkspaceAsr()) return
  runAsr('npm', ['run', 'build:ts'])
  linkLocalPlatformPackages({ workdir: ASR, host: HOST, log: console.log })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string', default: process.platform },
      arch: { type: 'string', default: process.arch }
    },
    strict: false
  })
  if (values.platform === process.platform && values.arch === process.arch && usesWorkspaceAsr())
    buildNativeAsr()
}
