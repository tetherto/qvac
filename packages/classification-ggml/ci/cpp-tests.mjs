#!/usr/bin/env node
// Run Fabric's vision tests with the SDK's staged checkpoints.
// Usage: node ci/cpp-tests.mjs <script> [backend]

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [script, backend = 'CPU'] = process.argv.slice(2)
const env = {
  ...process.env,
  QVAC_BRIDGEDEPTH_BACKEND: backend,
  QVAC_FOOTPRINT_BACKEND: backend,
  QVAC_WORLDGROUND3D_BACKEND: backend
}
// CI stages these six checkpoints. Fabric's full suite also needs the optional WorldGround3D bundle.
for (const [file, name] of [
  ['bridgedepth-vits-f32.gguf', 'QVAC_BRIDGEDEPTH_MODEL_PATH'],
  ['megaloc-f16.gguf', 'QVAC_MEGALOC_F16_MODEL_PATH'],
  ['megaloc-mixed.gguf', 'QVAC_MEGALOC_MIXED_MODEL_PATH'],
  ['cleanpose-real275-f16.gguf', 'QVAC_CLEANPOSE_REAL275_MODEL_PATH'],
  ['cleanpose-housecat6d-f16.gguf', 'QVAC_CLEANPOSE_HOUSECAT6D_MODEL_PATH'],
  ['rtmdet-ins-m-coco-f16.gguf', 'QVAC_RTMDET_MODEL_PATH']
]) {
  const model = fileURLToPath(new URL(`../test/fixtures/${file}`, import.meta.url))
  if (existsSync(model)) env[name] = model
  if (env.CI === 'true' && !env[name]) throw new Error(`Missing CI checkpoint: ${file}`)
}
execFileSync('pnpm', ['run', script], {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32'
})
