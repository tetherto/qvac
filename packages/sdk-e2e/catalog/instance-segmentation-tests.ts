import type { TestDefinition } from '@qvac/test-suite'

const metadata = {
  category: 'instance-segmentation',
  dependency: 'instance-segmentation',
  estimatedDurationMs: 15000
}

export const instanceSegmentationTests: TestDefinition[] = [
  {
    testId: 'instance-segmentation-elephant',
    params: { scoreThreshold: 0.5 },
    // RTMDet scores the elephant at 0.96 on CPU.
    expectation: { validation: 'numeric-range', min: 0.9, max: 0.99 },
    metadata
  },
  {
    testId: 'instance-segmentation-high-threshold',
    params: { scoreThreshold: 0.99 },
    expectation: { validation: 'numeric-range', min: 0, max: 0 },
    metadata
  },
  {
    testId: 'instance-segmentation-invalid-image',
    params: {},
    expectation: { validation: 'throws-error', errorContains: 'JPEG/PNG' },
    metadata
  },
  {
    testId: 'instance-segmentation-default-backend',
    params: { scoreThreshold: 0.5 },
    // RTMDet reports CPU 0, Metal 1, CUDA 2 or Vulkan 3.
    expectation: { validation: 'numeric-range', min: 0, max: 3 },
    metadata: { ...metadata, dependency: 'instance-segmentation-auto' }
  }
]
