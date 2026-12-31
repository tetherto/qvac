import type { TestDefinition } from '@qvac/test-suite'

const SKIP_MOBILE = {
  reason: 'Bare worker process lifecycle is desktop-only (mobile uses in-process Worklet)',
  platforms: ['mobile-ios', 'mobile-android']
}

const createNoLingeringBareTest = (
  testId: string,
  dependency: string = 'none',
  estimatedDurationMs: number = 90000
): TestDefinition => ({
  testId,
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  // Spawns and terminates standalone Bare workers and inspects the process table afterwards. A body
  // like this cannot become data, and it is exactly where language runtimes differ — so each client
  // writes its own.
  suites: ['imperative'],
  metadata: {
    category: 'lifecycle',
    dependency,
    estimatedDurationMs
  },
  skip: SKIP_MOBILE
})

export const noLingeringBareSigterm = createNoLingeringBareTest('no-lingering-bare-sigterm')

export const noLingeringBareClose = createNoLingeringBareTest('no-lingering-bare-close')

export const noLingeringBareIpcDisconnect = createNoLingeringBareTest(
  'no-lingering-bare-ipc-disconnect'
)

/** The consumer is killed while its worker has a model loaded. */
export const noLingeringBareModelLoaded = createNoLingeringBareTest(
  'no-lingering-bare-model-loaded',
  'llm'
)

export const noLingeringBareTests = [
  noLingeringBareSigterm,
  noLingeringBareClose,
  noLingeringBareIpcDisconnect,
  noLingeringBareModelLoaded
] as const
