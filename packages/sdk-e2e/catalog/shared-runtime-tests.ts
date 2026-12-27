// One runtime used by other processes: the owner mints a session token per caller, and each
// caller process connects with `connectSession` and runs as the session its token selected.
// Imperative: the body starts caller processes and reads what each one reports, which the step
// vocabulary cannot say, and how a client starts another process is its own.
import type { TestDefinition } from '@qvac/test-suite'

export const sharedRuntimeTwoCallers: TestDefinition = {
  testId: 'shared-runtime-two-callers',
  params: {
    prompt: 'Say APPLE. Reply with only the word APPLE and nothing else.',
    expectedAnswerContains: 'APPLE'
  },
  expectation: { validation: 'function', fn: () => true },
  suites: ['imperative'],
  metadata: {
    category: 'session',
    dependency: 'llm',
    estimatedDurationMs: 60000
  }
}

// The owner's runtime ends while a caller is connected, and the owner's next call starts a
// replacement. The caller's session ends, and it reaches the replacement only with a descriptor
// minted on it.
export const sharedRuntimeReplaced: TestDefinition = {
  testId: 'shared-runtime-replaced',
  params: {},
  expectation: { validation: 'function', fn: () => true },
  suites: ['imperative'],
  metadata: {
    category: 'session',
    dependency: 'none',
    estimatedDurationMs: 30000
  }
}

export const sharedRuntimeTests = [sharedRuntimeTwoCallers, sharedRuntimeReplaced] as const
