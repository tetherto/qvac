import type { TranscribeSegment } from '@qvac/sdk'

type SegmentText = Pick<TranscribeSegment, 'text' | 'startsWord'>

/**
 * Model types whose native segment text can arrive trimmed: MOSS-Transcribe-Diarize
 * always, and Parakeet with speaker attribution. Other Parakeet segments that
 * start a new word already carry a leading space, which the join keeps as is.
 * Whisper segments carry their own leading space and, with `maxLen`, can split
 * mid-word or before punctuation, so whisper (and the whisper-based BCI engine)
 * keep the verbatim join.
 */
const TRIMMED_SEGMENT_MODEL_TYPES: ReadonlySet<string> = new Set([
  'moss-transcribe',
  'parakeet',
  'parakeet-transcription'
])

// Whitespace, plus the scripts and forms written without spaces between words:
// Thai, CJK radicals, CJK symbols and punctuation, hiragana, katakana, CJK
// ideographs (the BMP blocks and planes 2 and 3), CJK compatibility forms, and
// half-width and full-width forms.
const NO_SPACE_BOUNDARY = String.raw`\s฀-๿⺀-⿟　-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿︰-﹏＀-￯\u{20000}-\u{3FFFF}`
const ENDS_AT_NO_SPACE_BOUNDARY = new RegExp(`[${NO_SPACE_BOUNDARY}]$`, 'u')
const STARTS_AT_NO_SPACE_BOUNDARY = new RegExp(`^[${NO_SPACE_BOUNDARY}]`, 'u')

export function hasTrimmedSegments(sdkType: string): boolean {
  return TRIMMED_SEGMENT_MODEL_TYPES.has(sdkType)
}

/**
 * The top-level transcript text of timed segments. Trimmed segments are joined
 * with `joinSegmentText`; any other engine's segments are joined verbatim.
 */
export function transcriptText(segments: readonly SegmentText[], trimmedSegments: boolean): string {
  const text = trimmedSegments
    ? joinSegmentText(segments)
    : segments.map((segment) => segment.text).join('')
  return text.trim()
}

/**
 * Plain text for segments whose native text arrives trimmed. One space goes
 * between two segments unless the boundary already has whitespace, either
 * boundary character belongs to a script written without spaces (Chinese,
 * Japanese, Thai, full-width punctuation), or the next segment continues the
 * previous word: Parakeet streaming sets `startsWord: false` on a wordpiece
 * split across chunks.
 *
 * The same rule joins the plain-text `transcribe()` result in `@qvac/inference`
 * (`src/utils/transcript-text.ts`), which serve cannot import; keep the two in
 * step so `verbose_json` text matches the `json` and `text` formats.
 */
export function joinSegmentText(segments: readonly SegmentText[]): string {
  let text = ''
  for (const segment of segments) {
    if (!segment.text) continue
    if (text && needsSpace(text, segment)) text += ' '
    text += segment.text
  }
  return text
}

function needsSpace(previous: string, next: SegmentText): boolean {
  if (next.startsWord === false) return false
  return !ENDS_AT_NO_SPACE_BOUNDARY.test(previous) && !STARTS_AT_NO_SPACE_BOUNDARY.test(next.text)
}
