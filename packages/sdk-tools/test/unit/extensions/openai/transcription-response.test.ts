import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TranscribeSegment } from '@qvac/sdk'
import {
  formatTimedTranscription,
  isTimedTranscriptionFormat
} from '@/serve/lib/transcription-response'

const SEGMENTS: TranscribeSegment[] = [
  { id: 7, startMs: 0, endMs: 1_250, text: ' Hello', append: false },
  { id: 8, startMs: 3_661_001, endMs: 3_662_250, text: ' world ', append: true }
]

describe('timed transcription response formatting', () => {
  it('recognizes only timed formats', () => {
    assert.equal(isTimedTranscriptionFormat('srt'), true)
    assert.equal(isTimedTranscriptionFormat('vtt'), true)
    assert.equal(isTimedTranscriptionFormat('verbose_json'), true)
    assert.equal(isTimedTranscriptionFormat('json'), false)
  })

  it('formats SRT with one-based cues and comma milliseconds', () => {
    const result = formatTimedTranscription('srt', SEGMENTS)
    assert.equal(result.contentType, 'text/plain; charset=utf-8')
    assert.equal(
      result.body,
      '1\n00:00:00,000 --> 00:00:01,250\nHello\n\n' + '2\n01:01:01,001 --> 01:01:02,250\nworld\n'
    )
  })

  it('formats WebVTT with a header and dot milliseconds', () => {
    const result = formatTimedTranscription('vtt', SEGMENTS)
    assert.equal(result.contentType, 'text/vtt; charset=utf-8')
    assert.equal(
      result.body,
      'WEBVTT\n\n' +
        '1\n00:00:00.000 --> 00:00:01.250\nHello\n\n' +
        '2\n01:01:01.001 --> 01:01:02.250\nworld\n'
    )
  })

  it('returns truthful partial verbose JSON', () => {
    assert.deepEqual(formatTimedTranscription('verbose_json', SEGMENTS), {
      contentType: 'application/json; charset=utf-8',
      body: {
        text: 'Hello world',
        duration: 3662.25,
        segments: [
          { id: 7, start: 0, end: 1.25, text: ' Hello' },
          { id: 8, start: 3661.001, end: 3662.25, text: ' world ' }
        ]
      }
    })
  })

  it('rounds float32 timestamp artifacts to whole milliseconds', () => {
    const segments: TranscribeSegment[] = [
      {
        id: 1,
        startMs: 9.999999776482582,
        endMs: 1230.0000190734863,
        text: ' precise',
        append: false
      }
    ]

    assert.equal(
      formatTimedTranscription('srt', segments).body,
      '1\n00:00:00,010 --> 00:00:01,230\nprecise\n'
    )
    assert.deepEqual(formatTimedTranscription('verbose_json', segments).body, {
      text: 'precise',
      duration: 1.23,
      segments: [{ id: 1, start: 0.01, end: 1.23, text: ' precise' }]
    })
  })

  it('clamps negative subtitle timestamps and preserves maximum-end duration', () => {
    const segments: TranscribeSegment[] = [
      { id: 1, startMs: -1230.4, endMs: 2_000.4, text: ' later', append: false },
      { id: 2, startMs: -0.6, endMs: 1_000.4, text: ' earlier', append: true }
    ]

    assert.equal(
      formatTimedTranscription('vtt', segments).body,
      'WEBVTT\n\n' +
        '1\n00:00:00.000 --> 00:00:01.000\nearlier\n\n' +
        '2\n00:00:00.000 --> 00:00:02.000\nlater\n'
    )
    assert.equal(
      (formatTimedTranscription('verbose_json', segments).body as { duration: number }).duration,
      2
    )
  })

  it('orders cues by start time while verbose segments keep SDK order', () => {
    const segments: TranscribeSegment[] = [
      { id: 0, startMs: 2_000, endMs: 3_000, text: ' second', append: false },
      { id: 1, startMs: 0, endMs: 1_000, text: ' first', append: true }
    ]

    assert.equal(
      formatTimedTranscription('srt', segments).body,
      '1\n00:00:00,000 --> 00:00:01,000\nfirst\n\n' + '2\n00:00:02,000 --> 00:00:03,000\nsecond\n'
    )
    assert.deepEqual(formatTimedTranscription('verbose_json', segments).body, {
      text: 'second first',
      duration: 3,
      segments: [
        { id: 0, start: 2, end: 3, text: ' second' },
        { id: 1, start: 0, end: 1, text: ' first' }
      ]
    })
  })

  it('normalizes embedded cue line breaks without changing verbose segment text', () => {
    const segments: TranscribeSegment[] = [
      {
        id: 1,
        startMs: 0,
        endMs: 1_000,
        text: '  first\r\n\r\n second\nthird  ',
        append: false
      }
    ]

    assert.equal(
      formatTimedTranscription('srt', segments).body,
      '1\n00:00:00,000 --> 00:00:01,000\nfirst second third\n'
    )
    assert.deepEqual(formatTimedTranscription('verbose_json', segments).body, {
      text: 'first\r\n\r\n second\nthird',
      duration: 1,
      segments: [{ id: 1, start: 0, end: 1, text: '  first\r\n\r\n second\nthird  ' }]
    })
  })

  it('keeps the verbatim join by default, so a mid-word Whisper split stays one word', () => {
    const segments: TranscribeSegment[] = [
      { id: 0, startMs: 0, endMs: 500, text: ' Amer', append: false },
      { id: 1, startMs: 500, endMs: 1_000, text: 'icans', append: true }
    ]
    assert.equal(
      (formatTimedTranscription('verbose_json', segments).body as { text: string }).text,
      'Americans'
    )
  })

  it('spaces trimmed segments in the top-level text and keeps each segment as sent', () => {
    // MOSS-Transcribe-Diarize trims every segment.
    const segments: TranscribeSegment[] = [
      { id: 0, startMs: 0, endMs: 3_200, text: 'And so, my fellow Americans,', append: false },
      {
        id: 1,
        startMs: 3_200,
        endMs: 7_600,
        text: 'ask not what your country can do for you,',
        append: true
      },
      { id: 2, startMs: 7_600, endMs: 8_000, text: '你好', append: true },
      { id: 3, startMs: 8_000, endMs: 8_500, text: '世界', append: true }
    ]
    const body = formatTimedTranscription('verbose_json', segments, { trimmedSegments: true })
      .body as { text: string; segments: { text: string }[] }
    // A Latin/Chinese boundary takes no space, as in the plain-text transcript.
    assert.equal(
      body.text,
      'And so, my fellow Americans, ask not what your country can do for you,你好世界'
    )
    assert.deepEqual(
      body.segments.map((segment) => segment.text),
      segments.map((segment) => segment.text)
    )
    assert.equal(
      formatTimedTranscription('srt', segments, { trimmedSegments: true }).body,
      formatTimedTranscription('srt', segments).body,
      'cues are per segment, so the join does not reach SRT'
    )
  })

  it('formats empty metadata as valid empty responses', () => {
    assert.equal(formatTimedTranscription('srt', []).body, '')
    assert.equal(formatTimedTranscription('vtt', []).body, 'WEBVTT\n')
    assert.deepEqual(formatTimedTranscription('verbose_json', []).body, {
      text: '',
      duration: 0,
      segments: []
    })
  })
})

describe('whisper metadata in verbose JSON', () => {
  const whisperSegments: TranscribeSegment[] = [
    {
      id: 0,
      startMs: 0,
      endMs: 1_250,
      text: ' Hello',
      append: false,
      language: 'en',
      noSpeechProb: 0.02,
      speakerTurnNext: true,
      tokens: [{ text: ' Hello', startMs: 9.999999776482582, endMs: 1_250, probability: 0.98 }]
    },
    { id: 1, startMs: 1_250, endMs: 2_500, text: ' world', append: true, language: 'en' }
  ]

  it('maps the whisper segment fields to snake_case seconds', () => {
    assert.deepEqual(formatTimedTranscription('verbose_json', whisperSegments).body, {
      text: 'Hello world',
      duration: 2.5,
      language: 'en',
      segments: [
        {
          id: 0,
          start: 0,
          end: 1.25,
          text: ' Hello',
          language: 'en',
          no_speech_prob: 0.02,
          speaker_turn_next: true,
          token_timestamps: [{ text: ' Hello', start: 0.01, end: 1.25, probability: 0.98 }]
        },
        { id: 1, start: 1.25, end: 2.5, text: ' world', language: 'en' }
      ]
    })
  })

  it('reports a top-level language only when the segments agree', () => {
    const mixed = whisperSegments.map((segment, index) =>
      index === 1 ? { ...segment, language: 'de' } : segment
    )
    const body = formatTimedTranscription('verbose_json', mixed).body as {
      language?: string
      segments: { language?: string }[]
    }
    assert.equal(body.language, undefined)
    assert.deepEqual(
      body.segments.map((segment) => segment.language),
      ['en', 'de']
    )
    assert.equal(
      (formatTimedTranscription('verbose_json', SEGMENTS).body as { language?: string }).language,
      undefined
    )
  })
})

it('Nemotron verbose JSON preserves overlapping speaker turns and their duration', () => {
  const speakerSegments = Array.from({ length: 8 }, (_, speakerId) => ({
    speakerId,
    startMs: 250,
    endMs: 1750
  }))
  const result = formatTimedTranscription('verbose_json', [
    { id: 0, text: 'Speaker activity', startMs: 0, endMs: 0, append: false, speakerSegments }
  ])
  assert.deepEqual(result.body, {
    text: 'Speaker activity',
    duration: 1.75,
    segments: [
      {
        id: 0,
        start: 0,
        end: 0,
        text: 'Speaker activity',
        speaker_segments: speakerSegments.map((turn) => ({
          speaker_id: turn.speakerId,
          start: 0.25,
          end: 1.75
        }))
      }
    ]
  })
})
