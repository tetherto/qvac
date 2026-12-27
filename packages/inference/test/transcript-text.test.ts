import test from 'brittle'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { transcribe } from '@/plugins/ops/transcribe'
import { ModelType, type CanonicalModelType } from '@/schemas/index'
import { joinSegmentText } from '@/utils/transcript-text'
import type { AsrAddonSegment } from '@/utils/transcribe-metadata'

function texts(...pieces: string[]) {
  return pieces.map((text) => ({ text }))
}

test('joinSegmentText: English segments get exactly one space', (t) => {
  // MOSS-Transcribe-Diarize Q5_0 on asr-ggml's jfk.wav.
  t.is(
    joinSegmentText(
      texts(
        'And so, my fellow Americans,',
        'ask not what your country can do for you,',
        'ask what you can do for your country.'
      )
    ),
    'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
  )
  t.is(joinSegmentText(texts('Hello', 'world')), 'Hello world')
})

test('joinSegmentText: Spanish segments get exactly one space', (t) => {
  t.is(
    joinSegmentText(texts('Hola, ¿cómo estás?', 'Muy bien, gracias.')),
    'Hola, ¿cómo estás? Muy bien, gracias.'
  )
  t.is(
    joinSegmentText(texts('Buenos días.', '¡Qué alegría verte!', 'Igualmente.')),
    'Buenos días. ¡Qué alegría verte! Igualmente.'
  )
})

test('joinSegmentText: Chinese segments get no space', (t) => {
  t.is(
    joinSegmentText(texts('大家好，', '欢迎使用QVAC。', '我们开始吧。')),
    '大家好，欢迎使用QVAC。我们开始吧。'
  )
  t.is(joinSegmentText(texts('我们', '开始')), '我们开始', 'ideograph to ideograph')
})

test('joinSegmentText: a Chinese/Latin boundary gets no space', (t) => {
  t.is(joinSegmentText(texts('我们使用', 'QVAC SDK')), '我们使用QVAC SDK')
  t.is(joinSegmentText(texts('QVAC', '很快')), 'QVAC很快')
  t.is(joinSegmentText(texts('Hello world.', '你好')), 'Hello world.你好')
})

test('joinSegmentText: other scripts written without spaces get none', (t) => {
  t.is(joinSegmentText(texts('こんにちは。', '元気ですか')), 'こんにちは。元気ですか')
  t.is(
    joinSegmentText(texts('コーヒー', 'ください')),
    'コーヒーください',
    'the katakana prolonged sound mark counts as kana'
  )
  t.is(joinSegmentText(texts('สวัสดีครับ', 'ยินดีต้อนรับ')), 'สวัสดีครับยินดีต้อนรับ')
  t.is(
    joinSegmentText(texts('𠮷', 'Yoshinoya')),
    '𠮷Yoshinoya',
    'an ideograph outside the BMP counts as Chinese'
  )
  t.is(
    joinSegmentText(texts('안녕하세요.', '반갑습니다.')),
    '안녕하세요. 반갑습니다.',
    'Korean is written with spaces'
  )
})

test('joinSegmentText: Whisper-style leading spaces stay as they are', (t) => {
  const segments = texts(
    ' And so, my fellow Americans,',
    ' ask not what your country can do for you,',
    ' ask what you can do for your country.'
  )
  t.is(
    joinSegmentText(segments),
    segments.map((segment) => segment.text).join(''),
    'no space is added next to an existing one'
  )
  t.is(joinSegmentText(texts('Hello ', 'world')), 'Hello world', 'a trailing space is enough')
  t.is(joinSegmentText(texts('First line\n', 'second')), 'First line\nsecond')
})

test('joinSegmentText: punctuation at boundaries', (t) => {
  t.is(joinSegmentText(texts('Wait.', 'What?', 'Yes!')), 'Wait. What? Yes!')
  t.is(joinSegmentText(texts('"Quoted,"', 'she said.')), '"Quoted," she said.')
  t.is(
    joinSegmentText(texts('你好！', 'Hello')),
    '你好！Hello',
    'full-width punctuation takes no space after it'
  )
  t.is(
    joinSegmentText(texts('Hello', '（笑）')),
    'Hello（笑）',
    'full-width punctuation takes no space before it'
  )
})

test('joinSegmentText: a wordpiece continuation rejoins its word', (t) => {
  // Parakeet streaming splits words across chunks and marks each continuation
  // piece `startsWord: false`; without that flag "fel" + "low" would get a space.
  t.is(
    joinSegmentText([
      { text: 'my fel', startsWord: true },
      { text: 'low Ame', startsWord: false },
      { text: 'ricans', startsWord: false }
    ]),
    'my fellow Americans'
  )
})

test('joinSegmentText: empty segments add nothing', (t) => {
  t.is(joinSegmentText([]), '')
  t.is(joinSegmentText(texts('Hello', '', 'world')), 'Hello world')
  t.is(joinSegmentText(texts('', 'Hello')), 'Hello')
  t.is(joinSegmentText(texts('Hello')), 'Hello', 'a single segment is unchanged')
})

async function plainTranscript(modelType: CanonicalModelType, output: AsrAddonSegment[]) {
  const model = {
    async run() {
      return {
        async *iterate() {
          yield output
        }
      }
    }
  } as unknown as AnyModel
  const modelId = `transcript-text-${modelType}`
  registerModel(modelId, { model, path: '', config: {}, modelType })
  try {
    const yielded: string[] = []
    for await (const text of transcribe({
      modelId,
      audioChunk: { type: 'base64' as const, value: 'AAA=' }
    })) {
      yielded.push(text)
    }
    return yielded
  } finally {
    unregisterModel(modelId)
  }
}

test('transcribe: MOSS plain text separates its segments', async (t) => {
  // The engine trims each segment, as upstream MOSS's parser does, and returns
  // the whole run in one output.
  const yielded = await plainTranscript(ModelType.mossTranscribe, [
    { text: 'And so, my fellow Americans,', start: 0, end: 3.2, speaker: 'S01', speakerId: 0 },
    {
      text: 'ask not what your country can do for you,',
      start: 3.2,
      end: 7.6,
      speaker: 'S01',
      speakerId: 0,
      startsWord: true
    },
    {
      text: 'ask what you can do for your country.',
      start: 7.6,
      end: 11,
      speaker: 'S01',
      speakerId: 0,
      startsWord: true
    }
  ])
  t.alike(yielded, [
    'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
  ])
})

test('transcribe: Parakeet plain text separates speaker turns', async (t) => {
  // Each speaker turn is transcribed on its own, so its text arrives trimmed.
  t.alike(
    await plainTranscript(ModelType.parakeetTranscription, [
      { text: 'Good morning.', speakerId: 0, startsWord: true },
      { text: 'Morning, how are you?', speakerId: 1, startsWord: true }
    ]),
    ['Good morning. Morning, how are you?']
  )
})

test('transcribe: Parakeet streaming chunks through the batch op are unchanged', async (t) => {
  // The shape real streaming models return (jfk.wav): a piece that starts a word
  // carries its leading space, except the first; a continuation piece has none
  // and is marked `startsWord: false`.
  const chunks: AsrAddonSegment[] = [
    { text: 'And so my', startsWord: true, isFinal: true },
    { text: ' fel', startsWord: true, isFinal: true },
    { text: 'low Ame', startsWord: false, isFinal: true },
    { text: 'ricans', startsWord: false, isFinal: true },
    { text: ' ask not', startsWord: true, isFinal: true }
  ]
  const verbatim = chunks.map((chunk) => chunk.text).join('')
  t.is(verbatim, 'And so my fellow Americans ask not')
  t.alike(await plainTranscript(ModelType.parakeetTranscription, chunks), [verbatim])
})

test('transcribe: Whisper plain text keeps the verbatim join', async (t) => {
  // With `maxLen` set and `splitOnWord` off, whisper.cpp can end a segment
  // mid-word or before punctuation; its segments carry their own spacing.
  t.alike(
    await plainTranscript(ModelType.whispercppTranscription, [
      { text: ' And' },
      { text: ' so' },
      { text: ',' },
      { text: ' my fellow' },
      { text: ' Amer' },
      { text: 'icans' }
    ]),
    [' And so, my fellow Americans']
  )
})
