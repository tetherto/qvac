// What a client reports when its worker process ends without warning, and that its model, session
// and readiness watch continue on the worker that replaces it. Imperative: the body ends the worker
// process, which only a client that runs its worker in another process can do.
import type { TestDefinition } from '@qvac/test-suite'

const createWorkerCrashTest = (
  testId: string,
  signal: string,
  exitReason: string
): TestDefinition => ({
  testId,
  params: {
    signal,
    exitReason,
    prompt: 'Say APPLE. Reply with only the word APPLE and nothing else.',
    expectedAnswerContains: 'APPLE',
    generationParams: { temperature: 0, seed: 42 }
  },
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['imperative'],
  metadata: {
    category: 'lifecycle',
    dependency: 'llm',
    estimatedDurationMs: 60000
  }
})

/** A fault in native code ends the worker process with SIGSEGV. */
export const workerCrashNativeFault = createWorkerCrashTest(
  'worker-crash-native-fault',
  'SIGSEGV',
  'crashed'
)

/**
 * An operating system that is out of memory ends the worker process with SIGKILL. So can anything
 * else, so the exit names no cause.
 */
export const workerCrashMemoryKill = createWorkerCrashTest(
  'worker-crash-memory-kill',
  'SIGKILL',
  'unknown'
)

export const workerCrashTests = [workerCrashNativeFault, workerCrashMemoryKill] as const
