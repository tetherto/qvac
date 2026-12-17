// Containers and codecs that FFmpeg decodes. Any other file is streamed as raw
// PCM, so a compressed format missing here reaches the model as noise. Kept
// identical to @qvac/decoder-audio/constants (audio-format-constants.test.ts).
export const FORMATS_NEEDING_DECODE: readonly string[] = [
  '.mp3',
  '.m4a',
  '.ogg',
  '.flac',
  '.aac',
  '.wav',
  '.webm',
  '.weba',
  '.mp4',
  '.opus',
  '.oga',
  '.mka',
  '.mpeg',
  '.mpga',
  '.aiff',
  '.aif',
  '.caf',
  '.3gp'
]

export const SUPPORTED_AUDIO_FORMATS: readonly string[] = [
  '.mp3',
  '.m4a',
  '.ogg',
  '.wav',
  '.flac',
  '.aac',
  '.webm',
  '.weba',
  '.mp4',
  '.opus',
  '.oga',
  '.mka',
  '.mpeg',
  '.mpga',
  '.aiff',
  '.aif',
  '.caf',
  '.3gp',
  '.raw'
]
