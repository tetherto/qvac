import { textToSpeech } from '@qvac/sdk'
import { ValidationHelpers, type TestResult, type Expectation } from '@qvac/test-suite'
import { AbstractModelExecutor } from './abstract-model-executor.js'
import {
  makeEnhancedTtsHandler,
  makeOutputSampleRateComparisonHandler
} from '../utils/tts-lavasr-helpers.js'
import {
  makeParlerEmotionComparisonHandler,
  makeParlerTtsHandler
} from '../utils/tts-parler-helpers.js'
import {
  makeCosyvoice3EmotionComparisonHandler,
  makeCosyvoice3TtsHandler
} from '../utils/tts-cosyvoice3-helpers.js'
import { makeAudio8TtsHandler } from '../utils/tts-audio8-helpers.js'
import { makeSupertonicAutoHandler } from '../utils/tts-supertonic-helpers.js'
import { ttsTests } from '../../../../catalog/tts-tests.js'

type TtsParams = { text: string; stream?: boolean; sentenceStream?: boolean }
type TtsResult = ReturnType<typeof textToSpeech>

export class TtsExecutor extends AbstractModelExecutor<typeof ttsTests> {
  pattern = /^tts-/

  protected handlers = Object.fromEntries(
    ttsTests.map((test) => {
      const params = test.params as TtsParams
      const dep = test.metadata?.dependency || 'tts-chatterbox'
      if (test.testId === 'tts-supertonic-auto-duplex-writes') {
        return [
          test.testId,
          makeSupertonicAutoHandler(() => this.resources.ensureLoaded(dep), ValidationHelpers)
        ]
      }
      if (test.testId === 'tts-supertonic-output-sample-rate') {
        return [test.testId, this.makeOutputSampleRateComparison()]
      }
      if (test.testId === 'tts-supertonic-enhanced') {
        return [test.testId, this.makeEnhanced(dep)]
      }
      if (test.testId === 'tts-parler-emotion-conditioning') {
        return [test.testId, this.makeParlerEmotionComparison(dep)]
      }
      if (test.testId.startsWith('tts-parler-')) {
        return [test.testId, this.makeParler(dep)]
      }
      if (test.testId === 'tts-cosyvoice3-emotion-conditioning') {
        return [test.testId, this.makeCosyvoice3EmotionComparison(dep)]
      }
      if (test.testId.startsWith('tts-cosyvoice3-')) {
        return [test.testId, this.makeCosyvoice3(dep)]
      }
      if (test.testId.startsWith('tts-audio8-')) {
        return [test.testId, this.makeAudio8(dep)]
      }
      if (params.stream && params.sentenceStream) {
        return [test.testId, this.makeSentenceStream(dep)]
      }
      if (params.stream) {
        return [test.testId, this.makeStreaming(dep)]
      }
      const isEmptyTest = !params.text || params.text.trim().length === 0
      return [test.testId, this.makeNonStreaming(dep, isEmptyTest)]
    })
  ) as never

  private makeEnhanced(dep: string) {
    return makeEnhancedTtsHandler<Expectation, TestResult>({
      dependency: dep,
      ensureLoaded: (dependency) => this.resources.ensureLoaded(dependency),
      validate: (output, expectation) => ValidationHelpers.validate(output, expectation)
    })
  }

  private makeOutputSampleRateComparison() {
    return makeOutputSampleRateComparisonHandler<Expectation, TestResult>({
      ensureLoaded: (dependency) => this.resources.ensureLoaded(dependency),
      validate: (output, expectation) => ValidationHelpers.validate(output, expectation)
    })
  }

  private makeParler(dep: string) {
    return makeParlerTtsHandler<Expectation, TestResult>({
      dependency: dep,
      ensureLoaded: (dependency) => this.resources.ensureLoaded(dependency),
      validate: (output, expectation) => ValidationHelpers.validate(output, expectation)
    })
  }

  private makeParlerEmotionComparison(dep: string) {
    return makeParlerEmotionComparisonHandler<Expectation, TestResult>({
      dependency: dep,
      ensureLoaded: (dependency) => this.resources.ensureLoaded(dependency),
      validate: (output, expectation) => ValidationHelpers.validate(output, expectation)
    })
  }

  private makeCosyvoice3(dep: string) {
    return makeCosyvoice3TtsHandler<Expectation, TestResult>({
      dependency: dep,
      ensureLoaded: (dependency) => this.resources.ensureLoaded(dependency),
      validate: (output, expectation) => ValidationHelpers.validate(output, expectation)
    })
  }

  private makeCosyvoice3EmotionComparison(dep: string) {
    return makeCosyvoice3EmotionComparisonHandler<Expectation, TestResult>({
      dependency: dep,
      ensureLoaded: (dependency) => this.resources.ensureLoaded(dependency),
      validate: (output, expectation) => ValidationHelpers.validate(output, expectation)
    })
  }

  private makeAudio8(dep: string) {
    return makeAudio8TtsHandler<Expectation, TestResult>({
      dependency: dep,
      ensureLoaded: (dependency) => this.resources.ensureLoaded(dependency),
      validate: (output, expectation) => ValidationHelpers.validate(output, expectation)
    })
  }

  private makeNonStreaming(dep: string, isEmptyTest: boolean) {
    return async (params: TtsParams, expectation: Expectation): Promise<TestResult> => {
      const modelId = await this.resources.ensureLoaded(dep)

      try {
        const result: TtsResult = textToSpeech({
          modelId,
          text: params.text,
          inputType: 'text',
          stream: false
        })

        const audioBuffer = await result.buffer
        const sampleCount = audioBuffer?.length ?? 0

        return ValidationHelpers.validate(
          isEmptyTest
            ? sampleCount === 0
              ? 'handled gracefully - empty buffer'
              : `generated ${sampleCount} samples`
            : `generated ${sampleCount} samples`,
          expectation
        )
      } catch (error) {
        if (isEmptyTest) {
          return ValidationHelpers.validate(`handled gracefully: ${error}`, expectation)
        }
        const errorMsg = error instanceof Error ? error.message : String(error)
        return { passed: false, output: `TTS error: ${errorMsg}` }
      }
    }
  }

  private makeSentenceStream(dep: string) {
    return async (params: TtsParams, expectation: Expectation): Promise<TestResult> => {
      const modelId = await this.resources.ensureLoaded(dep)

      try {
        const result: TtsResult = textToSpeech({
          modelId,
          text: params.text,
          inputType: 'text',
          stream: true,
          sentenceStream: true
        })

        if (!result.chunkUpdates) {
          return {
            passed: false,
            output: 'TTS sentence-stream did not return chunkUpdates iterator'
          }
        }

        let totalChunks = 0
        let totalSamples = 0
        for await (const chunk of result.chunkUpdates) {
          totalChunks++
          totalSamples += chunk.buffer.length
        }

        await result.done

        // A passing run must produce at least one chunk with audio samples.
        // Previously the expectation only validated the return type was a
        // string, so a regression to a zero-chunk stream would have passed
        // silently. Fail explicitly here; the caller's contains-all
        // expectation further pins the happy-path string format.
        if (totalChunks === 0 || totalSamples === 0) {
          return {
            passed: false,
            output: `TTS sentence-stream produced no audio (chunks=${totalChunks}, samples=${totalSamples})`
          }
        }

        return ValidationHelpers.validate(
          `sentence-streamed ${totalChunks} chunks (${totalSamples} samples)`,
          expectation
        )
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        return { passed: false, output: `TTS sentence-stream error: ${errorMsg}` }
      }
    }
  }

  private makeStreaming(dep: string) {
    return async (params: TtsParams, expectation: Expectation): Promise<TestResult> => {
      const modelId = await this.resources.ensureLoaded(dep)

      try {
        const result: TtsResult = textToSpeech({
          modelId,
          text: params.text,
          inputType: 'text',
          stream: true
        })

        let totalSamples = 0
        if (
          result.bufferStream &&
          typeof result.bufferStream[Symbol.asyncIterator] === 'function'
        ) {
          for await (const _sample of result.bufferStream) {
            totalSamples++
          }
        } else if (result.buffer) {
          const buf = await result.buffer
          totalSamples = buf?.length ?? 0
        }

        return ValidationHelpers.validate(`streamed ${totalSamples} samples`, expectation)
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        return { passed: false, output: `TTS streaming error: ${errorMsg}` }
      }
    }
  }
}
