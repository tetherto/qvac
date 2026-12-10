#!/usr/bin/env node
// Runs the integration suite as main's vla workflow did, then on the CUDA box checks an explicit Vulkan request.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { modelEnv, PKG } from './model-env.mjs'
import { stagedErrors, suiteModels } from './staged-guard.mjs'
import { tee } from './tee.mjs'

// One entry per model whose integration parity must not skip once its artefacts are staged, shape in
// staged-guard.mjs. Each entry's `required` is the line its test prints after a parity run.
export const STAGED_SUITES = [
  {
    name: 'Diffusion Policy',
    models: {
      DP_TEST_GGUF: 'diffusion-policy-umi-cup-vitl-f16.gguf',
      DP_TEST_FIXTURE: 'diffusion-policy-umi-cup-vitl-fixture.safetensors',
      DP_TEST_ACTIVATIONS: 'diffusion-policy-umi-cup-vitl-activations.safetensors'
    },
    stagedBy: 'DP_TEST_GGUF',
    required: /\[VLA QUALITY diffusion-policy\/cpu\]/,
    missing: 'the Diffusion Policy parity test did not run',
    // Quality-line tags of the GPU runs: `auto`, and `<tagPrefix>/<backend>` per extra backend.
    autoTag: 'diffusion-policy/auto',
    tagPrefix: 'diffusion-policy'
  },
  {
    // molmoact2.test.js prints this after its CPU parity run, which every host does.
    name: 'MolmoAct2',
    models: {
      MOLMOACT2_TEST_GGUF: 'molmoact2-f16.gguf',
      MOLMOACT2_TEST_FIXTURE: 'molmoact2-fixture.safetensors',
      MOLMOACT2_TEST_ACTIVATIONS: 'molmoact2-activations.safetensors'
    },
    stagedBy: 'MOLMOACT2_TEST_GGUF',
    required: /\[VLA QUALITY molmoact2\/cpu\]/,
    missing: 'the MolmoAct2 parity test did not run',
    // Quality-line tags of the GPU runs: `auto`, and `<tagPrefix>/<backend>` per extra backend.
    autoTag: 'molmoact2/gpu',
    tagPrefix: 'molmoact2'
  },
  {
    // The Think case runs `auto` only, which is the CPU on hosts without a GPU, so either tag counts.
    name: 'MolmoAct2-Think',
    models: {
      MOLMOACT2_THINK_TEST_GGUF: 'molmoact2-think-f16.gguf',
      MOLMOACT2_THINK_TEST_FIXTURE: 'molmoact2-think-fixture.safetensors',
      MOLMOACT2_THINK_TEST_ACTIVATIONS: 'molmoact2-think-activations.safetensors'
    },
    stagedBy: 'MOLMOACT2_THINK_TEST_GGUF',
    required: /\[VLA QUALITY molmoact2-think\/(cpu|gpu)\]/,
    missing: 'the MolmoAct2-Think depth cache test did not run',
    autoTag: 'molmoact2-think/gpu',
    tagPrefix: 'molmoact2-think'
  }
]

// No GPU expectation: the parity tests run `auto` and `cpu` only and assert nothing about `auto`.
const NO_PARITY = { auto: '', extra: [] }

// Per host, the backend `auto` must resolve to in the parity tests and the explicit backends they also run. Only
// hosts whose runner always has that GPU: the CUDA box (which also has Vulkan) and Apple silicon.
export function parityBackends(host, backend) {
  if (backend === 'cuda') return { auto: 'cuda', extra: ['vulkan'] }
  if (host === 'darwin-arm64') return { auto: 'mtl', extra: [] }
  return NO_PARITY
}

// Errors for every staged suite missing a GPU quality line the host expects. The test itself asserts the backend
// name; this catches the run not happening at all.
export function gpuErrors({ log, env, parity, suites = STAGED_SUITES }) {
  const errors = []
  for (const s of suites) {
    if (!env[s.stagedBy]) continue
    const tags = [
      ...(parity.auto ? [s.autoTag] : []),
      ...parity.extra.map((b) => `${s.tagPrefix}/${b}`)
    ]
    for (const tag of tags) {
      const line = `[VLA QUALITY ${tag}]`
      if (!log.includes(line))
        errors.push(`${s.name}: no ${line} line, its GPU parity run did not happen`)
    }
  }
  return errors
}

export const MODELS = {
  QVAC_VLA_MODEL: 'smolvla-libero-vision-q8.gguf',
  PI05_TEST_GGUF: 'pi05-base-q-aggressive.gguf',
  PI05_TEST_FIXTURE: 'pi05-fixture.safetensors',
  PI05_TEST_ACTIVATIONS: 'pi05-activations.safetensors',
  PI05_TEST_ACTIONS_2CAM: 'pi05-activations-2cam.safetensors',
  GROOT_TEST_GGUF: 'groot-multi-q8_vf16.gguf',
  GROOT_TEST_ACTIVATIONS_V4: 'groot-libero-activations_v4.safetensors',
  ...suiteModels(STAGED_SUITES)
}

// Errors for every staged suite whose parity test never ran, on CPU or on the host's GPU.
export function check({ log, env, parity = NO_PARITY, suites = STAGED_SUITES }) {
  return [...stagedErrors(log.split('\n'), env, suites), ...gpuErrors({ log, env, parity, suites })]
}

// The suite's performance reports, into the run's step summary; passing or not, as the workflow step did.
function renderPerfSummary() {
  if (!process.env.GITHUB_STEP_SUMMARY) return
  const dir = join(PKG, 'test/results')
  const reports = existsSync(dir)
    ? readdirSync(dir).filter((f) => /^performance-report.*\.json$/.test(f))
    : []
  const renderer = join(PKG, '../../scripts/perf-report/render-step-summary.js')
  for (const report of reports) {
    execFileSync('node', [renderer, join(dir, report), process.env.GITHUB_STEP_SUMMARY], {
      stdio: 'inherit'
    })
  }
}

const hasNvidia = () => {
  try {
    execFileSync('nvidia-smi', ['-L'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function expectedBackend(env, host, nvidia) {
  if (env.QVAC_VLA_EXPECTED_BACKEND !== undefined) return env.QVAC_VLA_EXPECTED_BACKEND
  return host === 'linux-x64' && nvidia() ? 'cuda' : ''
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = `${process.platform}-${process.arch}`
  const backend = expectedBackend(process.env, host, hasNvidia)
  const parity = parityBackends(host, backend)
  const env = {
    ...process.env,
    ...modelEnv(MODELS),
    QVAC_VLA_EXPECTED_BACKEND: backend,
    QVAC_VLA_PARITY_AUTO_BACKEND: parity.auto,
    QVAC_VLA_PARITY_EXTRA_BACKENDS: parity.extra.join(',')
  }
  const run = await tee('npm', ['run', 'test:integration', host], {
    cwd: PKG,
    env,
    logFile: join(PKG, 'integration-test.log')
  })
  renderPerfSummary()
  if (run.code !== 0) process.exit(run.code)
  const errors = check({ log: run.log, env, parity })
  if (errors.length) {
    for (const e of errors) console.log(`::error::${e}`)
    process.exit(1)
  }
  if (backend === 'cuda') {
    execFileSync('bare', ['test/integration/backend-selection.test.js', '--exit'], {
      cwd: PKG,
      stdio: 'inherit',
      env: {
        ...env,
        QVAC_VLA_BACKEND_SELECTION_SMOKE: 'true',
        QVAC_VLA_REQUESTED_BACKEND: 'vulkan',
        QVAC_VLA_EXPECTED_BACKEND: 'vulkan',
        QVAC_VLA_BACKEND_LOAD_ONLY: 'true'
      }
    })
  }
}
