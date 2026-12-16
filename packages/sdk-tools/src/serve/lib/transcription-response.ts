import type { TranscribeSegment } from '@qvac/sdk'
import { transcriptText } from '@/serve/lib/transcript-text'

export type TimedTranscriptionFormat = 'srt' | 'vtt' | 'verbose_json'

interface PartialVerboseToken {
  text: string
  start: number
  end: number
  probability: number
}

interface PartialVerboseSegment {
  id: number
  start: number
  end: number
  text: string
  /** Whisper: language the segment was decoded in. */
  language?: string
  /** Whisper: probability that the window holds no speech. */
  no_speech_prob?: number
  /** Whisper with `tdrzEnable`: a speaker turn follows this segment. */
  speaker_turn_next?: boolean
  /**
   * Whisper with `tokenTimestamps`. Not OpenAI's `tokens`, which are token
   * ids; these carry the token text, its timing in seconds and probability.
   */
  token_timestamps?: PartialVerboseToken[]
  speaker?: string
  speaker_id?: number
  speaker_segments?: { speaker_id: number; start: number; end: number }[]
}

interface PartialVerboseTranscription {
  text: string
  duration: number
  /** Present when every segment that reports a language reports the same one. */
  language?: string
  segments: PartialVerboseSegment[]
}

export type TimedTranscriptionResponse =
  | { contentType: 'text/plain; charset=utf-8'; body: string }
  | { contentType: 'text/vtt; charset=utf-8'; body: string }
  | { contentType: 'application/json; charset=utf-8'; body: PartialVerboseTranscription }

export function isTimedTranscriptionFormat(format: string): format is TimedTranscriptionFormat {
  return format === 'srt' || format === 'vtt' || format === 'verbose_json'
}

export interface TimedTranscriptionOptions {
  /** The input's real length. Sets `duration` and clamps segment times to it. */
  durationMs?: number
  /**
   * The engine can trim its segment text (MOSS, Parakeet speaker attribution),
   * so the top-level `verbose_json` text puts spaces between segments; see
   * `hasTrimmedSegments`.
   * Otherwise segments are joined verbatim.
   */
  trimmedSegments?: boolean
}

export function formatTimedTranscription(
  format: TimedTranscriptionFormat,
  timedSegments: TranscribeSegment[],
  opts: TimedTranscriptionOptions = {}
): TimedTranscriptionResponse {
  const { durationMs, trimmedSegments = false } = opts
  const segments =
    durationMs === undefined ? timedSegments : clampSegments(timedSegments, durationMs)
  switch (format) {
    case 'srt':
      return { contentType: 'text/plain; charset=utf-8', body: formatCues(segments, ',') }
    case 'vtt':
      return {
        contentType: 'text/vtt; charset=utf-8',
        body: `WEBVTT\n${segments.length > 0 ? `\n${formatCues(segments, '.')}` : ''}`
      }
    case 'verbose_json': {
      const language = sharedLanguage(segments)
      return {
        contentType: 'application/json; charset=utf-8',
        body: {
          text: transcriptText(segments, trimmedSegments),
          ...(language !== undefined ? { language } : {}),
          duration:
            (durationMs ??
              segments.reduce(
                (maximumEndMs, segment) =>
                  (segment.speakerSegments ?? []).reduce(
                    (maximum, turn) => Math.max(maximum, roundMilliseconds(turn.endMs)),
                    Math.max(maximumEndMs, roundMilliseconds(segment.endMs))
                  ),
                0
              )) / 1000,
          segments: segments.map((segment) => ({
            id: segment.id,
            start: roundMilliseconds(segment.startMs) / 1000,
            end: roundMilliseconds(segment.endMs) / 1000,
            text: segment.text,
            ...(segment.language !== undefined ? { language: segment.language } : {}),
            ...(segment.noSpeechProb !== undefined ? { no_speech_prob: segment.noSpeechProb } : {}),
            ...(segment.speakerTurnNext !== undefined
              ? { speaker_turn_next: segment.speakerTurnNext }
              : {}),
            ...(segment.tokens !== undefined
              ? {
                  token_timestamps: segment.tokens.map((token) => ({
                    text: token.text,
                    start: roundMilliseconds(token.startMs) / 1000,
                    end: roundMilliseconds(token.endMs) / 1000,
                    probability: token.probability
                  }))
                }
              : {}),
            ...(segment.speaker !== undefined ? { speaker: segment.speaker } : {}),
            ...(segment.speakerId !== undefined ? { speaker_id: segment.speakerId } : {}),
            ...(segment.speakerSegments !== undefined
              ? {
                  speaker_segments: segment.speakerSegments.map((turn) => ({
                    speaker_id: turn.speakerId,
                    start: roundMilliseconds(turn.startMs) / 1000,
                    end: roundMilliseconds(turn.endMs) / 1000
                  }))
                }
              : {})
          }))
        }
      }
    }
    default: {
      const exhaustive: never = format
      return exhaustive
    }
  }
}

function clampSegments(segments: TranscribeSegment[], durationMs: number): TranscribeSegment[] {
  const clamp = (milliseconds: number) => Math.min(milliseconds, durationMs)
  return segments.map((segment) => ({
    ...segment,
    startMs: clamp(segment.startMs),
    endMs: clamp(segment.endMs),
    ...(segment.tokens !== undefined
      ? {
          tokens: segment.tokens.map((token) => ({
            ...token,
            startMs: clamp(token.startMs),
            endMs: clamp(token.endMs)
          }))
        }
      : {}),
    ...(segment.speakerSegments !== undefined
      ? {
          speakerSegments: segment.speakerSegments.map((turn) => ({
            ...turn,
            startMs: clamp(turn.startMs),
            endMs: clamp(turn.endMs)
          }))
        }
      : {})
  }))
}

/** Whisper decodes each window in its own language; report one only when they agree. */
function sharedLanguage(segments: TranscribeSegment[]): string | undefined {
  const languages = new Set(
    segments.flatMap((segment) => (segment.language === undefined ? [] : [segment.language]))
  )
  return languages.size === 1 ? [...languages][0] : undefined
}

function formatCues(segments: TranscribeSegment[], separator: ',' | '.'): string {
  // SRT and WebVTT both require cue start times in non-decreasing order.
  return segments
    .map((segment) => ({
      ...segment,
      text: segment.text.trim().replace(/\s*[\r\n]+\s*/g, ' ')
    }))
    .filter((segment) => segment.text.length > 0)
    .sort(
      (a, b) =>
        cueMilliseconds(a.startMs) - cueMilliseconds(b.startMs) ||
        cueMilliseconds(a.endMs) - cueMilliseconds(b.endMs)
    )
    .map(
      (segment, index) =>
        `${index + 1}\n${formatTimestamp(segment.startMs, separator)} --> ${formatTimestamp(
          segment.endMs,
          separator
        )}\n${segment.text}\n`
    )
    .join('\n')
}

function formatTimestamp(milliseconds: number, separator: ',' | '.'): string {
  const roundedMilliseconds = cueMilliseconds(milliseconds)
  const hours = Math.floor(roundedMilliseconds / 3_600_000)
  const minutes = Math.floor((roundedMilliseconds % 3_600_000) / 60_000)
  const seconds = Math.floor((roundedMilliseconds % 60_000) / 1_000)
  const millis = roundedMilliseconds % 1_000
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}${separator}${pad(millis, 3)}`
}

function cueMilliseconds(milliseconds: number): number {
  return Math.max(0, roundMilliseconds(milliseconds))
}

function roundMilliseconds(milliseconds: number): number {
  return Math.round(milliseconds)
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0')
}
