import test from 'brittle'
import Buffer from 'bare-buffer'
import os from 'bare-os'
import path from 'bare-path'
import { createAudioStream } from '@/utils/audio-input'
import { needsDecoding } from '@/utils/audio/decoder'

// Recordings from browsers (MediaRecorder), phones and the OpenAI
// transcription API's accepted uploads. Each must go through FFmpeg: read as
// raw PCM, a compressed file reaches the model as noise.
const COMPRESSED_RECORDINGS = [
  'chrome.webm',
  'chrome.weba',
  'safari.mp4',
  'firefox.ogg',
  'firefox.oga',
  'voice.opus',
  'iphone.m4a',
  'iphone.caf',
  'android.3gp',
  'clip.mka',
  'upload.mpeg',
  'upload.mpga',
  'studio.aiff',
  'studio.aif',
  'RECORDING.WEBM'
]

test('compressed recordings from browsers and phones are decoded', (t) => {
  for (const file of COMPRESSED_RECORDINGS) {
    t.ok(needsDecoding(file), `${file} is decoded`)
  }
})

test('raw PCM input is still read as is', (t) => {
  t.absent(needsDecoding('chunk.raw'), '.raw is not decoded')
  t.absent(needsDecoding('chunk.pcm'), '.pcm is not decoded')
})

test('a WebM recording is transcribed from its decoded PCM, not its file bytes', async (t) => {
  const file = path.join(os.cwd(), 'test', 'fixtures', 'tone-1s.webm')
  const stream = await createAudioStream({ type: 'filePath', value: file }, 's16le')
  const chunks: Buffer[] = []
  for await (const chunk of stream as unknown as AsyncIterable<Buffer>) chunks.push(chunk)
  const pcm = Buffer.concat(chunks)

  // One second of 16 kHz mono s16le, less the decoder's Opus pre-skip.
  const seconds = pcm.length / (16000 * Int16Array.BYTES_PER_ELEMENT)
  t.ok(seconds > 0.75 && seconds <= 1.01, `decoded ${seconds.toFixed(2)} s of PCM`)
  let peak = 0
  for (let index = 0; index + 1 < pcm.length; index += 2) {
    peak = Math.max(peak, Math.abs(pcm.readInt16LE(index)))
  }
  t.ok(peak > 1000, `the tone is audible (peak ${peak})`)
})
