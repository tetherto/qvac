import { segmentImage } from '@qvac/sdk'
import { ValidationHelpers, type Expectation, type TestResult } from '@qvac/test-suite'
import type { instanceSegmentationTests } from '../../../../catalog/instance-segmentation-tests.js'
import type { ResourceManager } from '../resource-manager.js'
import { AbstractModelExecutor } from './abstract-model-executor.js'

export class InstanceSegmentationExecutor extends AbstractModelExecutor<
  typeof instanceSegmentationTests
> {
  pattern = /^instance-segmentation-/
  protected handlers = {
    'instance-segmentation-elephant': this.elephant.bind(this),
    'instance-segmentation-high-threshold': this.highThreshold.bind(this),
    'instance-segmentation-invalid-image': this.invalidImage.bind(this),
    'instance-segmentation-default-backend': this.defaultBackend.bind(this)
  }

  constructor(
    resources: ResourceManager,
    private readonly readImage: (file: string) => Promise<Uint8Array<ArrayBuffer>>,
    private readonly expectGpu = false
  ) {
    super(resources)
  }

  private async segment(scoreThreshold: number, dependency = 'instance-segmentation') {
    const modelId = await this.resources.ensureLoaded(dependency)
    const image = await this.readImage('elephant.jpg')
    return segmentImage({ modelId, image, scoreThreshold })
  }

  private async defaultBackend(
    { scoreThreshold }: { scoreThreshold: number },
    expectation: Expectation
  ): Promise<TestResult> {
    const { instances, stats } = await this.segment(scoreThreshold, 'instance-segmentation-auto')
    if (!instances.some((instance) => instance.classId === 20)) {
      return { passed: false, output: 'The default backend missed the elephant' }
    }
    if (this.expectGpu && stats?.backendId === 0) {
      return { passed: false, output: 'RTMDet selected CPU on a GPU runner' }
    }
    return ValidationHelpers.validate(stats?.backendId, expectation)
  }

  private async elephant(
    { scoreThreshold }: { scoreThreshold: number },
    expectation: Expectation
  ): Promise<TestResult> {
    const { width, height, instances } = await this.segment(scoreThreshold)
    if (width !== 612 || height !== 408) {
      return { passed: false, output: `Expected 612x408, got ${width}x${height}` }
    }
    const [instance] = instances
    if (instances.length !== 1 || instance?.classId !== 20) {
      return {
        passed: false,
        output: `Expected one elephant, got classes [${instances.map((i) => i.classId)}]`
      }
    }
    const { box, mask, score } = instance
    const expected = [139, 27, 478, 392]
    if (
      !(box instanceof Float32Array) ||
      box.length !== 4 ||
      !box.every((v, i) => Math.abs(v - expected[i]!) <= 3)
    ) {
      return { passed: false, output: `Unexpected elephant box: ${box}` }
    }
    if (!(mask instanceof Uint8Array) || mask.length !== Math.ceil((width * height) / 8)) {
      return {
        passed: false,
        output: `Expected a full-image packed mask, got ${mask.length} elements`
      }
    }
    // Sample the body, the gap between the legs and the background.
    const covered = (x: number, y: number) => {
      const pixel = y * width + x
      return (mask[pixel >> 3]! & (1 << (pixel & 7))) !== 0
    }
    if (!covered(306, 204) || covered(290, 320) || covered(0, 0)) {
      return { passed: false, output: 'The mask does not match the elephant silhouette' }
    }
    return ValidationHelpers.validate(score, expectation)
  }

  private async highThreshold(
    { scoreThreshold }: { scoreThreshold: number },
    expectation: Expectation
  ) {
    const { instances } = await this.segment(scoreThreshold)
    return ValidationHelpers.validate(instances.length, expectation)
  }

  private async invalidImage(_params: unknown, expectation: Expectation): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('instance-segmentation')
    try {
      await segmentImage({ modelId, image: Uint8Array.of(0, 1, 2, 3) })
      return { passed: false, output: 'RTMDet accepted invalid image bytes' }
    } catch (error) {
      return ValidationHelpers.validate(
        error instanceof Error ? error.message : String(error),
        expectation
      )
    }
  }
}
