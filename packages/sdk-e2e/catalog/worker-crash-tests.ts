// What a client reports when its worker process ends without warning, and that its next call
// starts a replacement. Imperative: the body ends the worker process of the consumer, which only
// a client that runs its worker as a child process can do.
import type { TestDefinition } from '@qvac/test-suite'

const SKIP_MOBILE = {
  reason: 'The worker is a worklet in the app process on mobile: ending it ends the consumer',
  platforms: ['mobile-ios', 'mobile-android']
}

const createWorkerCrashTest = (testId: string, signal: string): TestDefinition => ({
  testId,
  params: { signal },
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['imperative'],
  metadata: {
    category: 'lifecycle',
    dependency: 'none',
    estimatedDurationMs: 30000
  },
  skip: SKIP_MOBILE
})

/** A fault in native code ends the worker process with SIGSEGV. */
export const workerCrashNativeFault = createWorkerCrashTest('worker-crash-native-fault', 'SIGSEGV')

/** An operating system that is out of memory ends the worker process with SIGKILL. */
export const workerCrashMemoryKill = createWorkerCrashTest('worker-crash-memory-kill', 'SIGKILL')

export const workerCrashTests = [workerCrashNativeFault, workerCrashMemoryKill] as const
