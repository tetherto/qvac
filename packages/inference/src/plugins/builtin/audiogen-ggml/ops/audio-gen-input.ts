import fs from 'bare-fs'
import {
  AUDIOGEN_INPUT_CHANNELS,
  AUDIOGEN_INPUT_MAX_SECONDS,
  AUDIOGEN_INPUT_SAMPLE_RATE,
  type AudioGenAudioInput
} from '@/schemas/audio-gen'
import {
  DECODED_AUDIO_LIMIT_EXCEEDED,
  decodeAudioToStream,
  needsDecoding
} from '@/utils/audio/decoder'
import { AudioFileNotFoundError, InvalidAudioInputError } from '@/errors/index'
import type { Logger } from '@/logging/index'

const FLOAT32_BYTES = Float32Array.BYTES_PER_ELEMENT
const STEREO_FRAME_BYTES = FLOAT32_BYTES * AUDIOGEN_INPUT_CHANNELS
/** Upper bound for raw stereo input bytes (base64 payloads and raw PCM files). */
const MAX_STEREO_BYTES =
  AUDIOGEN_INPUT_MAX_SECONDS * AUDIOGEN_INPUT_SAMPLE_RATE * STEREO_FRAME_BYTES
/**
 * Upper bound for the mono float stream the FFmpeg decoder may emit, passed to
 * it as `maxDecodedBytes`: its 64 MiB default is about 350 s of 48 kHz mono
 * Float32, short of the 600 s limit.
 */
const MAX_DECODED_MONO_BYTES =
  AUDIOGEN_INPUT_MAX_SECONDS * AUDIOGEN_INPUT_SAMPLE_RATE * FLOAT32_BYTES

export type AudioGenAudioInputName = 'referenceAudio' | 'sourceAudio'

/**
 * Resolve a reference/source audio input into the interleaved stereo 48 kHz
 * Float32 PCM the ACE-Step engine consumes.
 *
 * - `base64` inputs (client `Buffer`/`Uint8Array`) must already be raw
 *   interleaved stereo 48 kHz Float32 LE PCM; they are handed over as-is
 *   (a copy is made only when the bytes are not 4-byte aligned).
 * - `filePath` inputs with an extension in `FORMATS_NEEDING_DECODE` (`.wav`,
 *   `.mp3`, `.m4a`, `.ogg`, `.flac`, `.aac`, `.webm`, `.mp4`, `.opus` and the
 *   other recording formats listed there) are decoded through the SDK's
 *   FFmpeg decoder to 48 kHz mono float PCM and duplicated onto both
 *   channels. Any other extension is streamed in as raw interleaved stereo
 *   48 kHz Float32 LE PCM.
 *
 * Every path is bounded by `AUDIOGEN_INPUT_MAX_SECONDS` and rejects
 * non-finite samples, so malformed or oversized input fails with
 * `InvalidAudioInputError` before the engine is invoked.
 *
 * `requireNormalized` additionally holds samples to `[-1, 1]`. Only the edit
 * path needs it — the addon vets an edit source with `requireNormalizedPcm`
 * and everything else with `requireFinitePcm`, which takes any finite sample.
 * It applies to decoded files as much as to raw PCM: decoding does not
 * normalize, so a loud source comes back above 1.0 either way.
 */
export async function resolveAudioGenPcm(
  input: AudioGenAudioInput,
  name: AudioGenAudioInputName,
  { requireNormalized = false }: { requireNormalized?: boolean } = {}
): Promise<Float32Array> {
  switch (input.type) {
    case 'base64':
      return toStereoFloat32(Buffer.from(input.value, 'base64'), name, requireNormalized)
    case 'filePath': {
      const filePath = input.value
      if (!needsDecoding(filePath)) {
        return toStereoFloat32(await readRawPcmFile(filePath, name), name, requireNormalized)
      }
      await assertDecodableFileSize(filePath, name)
      return monoToStereo(await decodeMonoFloat32(filePath, name), name, requireNormalized)
    }
    default:
      throw new InvalidAudioInputError(`${name} must be a file path or raw PCM bytes`)
  }
}

export interface AudioGenAudioInputs {
  referenceAudio?: AudioGenAudioInput | undefined
  sourceAudio?: AudioGenAudioInput | undefined
}

export interface ResolvedAudioGenInputs {
  referenceAudio: Float32Array | undefined
  sourceAudio: Float32Array | undefined
}

export interface ResolveAudioGenInputsOptions {
  modelId: string
  logger: Logger
  /** Hold the source to `[-1, 1]`, which only an edit requires; a reference never is. */
  normalizedSource?: boolean
}

/**
 * Decode a run's reference and source audio concurrently. When both fail, the
 * source's failure is thrown and the reference's is logged, so neither
 * diagnostic is lost. A request that always carries a source (an edit) gets
 * it back decoded.
 */
export async function resolveAudioGenInputs(
  inputs: AudioGenAudioInputs & { sourceAudio: AudioGenAudioInput },
  options: ResolveAudioGenInputsOptions
): Promise<ResolvedAudioGenInputs & { sourceAudio: Float32Array }>
export async function resolveAudioGenInputs(
  inputs: AudioGenAudioInputs,
  options: ResolveAudioGenInputsOptions
): Promise<ResolvedAudioGenInputs>
export async function resolveAudioGenInputs(
  inputs: AudioGenAudioInputs,
  { modelId, logger, normalizedSource = false }: ResolveAudioGenInputsOptions
): Promise<ResolvedAudioGenInputs> {
  const [source, reference] = await Promise.allSettled([
    inputs.sourceAudio
      ? resolveAudioGenPcm(inputs.sourceAudio, 'sourceAudio', {
          requireNormalized: normalizedSource
        })
      : Promise.resolve(undefined),
    inputs.referenceAudio
      ? resolveAudioGenPcm(inputs.referenceAudio, 'referenceAudio')
      : Promise.resolve(undefined)
  ])
  const failures = [source, reference].filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (failures.length > 0) {
    for (const extra of failures.slice(1)) {
      logger.warn(
        `[audiogen] additional audio input failure for modelId=${modelId}: ${
          extra.reason instanceof Error ? extra.reason.message : String(extra.reason)
        }`
      )
    }
    throw failures[0]!.reason
  }
  return {
    referenceAudio: reference.status === 'fulfilled' ? reference.value : undefined,
    sourceAudio: source.status === 'fulfilled' ? source.value : undefined
  }
}

async function statInput(filePath: string) {
  try {
    return await fs.promises.stat(filePath)
  } catch (error: unknown) {
    throw new AudioFileNotFoundError(filePath, error)
  }
}

/**
 * The FFmpeg decoder buffers the whole input file before emitting PCM, so the
 * file itself is bounded up front: no encoded container for a clip within
 * `AUDIOGEN_INPUT_MAX_SECONDS` exceeds the size of that clip as raw stereo
 * Float32 PCM.
 */
async function assertDecodableFileSize(filePath: string, name: AudioGenAudioInputName) {
  const stats = await statInput(filePath)
  if (stats.size <= MAX_STEREO_BYTES) return
  throw new InvalidAudioInputError(
    `${name} (${filePath}) is ${Math.round(stats.size / 1_000_000)} MB; ` +
      `files over ${Math.round(MAX_STEREO_BYTES / 1_000_000)} MB cannot fit the ` +
      `${AUDIOGEN_INPUT_MAX_SECONDS} s limit and are rejected before decoding`
  )
}

/** Stream a raw PCM file into memory without blocking the event loop, capped by size. */
async function readRawPcmFile(filePath: string, name: AudioGenAudioInputName) {
  const stats = await statInput(filePath)
  assertWithinLimit(stats.size, MAX_STEREO_BYTES, STEREO_FRAME_BYTES, name, filePath)

  const chunks: Uint8Array[] = []
  let total = 0
  const stream = fs.createReadStream(filePath) as unknown as AsyncIterable<Uint8Array>
  for await (const chunk of stream) {
    total += chunk.byteLength
    assertWithinLimit(total, MAX_STEREO_BYTES, STEREO_FRAME_BYTES, name, filePath)
    chunks.push(chunk)
  }
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks as Buffer[], total)
}

async function decodeMonoFloat32(filePath: string, name: AudioGenAudioInputName) {
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    const stream = await decodeAudioToStream(filePath, 'f32le', {
      sampleRate: AUDIOGEN_INPUT_SAMPLE_RATE,
      maxDecodedBytes: MAX_DECODED_MONO_BYTES
    })
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength
      chunks.push(chunk)
    }
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === DECODED_AUDIO_LIMIT_EXCEEDED) {
      throw new InvalidAudioInputError(
        `${name} (${filePath}) is longer than the limit of ${AUDIOGEN_INPUT_MAX_SECONDS} s`,
        error
      )
    }
    throw new InvalidAudioInputError(`${name} could not be decoded from ${filePath}`, error)
  }
  if (total === 0 || total % FLOAT32_BYTES !== 0) {
    throw new InvalidAudioInputError(`${name} decoded to no usable audio from ${filePath}`)
  }
  return asFloat32(chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks as Buffer[], total))
}

function monoToStereo(
  mono: Float32Array,
  name: AudioGenAudioInputName,
  requireNormalized: boolean
) {
  if (mono.length === 0) {
    throw new InvalidAudioInputError(`${name} decoded to no usable audio`)
  }
  const stereo = new Float32Array(mono.length * AUDIOGEN_INPUT_CHANNELS)
  for (let frame = 0; frame < mono.length; frame++) {
    const sample = mono[frame]!
    if (!Number.isFinite(sample)) throw nonFiniteError(name)
    if (requireNormalized && (sample < -1 || sample > 1)) throw outOfRangeError(name, sample)
    stereo[frame * AUDIOGEN_INPUT_CHANNELS] = sample
    stereo[frame * AUDIOGEN_INPUT_CHANNELS + 1] = sample
  }
  return stereo
}

function toStereoFloat32(
  bytes: Uint8Array,
  name: AudioGenAudioInputName,
  requireNormalized: boolean
) {
  if (bytes.byteLength === 0 || bytes.byteLength % STEREO_FRAME_BYTES !== 0) {
    throw new InvalidAudioInputError(
      `${name} must be non-empty interleaved stereo ${AUDIOGEN_INPUT_SAMPLE_RATE} Hz Float32 PCM ` +
        `(byte length a multiple of ${STEREO_FRAME_BYTES}, got ${bytes.byteLength})`
    )
  }
  assertWithinLimit(bytes.byteLength, MAX_STEREO_BYTES, STEREO_FRAME_BYTES, name)
  const pcm = asFloat32(bytes)
  // One pass settles every sample-level invariant this input needs: at the
  // documented 600 s cap a second walk would be tens of millions of extra
  // comparisons.
  for (let index = 0; index < pcm.length; index++) {
    const sample = pcm[index]!
    if (!Number.isFinite(sample)) throw nonFiniteError(name)
    if (requireNormalized && (sample < -1 || sample > 1)) throw outOfRangeError(name, sample)
  }
  return pcm
}

/**
 * View the bytes as Float32 without copying when they are 4-byte aligned
 * (fresh Buffers from base64/file reads and `Buffer.concat` are); only a
 * misaligned pooled slice needs to be copied out.
 */
function asFloat32(bytes: Uint8Array) {
  if (bytes.byteOffset % FLOAT32_BYTES === 0) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / FLOAT32_BYTES)
  }
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

function assertWithinLimit(
  bytes: number,
  limit: number,
  frameBytes: number,
  name: AudioGenAudioInputName,
  filePath?: string
) {
  if (bytes <= limit) return
  const seconds = Math.round(bytes / frameBytes / AUDIOGEN_INPUT_SAMPLE_RATE)
  throw new InvalidAudioInputError(
    `${name}${filePath ? ` (${filePath})` : ''} is about ${seconds} s long; ` +
      `the limit is ${AUDIOGEN_INPUT_MAX_SECONDS} s`
  )
}

function nonFiniteError(name: AudioGenAudioInputName) {
  return new InvalidAudioInputError(`${name} must contain only finite samples`)
}

function outOfRangeError(name: AudioGenAudioInputName, sample: number) {
  return new InvalidAudioInputError(`${name} must contain samples in [-1, 1] (got ${sample})`)
}
