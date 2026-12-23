'use strict'

/**
 * Shows the silent time after a download's progress reaches 100%.
 *
 * Progress counts blocks as they land in the corestore. The output file is written
 * by a separate read stream that falls behind, so part of the file is still missing
 * when progress is complete. It is written afterwards, and a caller that verifies
 * the file then reads all of it again. Neither step reports progress.
 *
 * Usage: node download-write-lag.js
 *
 * A desktop keeps the silent time near a second: the file trails by half during the
 * download and catches up at the end. A phone does not catch up. With this model on
 * an Android phone (Exynos 990, Wi-Fi at 12.5 MB/s): 581 of 1281 MB in the file at
 * 100%, then 5.3 s of writing and 2.7 s of SHA-256.
 */

const path = require('path')
const fs = require('fs')
const os = require('os')
const crypto = require('crypto')
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') })

const { QVACRegistryClient } = require('../index')

// Qwen3.5-2B-Q4_K_M.gguf, the weight the QVAC app downloads first (~1.28 GB, 19545 blocks)
const QWEN_3_5_2B_Q4_K_M = {
  coreKey: '6309722b3460d91d38ad7526875ecfa29183245826b717949c55ba443093d963',
  blockOffset: 2591565,
  blockLength: 19545,
  byteOffset: 169829493834,
  byteLength: 1280835840,
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223'
}

const MB = 1e6

function sizeOf(file) {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

// lunte-disable-next-line require-await
async function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)

    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function downloadWriteLagExample() {
  const tmpStorage = path.join(os.tmpdir(), `qvac-registry-write-lag-${Date.now()}`)
  const client = new QVACRegistryClient({
    registryCoreKey: process.env.QVAC_REGISTRY_CORE_KEY,
    storage: tmpStorage
  })

  console.log('Using temporary storage:', tmpStorage)
  await client.ready()

  const outputFile = path.join(process.cwd(), 'downloaded', 'Qwen3.5-2B-Q4_K_M.gguf')
  const total = QWEN_3_5_2B_Q4_K_M.byteLength

  console.log(`\nDownloading blob directly (${(total / MB).toFixed(0)} MB)...`)
  console.log('progress   arrived   in the file')

  let nextStep = 10
  let lastProgressAt = 0
  let inFileAtLastProgress = 0

  await client.downloadBlob(QWEN_3_5_2B_Q4_K_M, {
    timeout: 60000,
    outputFile,
    onProgress: ({ downloaded }) => {
      const percentage = Math.floor((downloaded / total) * 100)
      if (percentage < nextStep) return
      nextStep = percentage - (percentage % 10) + 10

      const inFile = sizeOf(outputFile)
      const arrived = (downloaded / MB).toFixed(0).padStart(5)
      console.log(
        `${String(percentage).padStart(7)}%  ${arrived} MB  ${(inFile / MB).toFixed(0).padStart(8)} MB`
      )

      if (downloaded >= total) {
        lastProgressAt = Date.now()
        inFileAtLastProgress = inFile
      }
    }
  })
  const writeMs = Date.now() - lastProgressAt
  console.log(`[TIMING] downloadBlob() resolved ${writeMs}ms after the last progress event`)

  const tChecksum = Date.now()
  const checksum = await computeSha256(outputFile)
  const checksumMs = Date.now() - tChecksum
  console.log(`[TIMING] SHA-256 of the file took ${checksumMs}ms`)
  console.log(`Checksum ${checksum === QWEN_3_5_2B_Q4_K_M.sha256 ? 'matches' : 'DOES NOT match'}`)

  console.log('\n--- Summary ---')
  console.log(
    `In the file when progress reached 100%: ${(inFileAtLastProgress / MB).toFixed(0)} of ${(total / MB).toFixed(0)} MB`
  )
  console.log(`Finishing the file after 100%:          ${writeMs}ms`)
  console.log(`Verifying the file after that:          ${checksumMs}ms`)
  console.log(`Silent time a caller sees after 100%:   ${writeMs + checksumMs}ms`)

  await client.close()
}

downloadWriteLagExample().catch(console.error)
