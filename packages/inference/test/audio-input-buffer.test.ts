import test from 'brittle'
import Buffer from 'bare-buffer'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { createAudioStream } from '@/utils/audio-input'

async function readPcm(type: 'base64' | 'filePath', value: string) {
  const stream = await createAudioStream({ type, value }, 's16le')
  const chunks: Buffer[] = []
  for await (const chunk of stream as unknown as AsyncIterable<Buffer>) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function wav(sampleRate: number, samples: Buffer) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + samples.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(samples.length, 40)
  return Buffer.concat([header, samples])
}

test('a file passed as bytes gives the same PCM as its path', async (t) => {
  const file = path.join(os.cwd(), 'test', 'fixtures', 'tone-1s.webm')
  const fromPath = await readPcm('filePath', file)
  const fromBytes = await readPcm('base64', fs.readFileSync(file).toString('base64'))
  t.ok(fromBytes.equals(fromPath))
})

test('a WAV passed as bytes is decoded unless it already holds 16 kHz mono samples', async (t) => {
  const second = Buffer.alloc(48000 * 2)
  const resampled = await readPcm('base64', wav(48000, second).toString('base64'))
  t.ok(Math.abs(resampled.length - 32000) < 200, `one second is ${resampled.length} bytes`)

  const ready = wav(16000, second)
  t.ok((await readPcm('base64', ready.toString('base64'))).equals(ready), 'left as it is')
})

test('an MP3 without an ID3 tag is decoded, raw samples that start like one are not', async (t) => {
  // A silent 128 kbps, 44.1 kHz frame: 417 bytes, 1152 samples.
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0x64])
  const mp3 = Buffer.concat(Array.from({ length: 100 }, () => frame))
  const pcm = await readPcm('base64', mp3.toString('base64'))
  const seconds = pcm.length / 32000
  t.ok(seconds > 2 && seconds < 2.7, `decoded ${seconds.toFixed(2)} s of PCM`)

  const raw = Buffer.concat([frame, Buffer.alloc(32000)])
  t.ok((await readPcm('base64', raw.toString('base64'))).equals(raw), 'left as it is')
})
