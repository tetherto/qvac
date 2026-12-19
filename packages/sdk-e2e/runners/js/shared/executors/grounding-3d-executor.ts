import { ground3D, type Ground3DClientParams } from '@qvac/sdk'
import { ValidationHelpers, type Expectation, type TestResult } from '@qvac/test-suite'
import type { grounding3DTests } from '../../../../catalog/grounding-3d-tests.js'
import type { ResourceManager } from '../resource-manager.js'
import { AbstractModelExecutor } from './abstract-model-executor.js'

const intrinsics = [600, 0, 306, 0, 600, 204, 0, 0, 1]

export class Grounding3DExecutor extends AbstractModelExecutor<typeof grounding3DTests> {
  pattern = /^grounding-3d-/
  protected handlers = {
    'grounding-3d-elephant': this.detect.bind(this, {
      query: { kind: 'category', text: 'elephant' }
    }),
    'grounding-3d-referring': this.detect.bind(this, {
      query: { kind: 'referring', text: 'the elephant in the middle' },
      intrinsics,
      topK: 1,
      scoreThreshold: 0
    }),
    'grounding-3d-visual': this.detect.bind(this, {
      query: {
        kind: 'visual',
        units: 'pixel',
        prompts: [
          { type: 'point', x: 306, y: 204 },
          { type: 'box', left: 139, top: 27, right: 478, bottom: 392 }
        ]
      },
      intrinsics
    }),
    'grounding-3d-blank-phrase': this.blank.bind(this)
  }

  constructor(
    resources: ResourceManager,
    private readonly readImage: () => Promise<Uint8Array<ArrayBuffer>>
  ) {
    super(resources)
  }

  private async detect(
    options: Omit<Ground3DClientParams, 'modelId' | 'image'>,
    _params: unknown,
    expectation: Expectation
  ): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('grounding-3d')
    const result = await ground3D({ ...options, modelId, image: await this.readImage() })
    if (result.width !== 612 || result.height !== 408)
      return { passed: false, output: 'Wrong elephant image size' }
    if (
      options.intrinsics
        ? result.intrinsicsSource !== 'input' ||
          intrinsics.some((v, i) => Math.abs(result.intrinsics[i]! - v) > 0.001)
        : result.intrinsicsSource !== 'predicted' ||
          result.intrinsics[0]! <= 0 ||
          result.intrinsics[4]! <= 0
    ) {
      return { passed: false, output: 'Unexpected camera matrix or source' }
    }
    const visual = options.query.kind === 'visual'
    for (const [index, d] of result.detections.entries()) {
      if (d.promptIndex !== (visual ? index : undefined))
        return { passed: false, output: 'Wrong prompt order' }
      const [left, top, right, bottom] = d.box2d
      if (!(
        left! < 306 &&
        top! < 204 &&
        right! > 306 &&
        bottom! > 204 &&
        d.center &&
        d.center[2]! > 0 &&
        d.dimensions?.every((v) => v > 0)
      )) {
        return {
          passed: false,
          output: 'Expected a box covering the elephant with positive depth and dimensions'
        }
      }
    }
    return ValidationHelpers.validate(
      options.query.kind === 'category' ? result.detections[0]?.score : result.detections.length,
      expectation
    )
  }

  private async blank(_params: unknown, expectation: Expectation): Promise<TestResult> {
    try {
      await ground3D({
        modelId: 'unused',
        image: await this.readImage(),
        query: { kind: 'referring', text: ' ' }
      })
      return { passed: false, output: 'Accepted a blank referring phrase' }
    } catch (error) {
      return ValidationHelpers.validate(
        error instanceof Error ? error.message : String(error),
        expectation
      )
    }
  }
}
