import type { Step, TestDefinition } from '@qvac/test-suite'

/** Reads readiness and asserts one field of the flattened view the step bindings return. */
const expectReadiness = (
  params: Record<string, unknown>,
  checks: Record<string, string[]>,
  as: string
): Step[] => [
  { call: { method: 'getReadiness', params, as } },
  ...Object.entries(checks).flatMap(([field, values]): Step[] => [
    { project: { from: `$${as}`, path: field, as: `${as}_${field}` } },
    { assert: { on: `$${as}_${field}`, named: 'valueIn', with: { values } } }
  ])
]

const createReadinessTest = (
  testId: string,
  steps: Step[],
  options: { dependency: string; estimatedDurationMs: number; finally?: Step[]; suites?: string[] }
): TestDefinition => ({
  testId,
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  ...(options.suites && { suites: options.suites }),
  steps,
  ...(options.finally && { finally: options.finally }),
  metadata: {
    category: 'readiness',
    dependency: options.dependency,
    estimatedDurationMs: options.estimatedDurationMs
  }
})

/** A loaded model makes it and the contract its plugin provides ready. */
export const readinessModelReady = createReadinessTest(
  'readiness-model-ready',
  [
    { useModel: { deps: ['llm'], as: 'model' } },
    ...expectReadiness(
      { capability: 'completion', modelId: '$model' },
      { runtimeState: ['active'], capabilityState: ['ready'], modelState: ['ready'] },
      'ready'
    )
  ],
  { dependency: 'llm', estimatedDurationMs: 60000, suites: ['smoke'] }
)

/** A suspended runtime runs no work, so no contract is ready while the model stays loaded. */
export const readinessSuspendedNotReady = createReadinessTest(
  'readiness-suspended-not-ready',
  [
    { useModel: { deps: ['llm'], as: 'model' } },
    { call: { method: 'suspend' } },
    ...expectReadiness(
      { capability: 'completion', modelId: '$model' },
      { runtimeState: ['suspended'], capabilityState: ['registered'], modelState: ['ready'] },
      'suspended'
    ),
    { call: { method: 'resume' } },
    ...expectReadiness(
      { capability: 'completion', modelId: '$model' },
      { runtimeState: ['active'], capabilityState: ['ready'] },
      'resumed'
    )
  ],
  {
    dependency: 'llm',
    estimatedDurationMs: 60000,
    finally: [{ call: { method: 'resume' } }]
  }
)

/** A load that fails is reported as a failed model with the reason, not as nothing. */
export const readinessLoadFailure = createReadinessTest(
  'readiness-load-failure',
  [
    { modelSource: { dep: 'llm', as: 'src' } },
    {
      callError: {
        method: 'loadModel',
        params: {
          modelSrc: '/nonexistent/qvac-readiness-missing-model.gguf',
          modelType: '$src.modelType'
        },
        as: 'err'
      }
    },
    ...expectReadiness({}, { latestFailureReason: ['load-failed'] }, 'failed')
  ],
  { dependency: 'none', estimatedDurationMs: 10000 }
)

export const readinessTests = [
  readinessModelReady,
  readinessSuspendedNotReady,
  readinessLoadFailure
] as const
