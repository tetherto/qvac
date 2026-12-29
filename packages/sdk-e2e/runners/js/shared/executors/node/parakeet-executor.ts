import { transcribe } from '@qvac/sdk'
import * as path from 'node:path'
import { ValidationHelpers, type TestResult, type Expectation } from '@qvac/test-suite'
import { AbstractModelExecutor } from '../abstract-model-executor.js'
import { parakeetTests } from '../../../../../catalog/parakeet-tests.js'
import { validateParakeetSegments } from '../../transcription-segments.js'

export class ParakeetExecutor extends AbstractModelExecutor<typeof parakeetTests> {
  pattern = /^parakeet-/

  protected handlers = Object.fromEntries(
    parakeetTests.map((test) => [
      test.testId,
      (params: unknown, expectation: unknown) => this.runTest(test.testId, params, expectation)
    ])
  ) as never

  async runTest(testId: string, params: unknown, expectation: unknown): Promise<TestResult> {
    const p = params as { audioFileName: string; metadata?: boolean }
    const exp = expectation as Expectation

    const resourceKey = this.resolveResource(testId)
    const modelId = await this.resources.ensureLoaded(resourceKey)

    const audioPath = path.resolve(process.cwd(), 'assets/audio', p.audioFileName)

    try {
      if (p.metadata === true) {
        const segments = await transcribe({ modelId, audioChunk: audioPath, metadata: true })
        return validateParakeetSegments(segments)
      }

      const operation = transcribe({ modelId, audioChunk: audioPath })
      const text = await operation
      const trimmedText = text.trim()

      // The full TranscribePsy EU and TranscribePsy 2 constants stage their Core
      // ML bundles on macOS.
      if (
        testId.startsWith('parakeet-transcribepsy-eu-coreml-') ||
        testId.startsWith('parakeet-transcribepsy2-coreml-')
      ) {
        const stats = await operation.stats
        if (stats?.encoderUsedCoreml !== 1) {
          return {
            passed: false,
            output: `Expected Core ML encoder use during batch transcription, got ${JSON.stringify(stats)}`
          }
        }
      }

      if (exp.validation === 'throws-error') {
        return { passed: false, output: 'Expected error but transcription succeeded' }
      }
      return ValidationHelpers.validate(trimmedText, exp)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      if (exp.validation === 'throws-error') {
        return ValidationHelpers.validate(errorMsg, exp)
      }
      return { passed: false, output: `Parakeet transcription failed: ${errorMsg}` }
    }
  }

  private resolveResource(testId: string): string {
    if (testId.startsWith('parakeet-indic-conformer-')) return 'parakeet-indic-conformer'
    if (testId.startsWith('parakeet-ctc-')) return 'parakeet-ctc'
    if (testId.startsWith('parakeet-unified-')) return 'parakeet-unified'
    if (testId.startsWith('parakeet-sortformer-')) return 'parakeet-sortformer'
    if (testId.startsWith('parakeet-transcribepsy-coreml-')) return 'parakeet-transcribepsy-coreml'
    if (testId === 'parakeet-transcribepsy-windowed') return 'parakeet-transcribepsy-windowed'
    if (testId === 'parakeet-transcribepsy-eu-en-wav') return 'parakeet-transcribepsy-eu-en'
    if (testId.startsWith('parakeet-transcribepsy-eu-')) return 'parakeet-transcribepsy-eu'
    if (testId.startsWith('parakeet-transcribepsy-')) return 'parakeet-transcribepsy'
    if (testId.startsWith('parakeet-transcribepsy2-0-6b-')) return 'parakeet-transcribepsy2-0-6b'
    if (testId.startsWith('parakeet-transcribepsy2-')) return 'parakeet-transcribepsy2'
    return 'parakeet-tdt'
  }
}
