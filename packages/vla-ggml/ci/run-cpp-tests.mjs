#!/usr/bin/env node
// Runs addon-test, then fails when a model's parity was staged but skipped, a no-op behind a green check.

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { modelEnv, PKG } from './model-env.mjs'
import { stagedErrors, suiteModels } from './staged-guard.mjs'
import { tee } from './tee.mjs'

const UNIT = join(PKG, 'build/test/unit')

// A GR00T sweep row, also lifted into the step summary.
const SWEEP_ROW = /\[GrootEmbodimentSweep\]/

// The Diffusion Policy cases read DP_TEST_DIR (oracle dumps) and DP_TEST_GGUF_DIR (GGUFs), laid out as in
// diffusion_policy_test_util.hpp; the manifest stages these files there.
export const DP_MODELS = {
  DP_TEST_VITL_GGUF: 'diffusion-policy-umi-cup-vitl-f16.gguf',
  DP_TEST_VITL_FIXTURE: 'diffusion-policy-umi-cup-vitl-fixture.safetensors',
  DP_TEST_VITL_ACTIVATIONS: 'diffusion-policy-umi-cup-vitl-activations.safetensors',
  DP_TEST_VITB_GGUF: 'diffusion-policy-vitb-test-f16.gguf',
  DP_TEST_VITB_FIXTURE: 'diffusion-policy-vitb-test-fixture.safetensors',
  DP_TEST_VITB_ACTIVATIONS: 'diffusion-policy-vitb-test-activations.safetensors'
}

export function dpEnv(env, staged) {
  if (env.DP_TEST_DIR !== undefined) {
    return env.DP_TEST_GGUF_DIR !== undefined
      ? { DP_TEST_DIR: env.DP_TEST_DIR, DP_TEST_GGUF_DIR: env.DP_TEST_GGUF_DIR }
      : { DP_TEST_DIR: env.DP_TEST_DIR }
  }
  if (!Object.keys(DP_MODELS).every((k) => staged[k])) return {}
  return {
    DP_TEST_DIR: dirname(dirname(staged.DP_TEST_VITL_FIXTURE)),
    DP_TEST_GGUF_DIR: dirname(staged.DP_TEST_VITL_GGUF)
  }
}

// One entry per model, shape in staged-guard.mjs. Each GGUF is paired with the oracle dumped from the same checkpoint.
export const STAGED_SUITES = [
  {
    name: 'GR00T',
    models: {
      GROOT_TEST_GGUF: 'groot-libero-q8_vf16.gguf',
      GROOT_TEST_ACTIVATIONS_V4: 'groot-libero-activations_v4.safetensors'
    },
    stagedBy: 'GROOT_TEST_GGUF',
    skipped: /^\[ {2}SKIPPED \] Groot/
  },
  {
    name: 'GR00T embodiment sweep',
    models: {
      GROOT_TEST_SWEEP_GGUF: 'groot-multi-q8_vf16.gguf',
      GROOT_TEST_SWEEP_ACTIVATIONS: 'groot-multi-activations_sweep.safetensors'
    },
    stagedBy: 'GROOT_TEST_SWEEP_GGUF',
    required: SWEEP_ROW,
    missing: 'the embodiment sweep produced no rows'
  },
  {
    // Only f16 is staged, so the f16 CPU cases must run wherever DP_TEST_DIR is set; the GPU ones skip on CPU-only
    // hosts and InferLatency skips unless DP_TEST_BENCH is set.
    name: 'Diffusion Policy',
    models: DP_MODELS,
    stagedBy: 'DP_TEST_DIR',
    skipped:
      /^\[ {2}SKIPPED \] AllVariants\/DiffusionPolicy\w+Parity\.(?!InferLatency\/)\w+\/vit[lb]_f16_cpu\b/,
    required: /^\[ {7}OK \] AllVariants\/DiffusionPolicy\w+Parity\.\w+\/vit[lb]_f16_cpu\b/,
    missing: 'no Diffusion Policy f16 CPU parity case passed'
  },
  {
    // Timing cases skip unless MOLMOACT2_TEST_BENCH is set.
    name: 'MolmoAct2',
    models: {
      MOLMOACT2_TEST_GGUF: 'molmoact2-f16.gguf',
      MOLMOACT2_TEST_FIXTURE: 'molmoact2-fixture.safetensors',
      MOLMOACT2_TEST_ACTIVATIONS: 'molmoact2-activations.safetensors'
    },
    stagedBy: 'MOLMOACT2_TEST_GGUF',
    skipped: /^\[ {2}SKIPPED \] MolmoAct2(Expert)?Parity\.(?!\w*Timing\b)/,
    required: /^\[ {7}OK \] MolmoAct2ExpertParity\.EndToEndInferMatchesReference\b/,
    missing: 'the MolmoAct2 end-to-end parity case did not pass'
  },
  {
    // Not staged on macOS runners (disk), so the guard is off there; Metal is checked by hand.
    name: 'MolmoAct2-Think',
    models: {
      MOLMOACT2_THINK_TEST_GGUF: 'molmoact2-think-f16.gguf',
      MOLMOACT2_THINK_TEST_FIXTURE: 'molmoact2-think-fixture.safetensors',
      MOLMOACT2_THINK_TEST_ACTIVATIONS: 'molmoact2-think-activations.safetensors'
    },
    stagedBy: 'MOLMOACT2_THINK_TEST_GGUF',
    skipped: /^\[ {2}SKIPPED \] MolmoAct2Think(Parity|Adaptive)\.(?!\w*Timing\b)/,
    required: /^\[ {7}OK \] MolmoAct2ThinkParity\.EndToEndInferMatchesReference\b/,
    missing: 'the MolmoAct2-Think end-to-end parity case did not pass'
  }
]

export const MODELS = suiteModels(STAGED_SUITES)

export function check({ log, xml, env, suites = STAGED_SUITES }) {
  const errors = []
  const count = (xml.match(/<testcase/g) || []).length
  if (!count) errors.push('no tests were executed')
  const lines = log.split('\n')
  errors.push(...stagedErrors(lines, env, suites))
  const sweep = lines.filter((l) => SWEEP_ROW.test(l))
  return { count, sweep, errors }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const binary = process.platform === 'win32' ? 'addon-test.exe' : 'addon-test'
  if (!existsSync(join(UNIT, binary))) throw new Error(`addon-test not built under ${UNIT}`)
  const env = { ...process.env, ...modelEnv(MODELS) }
  Object.assign(env, dpEnv(process.env, modelEnv(DP_MODELS)))
  const { code, log } = await tee('npm', ['run', 'test:cpp:run'], {
    cwd: PKG,
    env,
    logFile: join(UNIT, 'test-output.log')
  })
  if (code !== 0) process.exit(code)
  const xmlPath = join(UNIT, 'cpp-test-results.xml')
  const r = check({ log, xml: existsSync(xmlPath) ? readFileSync(xmlPath, 'utf8') : '', env })
  if (r.errors.length) {
    for (const e of r.errors) console.log(`::error::${e}`)
    process.exit(1)
  }
  console.log(
    `${r.count} tests ran${r.sweep.length ? `, ${r.sweep.length} embodiment rows checked` : ''}`
  )
  if (
    r.sweep.length &&
    process.env.GITHUB_STEP_SUMMARY &&
    process.platform === 'linux' &&
    process.arch === 'x64'
  ) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## GR00T multi-embodiment sweep\n\n${r.sweep.length} rows checked against the PyTorch oracle.\n\n\`\`\`\n${r.sweep.slice(0, 17).join('\n')}\n\`\`\`\n`
    )
  }
  // Bounded fuzzing on Linux, then a fresh addon build to prove the fuzz configuration left a working one.
  if (process.platform === 'linux') {
    const dir = join(PKG, 'prebuilds/linux-x64')
    execFileSync('npm', ['run', 'fuzz:build'], { cwd: PKG, stdio: 'inherit' })
    execFileSync('npm', ['run', 'fuzz:run'], { cwd: PKG, stdio: 'inherit' })
    rmSync(dir, { recursive: true, force: true })
    execFileSync('npm', ['run', 'build:native'], { cwd: PKG, stdio: 'inherit' })
    if (!readdirSync(dir).some((f) => f.endsWith('.bare') && statSync(join(dir, f)).size > 0))
      throw new Error(`build:native after fuzzing left no .bare in ${dir}`)
  }
}
