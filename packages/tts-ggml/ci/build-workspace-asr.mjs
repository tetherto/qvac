import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { linkLocalPlatformPackages } from '../../../scripts/ci/slice-platform-packages.mjs'

const PKG = fileURLToPath(new URL('..', import.meta.url))
const ASR = join(PKG, '../asr-ggml')
const ASR_BUILD_TOOL = join(ASR, 'node_modules', 'bare-make', 'package.json')
const HOST = `${process.platform}-${process.arch}`
const ASR_STAGE_DIR = join('build', 'tts-wer-asr', HOST)
const ASR_STAGE = join(ASR, ASR_STAGE_DIR)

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
  if (!existsSync(ASR_BUILD_TOOL)) {
    throw new Error('Install the pnpm workspace before building local ASR for TTS quality checks.')
  }
  const build = ['--build', join('build', `tts-wer-${HOST}`)]
  runBareMake('generate', [
    ...build,
    `--platform=${process.platform}`,
    `--arch=${process.arch}`,
    '-D',
    'BUILD_TESTING=OFF'
  ])
  runBareMake('build', build)
  runBareMake('install', [...build, '--prefix', join(ASR_STAGE_DIR, 'prebuilds')])
}

function runBareMake(command, args) {
  runAsr('pnpm', ['exec', 'bare-make', command, ...args])
}

function stageWorkspaceAsr() {
  mkdirSync(ASR_STAGE, { recursive: true })
  runAsr('npm', ['run', 'build:ts', '--', '--outDir', ASR_STAGE_DIR])
  for (const file of ['package.json', 'binding.js', 'addon-unavailable.js'])
    copyFileSync(join(ASR, file), join(ASR_STAGE, file))
  linkLocalPlatformPackages({ workdir: ASR_STAGE, host: HOST, log: console.log })
}

export function prepareWorkspaceAsr(env) {
  if (!env.CI_RUNNER_LABEL) buildNativeAsr()
  stageWorkspaceAsr()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string', default: process.platform },
      arch: { type: 'string', default: process.arch },
      stage: { type: 'boolean', default: false }
    },
    strict: false
  })
  if (
    values.platform === process.platform &&
    values.arch === process.arch &&
    (values.stage || process.env.QVAC_CI_WORKSPACE_PREBUILD === 'true')
  ) {
    buildNativeAsr()
    if (values.stage) stageWorkspaceAsr()
  }
}
