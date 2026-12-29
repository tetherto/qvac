// The perf app's catalog: rounds of the same workloads, run in order in one app session. Round 0 is a warm-up the
// report drops.
export const ROUNDS = 13

export const tests = Array.from({ length: ROUNDS }, (_, i) => ({
  testId: `perf-round-${String(i).padStart(2, '0')}`,
  params: { round: i },
  expectation: { validation: 'type', expectedType: 'object' },
  metadata: { category: 'perf', estimatedDurationMs: 600000 }
}))

export default tests
