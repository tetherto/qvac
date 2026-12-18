import type { AsrAddonSegment } from '@/utils/transcribe-metadata'

// Whitespace, plus the scripts and forms written without spaces between words:
// Thai, CJK radicals, CJK symbols and punctuation, hiragana, katakana, CJK
// ideographs (the BMP blocks and planes 2 and 3), CJK compatibility forms, and
// half-width and full-width forms.
const NO_SPACE_BOUNDARY = String.raw`\s฀-๿⺀-⿟　-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿︰-﹏＀-￯\u{20000}-\u{3FFFF}`
const ENDS_AT_NO_SPACE_BOUNDARY = new RegExp(`[${NO_SPACE_BOUNDARY}]$`, 'u')
const STARTS_AT_NO_SPACE_BOUNDARY = new RegExp(`^[${NO_SPACE_BOUNDARY}]`, 'u')

function needsSpace(previous: string, next: Pick<AsrAddonSegment, 'text' | 'startsWord'>) {
  if (next.startsWord === false) return false
  return !ENDS_AT_NO_SPACE_BOUNDARY.test(previous) && !STARTS_AT_NO_SPACE_BOUNDARY.test(next.text)
}

/**
 * Plain text for segments whose native text can arrive trimmed, as
 * MOSS-Transcribe-Diarize segments and Parakeet speaker turns do. One space goes
 * between two segments unless the boundary already has whitespace, either
 * boundary character belongs to a script written without spaces (Chinese,
 * Japanese, Thai, full-width punctuation), or the next segment continues the
 * previous word. Parakeet streaming pieces already carry a leading space when
 * they start a word, and a wordpiece split across chunks comes with
 * `startsWord: false`, so streaming output passes through unchanged.
 */
export function joinSegmentText(segments: readonly Pick<AsrAddonSegment, 'text' | 'startsWord'>[]) {
  let text = ''
  for (const segment of segments) {
    if (!segment.text) continue
    if (text && needsSpace(text, segment)) text += ' '
    text += segment.text
  }
  return text
}
