import test from 'brittle'
import {
  encodeTextToSpeechFragment,
  parseTextToSpeechStreamLines,
  textToSpeechStream
} from '@/client/api/text-to-speech'
import { RequestValidationFailedError, TextToSpeechStreamFailedError } from '@/utils/errors-client'
import { RequestRejectedByPolicyError } from '@/utils/errors-server'
import { SDK_SERVER_ERROR_CODES } from '@/schemas/sdk-errors-server'

async function captureValidationError(params: Parameters<typeof textToSpeechStream>[0]) {
  try {
    await textToSpeechStream(params)
    return undefined
  } catch (error) {
    return error
  }
}

test('textToSpeechStream validates emotions before opening the RPC', async (t) => {
  const error = await captureValidationError({
    modelId: 'parler',
    emotion: 'angry'
  } as never)

  t.ok(error instanceof RequestValidationFailedError)
  t.ok((error as Error).message.includes('emotion'))
})

test('textToSpeechStream validates description conflicts before opening the RPC', async (t) => {
  const error = await captureValidationError({
    modelId: 'parler',
    description: 'A calm voice.',
    emotion: 'happy'
  })

  t.ok(error instanceof RequestValidationFailedError)
  t.ok((error as Error).message.includes('emotion'))
})

test('textToSpeechStream encodes string fragments without Buffer', (t) => {
  const encoded = encodeTextToSpeechFragment('Parler 🎙️')

  t.ok(encoded instanceof Uint8Array)
  t.alike(Array.from(encoded), Array.from(new TextEncoder().encode('Parler 🎙️')))
})

test('textToSpeechStream preserves Uint8Array fragments', (t) => {
  const fragment = new Uint8Array([80, 97, 114, 108, 101, 114])

  t.is(encodeTextToSpeechFragment(fragment), fragment)
})

test('textToSpeechStream validates the per-request voice rules before opening the RPC', async (t) => {
  // A transcript that trims to nothing never reaches an engine. Whether a
  // recording needs a transcript at all depends on the engine (Audio8 yes,
  // Qwen3-TTS no), so the server op checks that once the model is known.
  const blankTranscript = await captureValidationError({
    modelId: 'audio8',
    referenceAudioSrc: '/voices/someone-else.wav',
    referenceText: '   '
  })
  t.ok(blankTranscript instanceof RequestValidationFailedError)
  t.ok((blankTranscript as Error).message.includes('referenceText'))

  // `instruct` is a CosyVoice3 control, and CosyVoice3 takes one control per synthesis.
  const twoControls = await captureValidationError({
    modelId: 'cosyvoice3',
    instruct: { dialect: 'cantonese' },
    emotion: 'happy'
  })
  t.ok(twoControls instanceof RequestValidationFailedError)
  t.ok((twoControls as Error).message.includes('emotion'))
})

test('textToSpeechStream error frame keeps a queue rejection as cause', async (t) => {
  const frame = JSON.stringify({
    type: 'error',
    name: 'REQUEST_REJECTED_BY_POLICY',
    code: SDK_SERVER_ERROR_CODES.REQUEST_REJECTED_BY_POLICY,
    message: 'rejected',
    typedFields: { requestId: 'r1', kind: 'textToSpeech', modelId: 'tts', reason: 'queue full' }
  })
  const responseStream = {
    destroy() {},
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(`${frame}\n`)
    }
  }
  try {
    for await (const _ of parseTextToSpeechStreamLines(responseStream)) {
      // drain
    }
    t.fail('expected the stream to throw')
  } catch (err) {
    t.ok(err instanceof TextToSpeechStreamFailedError)
    const cause = (err as TextToSpeechStreamFailedError).cause
    t.ok(cause instanceof RequestRejectedByPolicyError)
    t.is(
      (cause as RequestRejectedByPolicyError).code,
      SDK_SERVER_ERROR_CODES.REQUEST_REJECTED_BY_POLICY
    )
  }
})
