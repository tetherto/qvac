import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { extname } from 'node:path'
import { removePrivateTempFile } from '@/serve/lib/temp-file'
import { writeTempAudio } from '@/serve/lib/temp-audio'

async function extensionFor(meta: { filename: string; mimetype: string } | undefined) {
  const path = await writeTempAudio(Buffer.from('x'), meta)
  try {
    return extname(path)
  } finally {
    await removePrivateTempFile(path)
  }
}

describe('writeTempAudio', () => {
  it('names a browser Blob upload, which has no extension, by its media type', async () => {
    // MediaRecorder uploads are named `blob`; the type, with codec parameters,
    // is the only hint, and a recording with a camera track is video/*.
    for (const [mimetype, ext] of [
      ['video/webm', '.webm'],
      ['video/webm;codecs=vp8,opus', '.webm'],
      ['video/mp4', '.mp4'],
      ['audio/webm;codecs=opus', '.webm'],
      ['audio/mp4', '.mp4'],
      ['Audio/Ogg; codecs=opus', '.ogg'],
      ['audio/x-wav', '.wav']
    ] as const) {
      assert.equal(await extensionFor({ filename: 'blob', mimetype }), ext, mimetype)
    }
  })

  it('keeps the extension of a named upload', async () => {
    assert.equal(await extensionFor({ filename: 'memo.m4a', mimetype: 'video/mp4' }), '.m4a')
  })

  it('falls back to .bin, which the SDK reads as raw PCM, for an unknown type', async () => {
    assert.equal(
      await extensionFor({ filename: 'blob', mimetype: 'application/octet-stream' }),
      '.bin'
    )
    assert.equal(await extensionFor(undefined), '.bin')
  })
})
