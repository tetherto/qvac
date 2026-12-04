#!/usr/bin/env node
// Runs addon-test, then fails when GR00T or Diffusion Policy parity was staged but skipped, a no-op behind a green check.

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { modelEnv, PKG } from './model-env.mjs'
import { tee } from './tee.mjs'

const UNIT = join(PKG, 'build/test/unit')

// Each GGUF is paired with the oracle dumped from the same checkpoint.
export const MODELS = {
  GROOT_TEST_GGUF: 'groot-libero-q8_vf16.gguf',
  GROOT_TEST_ACTIVATIONS_V4: 'groot-libero-activations_v4.safetensors',
  GROOT_TEST_SWEEP_GGUF: 'groot-multi-q8_vf16.gguf',
  GROOT_TEST_SWEEP_ACTIVATIONS: 'groot-multi-activations_sweep.safetensors'
}

// The Diffusion Policy cases read one DP_TEST_DIR laid out as in dp_test_support.hpp; the manifest stages these files in it.
export const DP_MODELS = {
  DP_TEST_VITL_GGUF: 'diffusion-policy-umi-cup-vitl-f16.gguf',
  DP_TEST_VITL_FIXTURE: 'diffusion-policy-umi-cup-vitl-fixture.safetensors',
  DP_TEST_VITL_ACTIVATIONS: 'diffusion-policy-umi-cup-vitl-activations.safetensors',
  DP_TEST_VITB_GGUF: 'diffusion-policy-vitb-test-f16.gguf',
  DP_TEST_VITB_FIXTURE: 'diffusion-policy-vitb-test-fixture.safetensors',
  DP_TEST_VITB_ACTIVATIONS: 'diffusion-policy-vitb-test-activations.safetensors'
}

// Only f16 is staged, so these parity cases must run wherever DP_TEST_DIR is set; the GPU ones skip on CPU-only hosts.
export const DP_STAGED_CASES = /\/vit[lb]_f16_cpu\b/

export function dpEnv(env, staged) {
  if (env.DP_TEST_DIR !== undefined) return { DP_TEST_DIR: env.DP_TEST_DIR }
  if (!Object.keys(DP_MODELS).every((k) => staged[k])) return {}
  return { DP_TEST_DIR: dirname(dirname(staged.DP_TEST_VITL_GGUF)) }
}

export function check({ log, xml, env }) {
  const errors = []
  const count = (xml.match(/<testcase/g) || []).length
  if (!count) errors.push('no tests were executed')
  const skipped = log.split('\n').filter((l) => l.startsWith('[  SKIPPED ] Groot'))
  if (env.GROOT_TEST_GGUF && skipped.length) {
    errors.push(`GR00T artefacts are staged but Groot tests were skipped:\n${skipped.join('\n')}`)
  }
  const sweep = log.split('\n').filter((l) => l.includes('[GrootEmbodimentSweep]'))
  if (env.GROOT_TEST_SWEEP_GGUF && !sweep.length) {
    errors.push('GROOT_TEST_SWEEP_GGUF is set but the embodiment sweep produced no rows')
  }
  if (env.DP_TEST_DIR) {
    const dp = log.split('\n').filter((l) => /AllVariants\/DiffusionPolicy\w+Parity\./.test(l))
    // InferLatency skips unless DP_TEST_BENCH is set.
    const dpSkipped = dp.filter(
      (l) => l.startsWith('[  SKIPPED ]') && DP_STAGED_CASES.test(l) && !l.includes('InferLatency')
    )
    if (dpSkipped.length) {
      errors.push(
        `Diffusion Policy artefacts are staged but parity cases were skipped:\n${dpSkipped.join('\n')}`
      )
    }
    if (!dp.some((l) => l.startsWith('[       OK ]') && DP_STAGED_CASES.test(l))) {
      errors.push('DP_TEST_DIR is set but no Diffusion Policy f16 CPU parity case passed')
    }
  }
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
