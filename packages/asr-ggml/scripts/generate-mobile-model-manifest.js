'use strict'

const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const REGISTRY_PREFIX_Q8_0 = 'qvac_models_compiled/ggml/parakeet/2026-05-11'
const REGISTRY_PREFIX_Q4_0 = 'qvac_models_compiled/ggml/parakeet/2026-05-27'
const REGISTRY_PREFIX_2026_07_01 = 'qvac_models_compiled/ggml/parakeet/2026-07-01'
const REGISTRY_PREFIX_STREAMING = 'qvac_models_compiled/ggml/parakeet/2026-05-20'
const REGISTRY_PREFIX_INDIC = 'qvac_models_compiled/ggml/indic_conformer/2026-08-07'
const REGISTRY_PREFIX_UNIFIED = 'qvac_models_compiled/ggml/parakeet/2026-08-13'
const REGISTRY_PREFIX_SUPERTONIC = 'qvac_models_compiled/ggml/supertonic/2026-06-15'
const HF_BOTPSY_BASE =
  'https://huggingface.co/qvac/BotPsy-0.8B-GGUFs/resolve/17bb36aa29c58fcde8e321aaaad3f2f7372aa655'
const DEFAULT_EXPIRES_IN = '604800'

const outputPath = path.resolve(__dirname, '../test/mobile/testAssets/model-manifest.json')

const MODELS = {
  ctcQ4: model('parakeet-ctc-0.6b.q4_0.gguf', REGISTRY_PREFIX_2026_07_01),
  ctcQ8: model('parakeet-ctc-0.6b.q8_0.gguf', REGISTRY_PREFIX_Q8_0),
  ctcF16: model('parakeet-ctc-0.6b.f16.gguf', REGISTRY_PREFIX_2026_07_01),
  tdtQ4: model('parakeet-tdt-0.6b-v3.q4_0.gguf', REGISTRY_PREFIX_Q4_0),
  tdtQ8: model('parakeet-tdt-0.6b-v3.q8_0.gguf', REGISTRY_PREFIX_Q8_0),
  tdtF16: model('parakeet-tdt-0.6b-v3.f16.gguf', REGISTRY_PREFIX_2026_07_01),
  unifiedQ4: model('parakeet-unified-en-0.6b.q4_0.gguf', REGISTRY_PREFIX_UNIFIED),
  unifiedQ8: model('parakeet-unified-en-0.6b.q8_0.gguf', REGISTRY_PREFIX_UNIFIED),
  unifiedF16: model('parakeet-unified-en-0.6b.f16.gguf', REGISTRY_PREFIX_UNIFIED),
  eouQ4: model('parakeet-eou-120m-v1.q4_0.gguf', REGISTRY_PREFIX_Q4_0),
  eouQ8: model('parakeet-eou-120m-v1.q8_0.gguf', REGISTRY_PREFIX_Q8_0),
  eouF16: model('parakeet-eou-120m-v1.f16.gguf', REGISTRY_PREFIX_2026_07_01),
  sortformerQ4: model('sortformer-4spk-v1.q4_0.gguf', REGISTRY_PREFIX_Q4_0),
  sortformerQ8: model('sortformer-4spk-v1.q8_0.gguf', REGISTRY_PREFIX_Q8_0),
  sortformerF16: model('sortformer-4spk-v1.f16.gguf', REGISTRY_PREFIX_2026_07_01),
  sortformerStreamingQ4: model(
    'diar_streaming_sortformer_4spk-v2.1.q4_0.gguf',
    REGISTRY_PREFIX_STREAMING
  ),
  sortformerStreamingQ8: model(
    'diar_streaming_sortformer_4spk-v2.1.q8_0.gguf',
    REGISTRY_PREFIX_STREAMING
  ),
  indicConformerQ4: model('indic-conformer-ctc.q4_0.gguf', REGISTRY_PREFIX_INDIC),
  supertonic3Q4: model('supertonic3-q4_0.gguf', REGISTRY_PREFIX_SUPERTONIC),
  // A public model, so its pinned URL needs no presigning.
  botpsyQ4: {
    name: 'botpsy-0.8b-q4_k_m-imat.gguf',
    url: `${HF_BOTPSY_BASE}/botpsy-0.8b-q4_k_m-imat.gguf`
  }
}

// Keyed by the mobile RUNNER FUNCTION NAME exported from
// test/mobile/integration.auto.cjs — scripts/generate-prestage-block.js looks
// each shard's Mocha grep up in this manifest and fails when a runner has no
// explicit entry. Runners that intentionally need no model use [].
//
// All parakeet test files carry a `parakeet-` filename prefix in the unified
// package (whisper's kept the unprefixed names), so every Parakeet runner here
// is `runParakeet…`. Do not drop the prefix when porting entries from the retired
// transcription-parakeet package. scripts/validate-mobile-tests.js enforces
// that every key below is an exported runner.
//
// Whisper models are deliberately absent from this presigned manifest. The
// prestage generator builds a separate public-HuggingFace manifest and retains
// the device-side network fallback used by the whisper parent lane.
const TEST_MODELS = {
  runConversationTest: [MODELS.tdtQ4, MODELS.botpsyQ4, MODELS.supertonic3Q4],
  // MOSS-Transcribe runs through the Parakeet interface; its fit cases on a
  // device are the model-free request checks.
  runMossFitTest: [],
  runParakeetAccuracyMultilangTest: [MODELS.tdtQ4],
  runParakeetAddonMultimodelTest: [
    MODELS.ctcQ4,
    MODELS.eouQ4,
    MODELS.sortformerQ4,
    MODELS.indicConformerQ4,
    MODELS.unifiedQ4
  ],
  runParakeetColdStartTimingTest: [MODELS.tdtQ4],
  runParakeetCorruptedModelTest: [],
  runParakeetDuplexStreamingEouTest: [MODELS.eouQ4],
  runParakeetDuplexStreamingTest: [MODELS.tdtQ4, MODELS.unifiedQ4],
  runParakeetEouStreamingTest: [MODELS.eouQ4],
  runParakeetGpuSmokeTest: [MODELS.tdtQ4, MODELS.unifiedQ4],
  runParakeetLiveStreamSimulationTest: [MODELS.tdtQ4],
  runParakeetMobilePerfCtcCpuTest: [MODELS.ctcQ4, MODELS.ctcQ8, MODELS.ctcF16],
  runParakeetMobilePerfCtcGpuTest: [MODELS.ctcQ4, MODELS.ctcQ8, MODELS.ctcF16],
  runParakeetMobilePerfEouCpuTest: [MODELS.eouQ4, MODELS.eouQ8, MODELS.eouF16],
  runParakeetMobilePerfEouGpuTest: [MODELS.eouQ4, MODELS.eouQ8, MODELS.eouF16],
  runParakeetMobilePerfSortformerCpuTest: [
    MODELS.sortformerQ4,
    MODELS.sortformerQ8,
    MODELS.sortformerF16
  ],
  runParakeetMobilePerfSortformerGpuTest: [
    MODELS.sortformerQ4,
    MODELS.sortformerQ8,
    MODELS.sortformerF16
  ],
  runParakeetMobilePerfSortformerStreamingCpuTest: [
    MODELS.sortformerStreamingQ4,
    MODELS.sortformerStreamingQ8
  ],
  runParakeetMobilePerfSortformerStreamingGpuTest: [
    MODELS.sortformerStreamingQ4,
    MODELS.sortformerStreamingQ8
  ],
  runParakeetMobilePerfTdtCpuTest: [MODELS.tdtQ4, MODELS.tdtQ8, MODELS.tdtF16],
  runParakeetMobilePerfTdtGpuTest: [MODELS.tdtQ4, MODELS.tdtQ8, MODELS.tdtF16],
  runParakeetMobilePerfUnifiedCpuTest: [MODELS.unifiedQ4, MODELS.unifiedQ8, MODELS.unifiedF16],
  runParakeetMobilePerfUnifiedGpuTest: [MODELS.unifiedQ4, MODELS.unifiedQ8, MODELS.unifiedF16],
  runParakeetModelFileValidationTest: [MODELS.tdtQ4],
  runParakeetMultipleTranscriptionsTest: [MODELS.tdtQ4],
  runParakeetSortformerAoscStreamingTest: [MODELS.sortformerStreamingQ4],
  runParakeetSortformerStreamingAliasTest: []
}

function model(name, prefix) {
  return { name, s3Key: `${prefix}/${name}` }
}

function presignModel(bucket, entry, expiresIn) {
  if (entry.url) return { name: entry.name, url: entry.url }

  const url = execFileSync(
    'aws',
    ['s3', 'presign', `s3://${bucket}/${entry.s3Key}`, '--expires-in', expiresIn],
    { encoding: 'utf8' }
  ).trim()

  return { name: entry.name, url }
}

function main() {
  const bucket = process.env.MODEL_S3_BUCKET
  if (!bucket) {
    throw new Error('MODEL_S3_BUCKET env var is required')
  }

  const expiresIn = process.env.MODEL_MANIFEST_EXPIRES_IN || DEFAULT_EXPIRES_IN
  const signed = new Map()
  const manifest = {}

  for (const [testName, entries] of Object.entries(TEST_MODELS)) {
    manifest[testName] = entries.map((entry) => {
      if (!signed.has(entry.name)) {
        signed.set(entry.name, presignModel(bucket, entry, expiresIn))
      }
      return signed.get(entry.name)
    })
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  fs.writeFileSync(outputPath, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`Wrote ${outputPath} with ${signed.size} model URL(s)`)
}

if (require.main === module) main()

module.exports = { MODELS, TEST_MODELS }
