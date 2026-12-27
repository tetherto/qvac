import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { hasTrimmedSegments, joinSegmentText, transcriptText } from '@/serve/lib/transcript-text'

function texts(...pieces: string[]) {
  return pieces.map((text) => ({ text }))
}

describe('joinSegmentText', () => {
  it('puts exactly one space between English segments', () => {
    // MOSS-Transcribe-Diarize Q5_0 on asr-ggml's jfk.wav.
    assert.equal(
      joinSegmentText(
        texts(
          'And so, my fellow Americans,',
          'ask not what your country can do for you,',
          'ask what you can do for your country.'
        )
      ),
      'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
    )
    assert.equal(joinSegmentText(texts('Hello', 'world')), 'Hello world')
  })

  it('puts exactly one space between Spanish segments', () => {
    assert.equal(
      joinSegmentText(texts('Hola, ¿cómo estás?', 'Muy bien, gracias.')),
      'Hola, ¿cómo estás? Muy bien, gracias.'
    )
  })

  it('adds no space between Chinese segments or at a Chinese/Latin boundary', () => {
    assert.equal(
      joinSegmentText(texts('大家好，', '欢迎使用QVAC。', '我们开始吧。')),
      '大家好，欢迎使用QVAC。我们开始吧。'
    )
    assert.equal(joinSegmentText(texts('我们', '开始')), '我们开始')
    assert.equal(joinSegmentText(texts('我们使用', 'QVAC SDK')), '我们使用QVAC SDK')
    assert.equal(joinSegmentText(texts('QVAC', '很快')), 'QVAC很快')
    assert.equal(joinSegmentText(texts('Hello world.', '你好')), 'Hello world.你好')
  })

  it('adds no space in other scripts written without spaces', () => {
    assert.equal(joinSegmentText(texts('こんにちは。', '元気ですか')), 'こんにちは。元気ですか')
    // The katakana prolonged sound mark counts as kana.
    assert.equal(joinSegmentText(texts('コーヒー', 'ください')), 'コーヒーください')
    assert.equal(joinSegmentText(texts('สวัสดีครับ', 'ยินดีต้อนรับ')), 'สวัสดีครับยินดีต้อนรับ')
    // An ideograph outside the BMP counts as Chinese.
    assert.equal(joinSegmentText(texts('𠮷', 'Yoshinoya')), '𠮷Yoshinoya')
    // Korean is written with spaces.
    assert.equal(joinSegmentText(texts('안녕하세요.', '반갑습니다.')), '안녕하세요. 반갑습니다.')
  })

  it('adds no space next to existing whitespace', () => {
    const segments = texts(
      ' And so, my fellow Americans,',
      ' ask not what your country can do for you,'
    )
    assert.equal(joinSegmentText(segments), segments.map((segment) => segment.text).join(''))
    assert.equal(joinSegmentText(texts('Hello ', 'world')), 'Hello world')
    assert.equal(joinSegmentText(texts('First line\n', 'second')), 'First line\nsecond')
  })

  it('handles punctuation and full-width punctuation at boundaries', () => {
    assert.equal(joinSegmentText(texts('Wait.', 'What?', 'Yes!')), 'Wait. What? Yes!')
    assert.equal(joinSegmentText(texts('"Quoted,"', 'she said.')), '"Quoted," she said.')
    assert.equal(joinSegmentText(texts('你好！', 'Hello')), '你好！Hello')
    assert.equal(joinSegmentText(texts('Hello', '（笑）')), 'Hello（笑）')
  })

  it('rejoins a Parakeet wordpiece continuation and keeps leading spaces as sent', () => {
    assert.equal(
      joinSegmentText([
        { text: 'see if the pun', startsWord: true },
        { text: 'ctuation', startsWord: false },
        { text: ' holds', startsWord: true }
      ]),
      'see if the punctuation holds'
    )
  })

  it('skips empty segments', () => {
    assert.equal(joinSegmentText([]), '')
    assert.equal(joinSegmentText(texts('Hello', '', 'world')), 'Hello world')
    assert.equal(joinSegmentText(texts('', 'Hello')), 'Hello')
    assert.equal(joinSegmentText(texts('Hello')), 'Hello')
  })
})

describe('transcriptText', () => {
  it('joins trimmed segments with joinSegmentText and trims the result', () => {
    assert.equal(transcriptText(texts('Americans,', 'ask not'), true), 'Americans, ask not')
    assert.equal(transcriptText(texts(' Hello', 'world '), true), 'Hello world')
  })

  it('joins other segments verbatim, so a mid-word Whisper split stays one word', () => {
    // whisper.cpp with `maxLen` and `splitOnWord` off.
    const segments = texts(' And', ' so', ',', ' my fellow', ' Amer', 'icans')
    assert.equal(transcriptText(segments, false), 'And so, my fellow Americans')
  })
})

describe('hasTrimmedSegments', () => {
  it('covers MOSS and Parakeet, including the legacy alias', () => {
    for (const sdkType of ['moss-transcribe', 'parakeet-transcription', 'parakeet']) {
      assert.equal(hasTrimmedSegments(sdkType), true, sdkType)
    }
  })

  it('leaves Whisper, Whisper translation and BCI verbatim', () => {
    for (const sdkType of [
      'whispercpp-transcription',
      'whisper',
      'whispercpp-audio-translation',
      'bci-whispercpp-transcription'
    ]) {
      assert.equal(hasTrimmedSegments(sdkType), false, sdkType)
    }
  })
})
