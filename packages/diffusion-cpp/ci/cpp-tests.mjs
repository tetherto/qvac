#!/usr/bin/env node
// Run the C++ tests with the models staged by the CI manifest.

import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = fileURLToPath(new URL('..', import.meta.url))
const MODELS = join(PKG, 'test/model')

export function environment(base = process.env) {
  return {
    ...base,
    SD_TEST_MODEL_PATH: join(MODELS, 'stable-diffusion-v2-1-Q8_0.gguf'),
    ...(process.platform === 'darwin' && process.arch === 'arm64'
      ? { SD_TEST_FLUX2_DIR: join(MODELS, 'flux2-fit') }
      : {}),
    ASAN_OPTIONS: 'alloc_dealloc_mismatch=0:detect_leaks=0:abort_on_error=1',
    LSAN_OPTIONS: `suppressions=${join(PKG, '.lsan-suppressions.txt')}`,
    npm_config_script_shell: 'bash'
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = spawnSync('npm', ['run', 'test:cpp:run'], {
    cwd: PKG,
    env: environment(),
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
  if (r.error) throw r.error
  process.exit(r.status ?? 1)
}
