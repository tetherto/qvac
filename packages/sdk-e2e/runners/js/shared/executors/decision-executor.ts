import { decide, getLoadedModelInfo, RequestValidationFailedError } from '@qvac/sdk'
import { ValidationHelpers, type TestResult, type Expectation } from '@qvac/test-suite'
import { AbstractModelExecutor } from './abstract-model-executor.js'
import {
  decisionTests,
  type DecisionSingleParams,
  type DecisionBatchParams,
  type DecisionInvalidRequestParams
} from '../../../../catalog/decision-tests.js'

export class DecisionExecutor extends AbstractModelExecutor<typeof decisionTests> {
  pattern = /^decision-/
  protected handlers = {
    'decision-ticket': this.ticket.bind(this),
    'decision-ticket-laya': this.ticketLaya.bind(this),
    'decision-concurrent-queued': this.concurrent.bind(this),
    'decision-structured-batch': this.batch.bind(this),
    'decision-structured-batch-parity': this.batchParity.bind(this),
    'decision-invalid-request': this.invalidRequest.bind(this),
    'decision-image': this.image.bind(this),
    'decision-image-batch': this.imageBatch.bind(this),
    'decision-image-too-large': this.imageTooLarge.bind(this)
  }

  async ticketLaya(params: DecisionSingleParams, expectation: Expectation): Promise<TestResult> {
    return this.ticket(params, expectation, 'decision-laya')
  }

  async ticket(
    params: DecisionSingleParams,
    expectation: Expectation,
    dependency = 'decision'
  ): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded(dependency)
    const reference = [await decide({ ...params, modelId })]
    const results = [await decide({ ...params, modelId })]
    return ValidationHelpers.validate({ results, reference }, expectation)
  }

  async concurrent(params: DecisionBatchParams, expectation: Expectation): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('decision')
    const { states, ...request } = params
    const reference = []
    for (const state of states) reference.push(await decide({ ...request, modelId, state }))
    const results = await Promise.all(states.map((state) => decide({ ...request, modelId, state })))
    return ValidationHelpers.validate({ results, reference }, expectation)
  }

  async batchParity(params: DecisionBatchParams, expectation: Expectation): Promise<TestResult> {
    return this.batch(params, expectation, 'decision-parity')
  }

  async batch(
    params: DecisionBatchParams,
    expectation: Expectation,
    dependency = 'decision'
  ): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded(dependency)
    const { states, ...request } = params
    const reference = []
    for (const state of states) reference.push(await decide({ ...request, modelId, state }))
    const results = await decide({ ...params, modelId })
    return ValidationHelpers.validate({ results, reference }, expectation)
  }

  async invalidRequest(
    params: DecisionInvalidRequestParams,
    expectation: Expectation
  ): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('decision')
    const reference = [await decide({ ...params.recovery, modelId })]
    await expectRejected(
      decide({ ...params.invalid, modelId }),
      'A request the model rejects did not produce a validation error'
    )
    const results = [await decide({ ...params.recovery, modelId })]
    return ValidationHelpers.validate({ results, reference }, expectation)
  }

  async image(params: DecisionSingleParams, expectation: Expectation): Promise<TestResult> {
    const { modelId, images } = await this.loadImageModel()
    const { files: _files, ...text } = params
    const textOnly = [await decide({ ...text, modelId })]
    const results = [await decide({ ...params, modelId })]
    return ValidationHelpers.validate({ images, results, textOnly }, expectation)
  }

  async imageBatch(params: DecisionBatchParams, expectation: Expectation): Promise<TestResult> {
    const { modelId, images } = await this.loadImageModel()
    const { files: _files, ...text } = params
    const textOnly = await decide({ ...text, modelId })
    const results = await decide({ ...params, modelId })
    return ValidationHelpers.validate({ images, results, textOnly }, expectation)
  }

  async imageTooLarge(
    params: DecisionInvalidRequestParams,
    expectation: Expectation
  ): Promise<TestResult> {
    const { modelId } = await this.loadImageModel()
    await expectRejected(
      decide({ ...params.invalid, modelId }),
      'An image over the size limit did not produce a validation error'
    )
    // The model still answers after the rejection.
    return this.image(params.recovery, expectation)
  }

  private async loadImageModel(): Promise<{ modelId: string; images: boolean | undefined }> {
    const modelId = await this.resources.ensureLoaded('decision-image')
    const info = await getLoadedModelInfo({ modelId })
    return { modelId, images: info.decision?.images }
  }
}

async function expectRejected(request: Promise<unknown>, message: string): Promise<void> {
  try {
    await request
  } catch (error) {
    // The worker's rejection crosses RPC with the validation error's name.
    if (
      error instanceof RequestValidationFailedError ||
      (error as { name?: unknown }).name === 'REQUEST_VALIDATION_FAILED'
    ) {
      return
    }
    throw error
  }
  throw new Error(message)
}
