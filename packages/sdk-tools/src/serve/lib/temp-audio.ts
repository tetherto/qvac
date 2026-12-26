import { extname } from 'node:path'
import { writePrivateTempFile } from '@/serve/lib/temp-file'

// Keyed by the bare media type, without parameters. A browser's MediaRecorder
// produces `audio/webm;codecs=opus`, or `video/webm` and `video/mp4` when it
// records with a camera track, and uploads the Blob as `blob`, with no
// extension: its type is then the only hint.
const MIME_TO_EXT: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.mp4',
  'video/mp4': '.mp4',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/wav': '.wav',
  'audio/wave': '.wav',
  'audio/x-wav': '.wav',
  'audio/webm': '.webm',
  'video/webm': '.webm',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/aac': '.aac',
  'audio/x-m4a': '.m4a',
  'audio/3gpp': '.3gp',
  'video/3gpp': '.3gp',
  'audio/aiff': '.aiff',
  'audio/x-aiff': '.aiff',
  'audio/x-caf': '.caf',
  'audio/x-matroska': '.mka'
}

function extensionForMediaType(mimetype: string): string | undefined {
  const mediaType = mimetype.split(';', 1)[0]!.trim().toLowerCase()
  return MIME_TO_EXT[mediaType]
}

// The SDK's audio decoder reads files and picks the decoder by extension, so
// an upload is written out under the name or type the client declared. The
// caller removes it with removePrivateTempFile, typically in a finally block.
export function writeTempAudio(
  audio: Buffer,
  fileMeta: { filename: string; mimetype: string } | undefined
): Promise<string> {
  const originalName = fileMeta?.filename ?? ''
  const ext = extname(originalName) || extensionForMediaType(fileMeta?.mimetype ?? '') || '.bin'
  return writePrivateTempFile(`audio${ext}`, audio)
}
