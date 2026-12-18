// Engine → native sample rate, the fallback for a run that produced no audio
// (the route prefers the rate the engine reports). One row per @qvac/tts-ggml
// engine that resamples; MOSS-SoundEffect emits 48 kHz, the other MOSS
// engines and Qwen3-TTS their native 24 kHz.
const ENGINE_SAMPLE_RATE: Record<string, number> = {
  chatterbox: 24000,
  supertonic: 44100,
  parler: 44100,
  cosyvoice3: 24000,
  audio8: 44100,
  moss: 24000,
  'moss-sfx': 48000,
  'moss-speech': 24000,
  'qwen3-tts': 24000
}

// 24 kHz matches OpenAI's documented pcm output (mono, 16-bit signed LE)
// and is the right default when the engine is unknown.
export const DEFAULT_SAMPLE_RATE = 24000

export function resolveSampleRate(config: Record<string, unknown> | undefined): number {
  if (!config) return DEFAULT_SAMPLE_RATE

  const explicit = config['sampleRate']
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return Math.floor(explicit)
  }

  const engine = config['ttsEngine']
  if (typeof engine === 'string') {
    const fromEngine = ENGINE_SAMPLE_RATE[engine.toLowerCase()]
    if (fromEngine) return fromEngine
  }

  return DEFAULT_SAMPLE_RATE
}

// Convert Int16 PCM samples (number[] from the SDK) into a tightly packed
// little-endian Buffer. Out-of-range values are clamped to the Int16 domain
// to match the SDK example utility (packages/sdk/examples/tts/utils.ts).
export function int16SamplesToBuffer(samples: number[]): Buffer {
  const buffer = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    const raw = samples[i] ?? 0
    const clamped = Math.max(-32768, Math.min(32767, Math.round(raw)))
    buffer.writeInt16LE(clamped, i * 2)
  }
  return buffer
}

// Build a 44-byte RIFF/WAVE header for 16-bit signed PCM, mono, at the given
// sample rate, followed by `dataLength` data bytes. Layout matches the
// canonical PCM WAV format used by the SDK example helpers.
export function buildWavHeader(
  dataLength: number,
  sampleRate: number,
  channels = 1,
  bitsPerSample = 16
): Buffer {
  const header = Buffer.alloc(44)
  const blockAlign = channels * (bitsPerSample / 8)

  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataLength, 4)
  header.write('WAVE', 8)

  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * blockAlign, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(bitsPerSample, 34)

  header.write('data', 36)
  header.writeUInt32LE(dataLength, 40)

  return header
}

// A streamed WAV cannot know its length up front. 0xFFFFFFFF in both size
// fields is the convention players and ffmpeg read as "until end of stream".
export function buildStreamingWavHeader(sampleRate: number): Buffer {
  const header = buildWavHeader(0, sampleRate)
  header.writeUInt32LE(0xffffffff, 4)
  header.writeUInt32LE(0xffffffff, 40)
  return header
}

export function buildWavBuffer(samples: number[], sampleRate: number): Buffer {
  const data = int16SamplesToBuffer(samples)
  const header = buildWavHeader(data.length, sampleRate)
  return Buffer.concat([header, data])
}
