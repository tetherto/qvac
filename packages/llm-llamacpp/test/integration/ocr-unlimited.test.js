'use strict'
// test/integration/ocr-unlimited.test.js
//
// Unlimited-OCR (baidu/Unlimited-OCR) is a DeepSeek-OCR-derived 3B OCR VLM.
// GGUFs are pulled from the community conversion on HF (vimalnakrani/unlimited-ocr-gguf,
// pinned sha), the same way LightON OCR-2 pulls from noctrex.
// Requires qvac-fabric >= 9840 (deepseek2-ocr engine + deepseekocr clip projector).
//
// One load parses a scanned CT-scan report: it asserts at least two report
// keywords and records the encode / prefill / decode perf row for the vlmPerf
// report, like the Gemma4-VL / Qwen3.5-VL image perf tests.

const test = require('brittle')
const { runVlmImagePerf } = require('./_vlm-image-perf.js')

const HF_BASE =
  'https://huggingface.co/vimalnakrani/unlimited-ocr-gguf/resolve/45cd66ec6b46a7c4de49f376084ecec2b8d3c59a'

const UNLIMITED_OCR_MODEL = {
  perfLabel: 'unlimited-ocr',
  llmModel: {
    modelName: 'unlimited-ocr-Q4_K_M.gguf',
    downloadUrl: `${HF_BASE}/unlimited-ocr-Q4_K_M.gguf`
  },
  projModel: {
    modelName: 'mmproj-unlimited-ocr-F16.gguf',
    downloadUrl: `${HF_BASE}/mmproj-unlimited-ocr-F16.gguf`
  },
  // Under pure greedy the OCR decoder can degenerate past the context window:
  // predict bounds each run, repeat_penalty lets it stop naturally.
  extraConfig: { predict: '1024', repeat_penalty: '1.3' },
  ctxFor: () => '8192'
}

// Unlimited-OCR is prompt-sensitive: 'document parsing.' triggers full-page
// layout + table parsing; a generic "extract the text" prompt returns near-empty.
const CT_SCAN_CASE = {
  name: 'ct-scan',
  imageFile: 'ct-scan-report.png',
  prompt: 'document parsing.',
  keywords: ['tomography', 'chest', 'abdomen', 'gallbladder', 'pancreas'],
  minKeywords: 2
}

// Mobile runs it in the weekly vlmPerfUnlimitedOcr group only, to keep on-pr
// Device Farm time short.
test(
  'Unlimited-OCR parses a document image and records perf [ct-scan]',
  { timeout: 1_800_000 },
  async (t) => {
    await runVlmImagePerf(t, UNLIMITED_OCR_MODEL, CT_SCAN_CASE)
  }
)

setImmediate(() => {
  setTimeout(() => {}, 500)
})
