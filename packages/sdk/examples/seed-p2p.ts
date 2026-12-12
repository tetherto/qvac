import { downloadAsset } from '@qvac/sdk'

// Seeding works only for Hyperdrive sources: pass one as pear://<key>/<path>.
// Registry models (the exported constants) are refused with SEEDING_NOT_SUPPORTED.
const assetSrc = process.argv[2]
if (!assetSrc?.startsWith('pear://')) {
  console.error('Usage: seed-p2p <pear://key/path/to/model.gguf>')
  process.exit(1)
}

await downloadAsset({
  assetSrc,
  seed: true,
  onProgress: (p) => {
    const mb = (n: number) => (n / 1e6).toFixed(1)
    const line = `▸ Downloading ${p.percentage.toFixed(0)}% (${mb(p.downloaded)}/${mb(p.total)} MB)`
    process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`)
    if (p.percentage >= 100) process.stderr.write('\n')
  }
})
  .then(() => {
    console.log('▸ Model downloaded and seeding started!')
    console.log('▸ Seeding service is running... Press Ctrl+C to stop')
  })
  .catch((error) => {
    console.error('✖', error)
    process.exit(1)
  })

process.on('SIGINT', () => {
  console.log('\n▸ Seeding service stopped')
  process.exit(0)
})

process.stdin.resume()
