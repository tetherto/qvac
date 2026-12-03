'use strict'

/**
 * Converter gate for scripts/convert_diffusion_policy_to_gguf.py: converts each
 * Diffusion Policy fixture to F32 and runs the converter's own --verify (every
 * tensor bit-equal to its source, every KV round-trips) and --reference-dir
 * (KVs and scheduler arrays vs the PyTorch dump).
 *
 * Needs the step-1 fixtures and a python with torch, gguf, omegaconf,
 * safetensors and dill. Skips when either is missing.
 *
 * Run locally:
 *   DP_FIXTURE_DIR=<dir> DP_PYTHON=<venv>/bin/python \
 *     node --test scripts/__tests__/convert-diffusion-policy.test.js
 *
 * DP_FIXTURE_DIR layout:
 *   cup_wild_vit_l_1img.ckpt
 *   vitl/{manifest.json,activations.safetensors}
 *   vitb/{policy_state_dict.safetensors,config.yaml,manifest.json,activations.safetensors}
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const CONVERTER = path.join(__dirname, '..', 'convert_diffusion_policy_to_gguf.py')
const FIXTURE_DIR = process.env.DP_FIXTURE_DIR || ''
const PYTHON = process.env.DP_PYTHON || 'python3'
// Converter output is a few KB; this only has to beat the 1 MiB spawnSync default.
const STDOUT_MAX_BYTES = 16 * 1024 * 1024
const PY_DEPS = 'import torch, gguf, omegaconf, safetensors, dill'

const VARIANTS = [
  {
    name: 'vitl',
    files: ['cup_wild_vit_l_1img.ckpt', 'vitl/manifest.json', 'vitl/activations.safetensors'],
    args: (dir) => ['--checkpoint', path.join(dir, 'cup_wild_vit_l_1img.ckpt')]
  },
  {
    name: 'vitb',
    files: [
      'vitb/policy_state_dict.safetensors',
      'vitb/config.yaml',
      'vitb/manifest.json',
      'vitb/activations.safetensors'
    ],
    args: (dir) => [
      '--state-dict',
      path.join(dir, 'vitb', 'policy_state_dict.safetensors'),
      '--config',
      path.join(dir, 'vitb', 'config.yaml')
    ]
  }
]

function skipReason(variant) {
  if (!FIXTURE_DIR) return 'DP_FIXTURE_DIR not set'
  const missing = variant.files.filter((f) => !fs.existsSync(path.join(FIXTURE_DIR, f)))
  if (missing.length) return `fixture missing: ${missing.join(', ')}`
  const deps = spawnSync(PYTHON, ['-c', PY_DEPS], { encoding: 'utf8' })
  if (deps.status !== 0) return `${PYTHON} lacks converter deps`
  return null
}

for (const variant of VARIANTS) {
  const reason = skipReason(variant)
  test(
    `diffusion policy ${variant.name}: f32 GGUF bit-equal to source and matches dump`,
    { skip: reason || false },
    () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-convert-'))
      try {
        const out = path.join(outDir, `${variant.name}-f32.gguf`)
        const res = spawnSync(
          PYTHON,
          [
            CONVERTER,
            ...variant.args(FIXTURE_DIR),
            '--outtype',
            'f32',
            '--out',
            out,
            '--verify',
            '--reference-dir',
            path.join(FIXTURE_DIR, variant.name)
          ],
          { encoding: 'utf8', maxBuffer: STDOUT_MAX_BYTES }
        )
        assert.equal(res.status, 0, `converter failed:\n${res.stdout}\n${res.stderr}`)
        assert.match(res.stdout, /tensors: (\d+)\/\1 bit-equal/)
        assert.match(res.stdout, /kv: (\d+)\/\1 round-trip/)
        assert.match(res.stdout, /reference: (\d+)\/\1 match/)
      } finally {
        fs.rmSync(outDir, { recursive: true, force: true })
      }
    }
  )
}
