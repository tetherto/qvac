import { textToSpeechStream } from '@qvac/sdk'
import type { Expectation, TestResult, ValidationHelpers } from '@qvac/test-suite'
import { countTtsSamples } from './tts-lavasr-helpers.js'

type AutoParams = { english: string; russian: string } | { writes: string[] }

async function duplexSamples(modelId: string, writes: string[]) {
  const session = await textToSpeechStream({ modelId, inputType: 'text' })
  for (const text of writes) session.write(text)
  session.end()

  // Transport writes may coalesce, and several PCM frames can belong to one sentence.
  const sentences = new Map<number, string>()
  let samples = 0
  for await (const frame of session) {
    if (frame.buffer.length && frame.chunkIndex !== undefined && frame.sentenceChunk) {
      sentences.set(frame.chunkIndex, frame.sentenceChunk)
      samples += frame.buffer.length
    }
    if (frame.done) {
      const spoken = [...sentences.values()].join(' ')
      if (frame.stopReason !== 'completed' || spoken !== writes.join('')) {
        throw new Error(`Unexpected duplex output: ${frame.stopReason}, "${spoken}"`)
      }
      return samples
    }
  }
  throw new Error('Supertonic duplex stream ended without a terminal frame')
}

export function makeSupertonicAutoHandler(
  load: () => Promise<string>,
  checks: typeof ValidationHelpers
) {
  return async (params: AutoParams, expectation: Expectation): Promise<TestResult> => {
    const modelId = await load()
    try {
      if ('writes' in params)
        return checks.validate(await duplexSamples(modelId, params.writes), expectation)
      const english = await countTtsSamples(modelId, params.english)
      const russian = await countTtsSamples(modelId, params.russian)
      return checks.validate(Math.min(english, russian), expectation)
    } catch (error) {
      return { passed: false, output: error instanceof Error ? error.message : String(error) }
    }
  }
}
