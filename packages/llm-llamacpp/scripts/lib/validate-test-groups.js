'use strict'

// Group coverage is kept outside the mobile generator because that generator
// also runs before desktop integration tests. Scheduling errors belong in the
// dedicated validator invoked by the unit-test gate. This module is pure and
// fs-free so the CLI and scripts/__tests__/ exercise the same rules.

const REQUIRED_PLATFORMS = ['ios', 'android']

function generatedRunnerNames(content) {
  return Array.from(
    content.matchAll(/^async function (run[A-Za-z0-9_]+)\s*\(/gm),
    (match) => match[1]
  )
}

// `iosWeekly` belongs to the `ios` family. Coverage is the union of a family's
// maps so a weekend suite can hold runners absent from the daily suite.
function platformFamily(key) {
  return key.replace(/Weekly$/, '')
}

// Benchmark shards run only through the benchmarks.yml sweep, whose
// test_groups override. The MoE finetune test is desktop opt-in only (see
// test/integration/finetuning-moe.test.js), and the XDNA NPU exists only on
// Linux x64 (see test/integration/xdna.test.js), so none belongs in this file.
// The KV-cache extended suite is opt-in and the Qwen3.5 cache stress is Linux x64
// by default, so on a device every test in them skips. LightON OCR-2 skips on
// mobile (see test/integration/ocr-lighton.test.js), and the multi-image prompt
// test is skipped (see test/integration/image-multi-prompt.test.js). Quantized
// KV cache and config parameters skip on both phone OSes, and multi-GPU needs
// QVAC_HAS_MULTI_GPU, which no device sets.
const DESKTOP_ONLY = new Set([
  'runFinetuningMoeTest',
  'runXdnaTest',
  'runKvCacheExtendedTest',
  'runQwen35MultimodalCacheStressTest',
  'runOcrLightonTest',
  'runImageMultiPromptTest',
  'runQuantizedKvcacheTest',
  'runConfigParametersTest',
  'runMultiGpuTest'
])

// Aurora perf skips on Android outside the benchmark sweep (QVAC-19368, see
// test/integration/_vlm-image-perf.js), so it has no Android group. BitNet runs
// only on Android (see test/integration/bitnet.test.js), so it has no iOS group.
const PLATFORM_SKIPS = {
  android: new Set(['runGemma4ImageHighResAuroraPerfTest', 'runQwen35ImageHighResAuroraPerfTest']),
  ios: new Set(['runBitnetTest'])
}

function isOverrideOnly(name, platform) {
  return (
    name.startsWith('runBenchmarkPerf') ||
    DESKTOP_ONLY.has(name) ||
    Boolean(PLATFORM_SKIPS[platform]?.has(name))
  )
}

function isGroupMap(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateTestGroups(groups, runners, options = {}) {
  const problems = []
  const known = new Set(runners)
  const platforms = options.platforms?.length ? options.platforms : REQUIRED_PLATFORMS
  const maps = Object.keys(groups).filter((key) => isGroupMap(groups[key]))
  const stray = maps.filter((key) => !platforms.includes(platformFamily(key)))

  if (stray.length) {
    problems.push(
      'group maps belong to no required platform:\n  ' +
        stray.join('\n  ') +
        `\nExpected <platform> or <platform>Weekly for one of: ${platforms.join(', ')}.`
    )
  }

  for (const platform of platforms) {
    // The daily map must exist under the bare platform name: upload-to-devicefarm
    // indexes only `.<platform>`, so groups that live only in `<platform>Weekly`
    // collapse the run to one unfiltered spec. Pooling below is for coverage only.
    if (!maps.includes(platform)) {
      problems.push(
        `[${platform}] has no \`{ "<group>": [runners] }\` daily map; upload-to-devicefarm ` +
          `reads only \`.${platform}\`, so its groups cannot live only in ${platform}Weekly.`
      )
      continue
    }
    const sources = maps.filter((key) => platformFamily(key) === platform)

    const covered = new Set(
      sources.flatMap((key) => Object.values(groups[key]).filter(Array.isArray).flat())
    )
    const missing = runners.filter((name) => !covered.has(name) && !isOverrideOnly(name, platform))
    const extra = [...covered].filter((name) => !known.has(name))

    if (missing.length) {
      problems.push(
        `[${platform}] Tests not assigned to any group in test-groups.json:\n  ` +
          missing.join('\n  ') +
          `\nAdd them to a ${platform} or ${platform}Weekly group in test/mobile/test-groups.json.`
      )
    }
    if (extra.length) {
      problems.push(
        `[${platform}] test-groups.json references non-existent tests:\n  ` +
          extra.join('\n  ') +
          '\nRemove them or check for typos.'
      )
    }
  }

  return problems
}

module.exports = {
  REQUIRED_PLATFORMS,
  generatedRunnerNames,
  platformFamily,
  isOverrideOnly,
  validateTestGroups
}
