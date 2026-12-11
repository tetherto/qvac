import type { Step, TestDefinition } from '@qvac/test-suite'

// A single-file LFS GGUF on the Hub, with the SHA-256 the Hub reports for it.
const HUB_URL =
  'https://huggingface.co/qvac/VisionPsy-Nano-460M-Flash-GGUFs/resolve/main/mmproj-visionpsy-nano-460m-flash-q8.gguf'
const HUB_SHA = 'bbb0691873a4e638f6928898b3c3be9a4730bd4ced301197726a4fcb549695d0'
const WRONG_SHA = '0'.repeat(64)

/** Runs one call that must fail, and checks its message names every term. */
const failsNaming = (method: string, params: Record<string, unknown>, terms: string[]): Step[] => [
  { callError: { method, params, as: 'err' } },
  { project: { from: '$err', path: 'message', as: 'message' } },
  { assert: { on: '$message', use: 'expectation' } },
  { assert: { on: '$message', named: 'containsAll', with: { terms } } }
]

export const checksumHttpDownloadMatch: TestDefinition = {
  testId: 'checksum-http-download-match',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  steps: [
    {
      call: {
        method: 'downloadAsset',
        params: { assetSrc: { src: HUB_URL, sha256Checksum: HUB_SHA } },
        as: 'downloaded'
      }
    },
    { project: { from: '$downloaded', path: 'path', as: 'path' } },
    { assert: { on: '$path', use: 'expectation' } },
    { assert: { on: '$path', named: 'nonEmptyText' } }
  ],
  metadata: { category: 'checksum', dependency: 'none', estimatedDurationMs: 180000 }
}

export const checksumHttpLoadMismatch: TestDefinition = {
  testId: 'checksum-http-load-mismatch',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'Checksum validation failed' },
  steps: failsNaming(
    'loadModel',
    {
      modelSrc: { src: HUB_URL, sha256Checksum: WRONG_SHA },
      modelType: 'llamacpp-completion'
    },
    [`expected ${WRONG_SHA}`, `got ${HUB_SHA}`]
  ),
  metadata: { category: 'checksum', dependency: 'none', estimatedDurationMs: 180000 }
}

export const checksumHttpDownloadMismatch: TestDefinition = {
  testId: 'checksum-http-download-mismatch',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'Checksum validation failed' },
  steps: failsNaming('downloadAsset', { assetSrc: { src: HUB_URL, sha256Checksum: WRONG_SHA } }, [
    `expected ${WRONG_SHA}`,
    `got ${HUB_SHA}`
  ]),
  metadata: { category: 'checksum', dependency: 'none', estimatedDurationMs: 180000 }
}

// The catalog's own hash is checked before any download, so these need no model on disk.
export const checksumCatalogLoadConflict: TestDefinition = {
  testId: 'checksum-catalog-load-conflict',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'but the catalog lists' },
  steps: [
    { modelSource: { dep: 'llm', as: 'src' } },
    ...failsNaming(
      'loadModel',
      {
        modelSrc: { src: '$src.modelSrc.src', sha256Checksum: WRONG_SHA },
        modelType: '$src.modelType'
      },
      [WRONG_SHA]
    )
  ],
  metadata: { category: 'checksum', dependency: 'none', estimatedDurationMs: 10000 }
}

export const checksumCatalogDownloadConflict: TestDefinition = {
  testId: 'checksum-catalog-download-conflict',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'but the catalog lists' },
  steps: [
    { modelSource: { dep: 'llm', as: 'src' } },
    ...failsNaming(
      'downloadAsset',
      { assetSrc: { src: '$src.modelSrc.src', sha256Checksum: WRONG_SHA } },
      [WRONG_SHA]
    )
  ],
  metadata: { category: 'checksum', dependency: 'none', estimatedDurationMs: 10000 }
}

export const checksumMalformed: TestDefinition = {
  testId: 'checksum-malformed',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'must be 64 hex characters' },
  steps: failsNaming(
    'loadModel',
    {
      modelSrc: { src: HUB_URL, sha256Checksum: 'abc' },
      modelType: 'llamacpp-completion'
    },
    ['"abc"']
  ),
  metadata: { category: 'checksum', dependency: 'none', estimatedDurationMs: 10000 }
}

export const checksumTests = [
  checksumHttpDownloadMatch,
  checksumHttpLoadMismatch,
  checksumHttpDownloadMismatch,
  checksumCatalogLoadConflict,
  checksumCatalogDownloadConflict,
  checksumMalformed
]
