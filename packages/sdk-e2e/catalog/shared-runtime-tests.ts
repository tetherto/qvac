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

export const sharedRuntimeTests = [sharedRuntimeTwoCallers] as const
