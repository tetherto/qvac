import type { Step, TestDefinition } from '@qvac/test-suite'

// Seeding at a dedicated address needs no registry and no model: a bundled file
// stands in for a model an app made itself.
const SEEDED_FILE = 'elephant.jpg'
const ADDRESS = { name: 'e2e-seeding' }

const seedBundledFile: Step[] = [
  { asset: { kind: 'image', file: SEEDED_FILE, form: 'path', as: 'file' } },
  { call: { method: 'seedModel', params: { modelSrc: '$file', address: ADDRESS }, as: 'seeded' } }
]

/** Runs one call that must fail; the expectation matches the error message. */
const fails = (method: string, params: Record<string, unknown>): Step[] => [
  { callError: { method, params, as: 'err' } },
  { project: { from: '$err', path: 'message', as: 'message' } },
  { assert: { on: '$message', use: 'expectation' } }
]

export const seedingDedicatedAddress: TestDefinition = {
  testId: 'seeding-dedicated-address',
  params: {},
  // The source another device loads: the address's key and the file's name.
  expectation: { validation: 'regex', pattern: '^pear://[0-9a-f]{64}/elephant\\.jpg$' },
  steps: [
    ...seedBundledFile,
    { project: { from: '$seeded', path: 'modelSrc.src', as: 'src' } },
    { assert: { on: '$src', use: 'expectation' } },
    { project: { from: '$seeded', path: 'modelSrc.sha256Checksum', as: 'checksum' } },
    { assert: { on: '$checksum', named: 'nonEmptyText' } },
    { call: { method: 'stopSeeding', params: { address: ADDRESS }, as: 'stopped' } }
  ],
  metadata: { category: 'seeding', dependency: 'none', estimatedDurationMs: 20000 }
}

export const seedingStatusListsSeededModel: TestDefinition = {
  testId: 'seeding-status-lists-seeded-model',
  params: {},
  // One phrase: on its own, 'seeding' also matches the address name.
  expectation: { validation: 'contains-all', contains: [`dedicated ${ADDRESS.name} seeding`] },
  steps: [
    ...seedBundledFile,
    { call: { method: 'getSeedingStatus', params: {}, as: 'status' } },
    { project: { from: '$status', path: 'summary', as: 'summary' } },
    { assert: { on: '$summary', use: 'expectation' } },
    { call: { method: 'stopSeeding', params: { address: ADDRESS }, as: 'stopped' } }
  ],
  metadata: { category: 'seeding', dependency: 'none', estimatedDurationMs: 20000 }
}

export const seedingStopReportsWhatStopped: TestDefinition = {
  testId: 'seeding-stop-reports-what-stopped',
  params: {},
  expectation: { validation: 'numeric-range', min: 1, max: 1 },
  steps: [
    ...seedBundledFile,
    { call: { method: 'stopSeeding', params: { address: ADDRESS }, as: 'stopped' } },
    { project: { from: '$stopped', path: 'stopped', as: 'count' } },
    { assert: { on: '$count', use: 'expectation' } }
  ],
  metadata: { category: 'seeding', dependency: 'none', estimatedDurationMs: 20000 }
}

// Stopping what was never seeded is not an error: nothing stops.
export const seedingStopNothing: TestDefinition = {
  testId: 'seeding-stop-nothing',
  params: {},
  expectation: { validation: 'numeric-range', min: 0, max: 0 },
  steps: [
    {
      call: {
        method: 'stopSeeding',
        params: { address: { name: 'e2e-never-seeded' } },
        as: 'stopped'
      }
    },
    { project: { from: '$stopped', path: 'stopped', as: 'count' } },
    { assert: { on: '$count', use: 'expectation' } }
  ],
  metadata: { category: 'seeding', dependency: 'none', estimatedDurationMs: 5000 }
}

// A dedicated address serves one file; refused before anything is downloaded.
export const seedingSplitModelRefused: TestDefinition = {
  testId: 'seeding-split-model-refused',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'cannot be seeded' },
  steps: fails('seedModel', {
    modelSrc: 'https://example.com/models/model-00001-of-00002.gguf',
    address: ADDRESS
  }),
  metadata: { category: 'seeding', dependency: 'none', estimatedDurationMs: 5000 }
}

export const seedingSeedOptionRemovedFromDownload: TestDefinition = {
  testId: 'seeding-seed-option-removed-download',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'Call seedModel()' },
  steps: fails('downloadAsset', { assetSrc: 'https://example.com/models/model.gguf', seed: true }),
  metadata: { category: 'seeding', dependency: 'none', estimatedDurationMs: 5000 }
}

export const seedingSeedOptionRemovedFromLoad: TestDefinition = {
  testId: 'seeding-seed-option-removed-load',
  params: {},
  expectation: { validation: 'throws-error', errorContains: 'Call seedModel()' },
  steps: fails('loadModel', {
    modelSrc: 'https://example.com/models/model.gguf',
    modelType: 'llamacpp-completion',
    seed: false
  }),
  metadata: { category: 'seeding', dependency: 'none', estimatedDurationMs: 5000 }
}

export const seedingTests = [
  seedingDedicatedAddress,
  seedingStatusListsSeededModel,
  seedingStopReportsWhatStopped,
  seedingStopNothing,
  seedingSplitModelRefused,
  seedingSeedOptionRemovedFromDownload,
  seedingSeedOptionRemovedFromLoad
]
