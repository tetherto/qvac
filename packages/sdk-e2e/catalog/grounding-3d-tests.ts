import type { TestDefinition } from '@qvac/test-suite'

const metadata = {
  category: 'grounding-3d',
  dependency: 'grounding-3d',
  estimatedDurationMs: 30000
}

export const grounding3DTests: TestDefinition[] = [
  {
    testId: 'grounding-3d-elephant',
    params: {},
    expectation: { validation: 'numeric-range', min: 0.35, max: 1 },
    metadata
  },
  {
    testId: 'grounding-3d-referring',
    params: {},
    expectation: { validation: 'numeric-range', min: 1, max: 1 },
    metadata
  },
  {
    testId: 'grounding-3d-visual',
    params: {},
    expectation: { validation: 'numeric-range', min: 2, max: 2 },
    metadata
  },
  {
    testId: 'grounding-3d-blank-phrase',
    params: {},
    expectation: { validation: 'throws-error', errorContains: 'Referring text cannot be blank' },
    metadata: { ...metadata, dependency: 'none' }
  }
]
