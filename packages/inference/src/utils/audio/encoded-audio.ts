import type Buffer from 'bare-buffer'
import type { AudioFormat } from '@/schemas/index'

const FILE_SIGNATURE =
  /^(RIFF.{4}WAVE|FORM.{4}AIF[FC]|ID3[\x02-\x04]|fLaC|OggS|caff|.{4}ftyp|\x1a\x45\xdf\xa3)/s

const MPEG1_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const MPEG2_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000]

/** Raw samples can look like one frame header, but not like three in a row. */
const FRAMES_TO_MATCH = 3

/**
 * Whether in-memory audio is an encoded file rather than raw samples. A 16 kHz
 * mono s16le WAV is left alone: the engines already read its samples as they are.
 */
export function bufferNeedsDecoding(bytes: Buffer, audioFormat: AudioFormat): boolean {
  if (FILE_SIGNATURE.test(bytes.toString('latin1', 0, 12))) {
    return !(audioFormat === 's16le' && isEngineWav(bytes))
  }
  return startsWithFrames(bytes)
}

function isEngineWav(bytes: Buffer): boolean {
  return (
    bytes.length >= 36 &&
    bytes.toString('latin1', 12, 16) === 'fmt ' &&
    bytes.readUInt16LE(20) === 1 && // PCM
    bytes.readUInt16LE(22) === 1 && // channels
    bytes.readUInt32LE(24) === 16000 &&
    bytes.readUInt16LE(34) === 16 // bits per sample
  )
}

/** An MP3 without an ID3 tag and an ADTS AAC file have no signature, only frames. */
function startsWithFrames(bytes: Buffer): boolean {
  let offset = 0
  for (let frame = 0; frame < FRAMES_TO_MATCH; frame++) {
    const length = frameLength(bytes, offset)
    if (length === 0) return false
    offset += length
  }
  return true
}

/** Length in bytes of the MP3 or ADTS frame at `offset`, 0 when there is none. */
function frameLength(bytes: Buffer, offset: number): number {
  if (offset + 6 > bytes.length || bytes[offset] !== 0xff) return 0
  const second = bytes[offset + 1]!
  const third = bytes[offset + 2]!

  if ((second & 0xf6) === 0xf0) {
    return (bytes.readUInt32BE(offset + 2) >> 5) & 0x1fff
  }

  if ((second & 0xe6) !== 0xe2) return 0
  const version = (second >> 3) & 0x03 // 3 is MPEG-1, 2 is MPEG-2, 0 is MPEG-2.5
  const kbps = (version === 3 ? MPEG1_KBPS : MPEG2_KBPS)[third >> 4]
  const sampleRate = MPEG1_SAMPLE_RATES[(third >> 2) & 0x03]
  if (version === 1 || !kbps || !sampleRate) return 0
  const divisor = version === 3 ? 1 : version === 2 ? 2 : 4
  const samplesPerFrame = version === 3 ? 1152 : 576
  const padding = (third >> 1) & 0x01
  return Math.floor((samplesPerFrame * 125 * kbps * divisor) / sampleRate) + padding
}
