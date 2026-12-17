// The build-time commands of `@qvac/sdk/commands` for an app that starts a second Bare worker
// beside the SDK worker. Imperative: the bodies bundle a worker, read bundles and folders on
// disk and start a process, which the step vocabulary cannot say.
import type { TestDefinition } from '@qvac/test-suite'

const metadata = { category: 'packaging', dependency: 'none', estimatedDurationMs: 60_000 } as const

export const nativePackagingSecondWorker: TestDefinition = {
  testId: 'native-packaging-second-worker',
  params: {},
  expectation: {
    validation: 'contains-all',
    contains: ['"conflicts":0', '"sharedFabric":true', '"issues":0', '"loadBackends"']
  },
  suites: ['imperative', 'packaging'],
  metadata
}

export const nativePackagingCapabilityLookup: TestDefinition = {
  testId: 'native-packaging-capability-lookup',
  params: { capabilityIds: ['transcription'] },
  expectation: {
    validation: 'contains-all',
    contains: [
      '@qvac/sdk/whispercpp-transcription/plugin',
      '@qvac/sdk/parakeet-transcription/plugin',
      '@qvac/sdk/moss-transcribe/plugin'
    ]
  },
  suites: ['imperative', 'packaging'],
  metadata: { ...metadata, estimatedDurationMs: 5_000 }
}

export const nativePackagingBackendRejected: TestDefinition = {
  testId: 'native-packaging-backend-rejected',
  params: { backends: ['not-a-backend'] },
  expectation: {
    validation: 'throws-error',
    errorContains: 'The backend selection cannot be applied'
  },
  suites: ['imperative', 'packaging'],
  metadata: { ...metadata, estimatedDurationMs: 15_000 }
}

export const nativePackagingTests = [
  nativePackagingSecondWorker,
  nativePackagingCapabilityLookup,
  nativePackagingBackendRejected
] as const
