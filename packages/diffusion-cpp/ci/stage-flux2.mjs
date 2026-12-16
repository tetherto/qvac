import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The 40 Core ML files already have registry S3 keys. The four companion
// files live in QVAC's replicated registry. Mirror them under the same
// temporary mobile prefix before the regular manifest presigner runs.
export async function stageCompanions(manifest, prefix) {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  execFileSync(
    'pnpm',
    ['install', '--frozen-lockfile', '--ignore-scripts', '--filter', '@qvac/registry-client...'],
    { cwd: root, stdio: 'inherit' }
  )
  const { QVACRegistryClient } = await import('../../registry-server/client/index.js')
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP, 'flux2-'))
  const client = new QVACRegistryClient({ storage: join(dir, 'registry') })
  try {
    const { models } = JSON.parse(readFileSync(manifest, 'utf8'))
    for (const [name, entry] of Object.entries(models)) {
      if (!entry.registryPath) continue
      if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name)) throw new Error('Invalid asset name')
      const file = join(dir, name)
      // "hf" is the registry index key. Bytes come from QVAC Hyperblobs.
      await client.downloadModel(entry.registryPath, 'hf', { outputFile: file, timeout: 900000 })
      const hash = createHash('sha256')
      for await (const block of createReadStream(file)) hash.update(block)
      if (statSync(file).size !== entry.bytes || hash.digest('hex') !== entry.sha256) {
        throw new Error('Registry integrity mismatch for ' + name)
      }
      const url = 's3://' + process.env.MODEL_S3_BUCKET + '/' + prefix + name
      execFileSync('aws', ['s3', 'cp', file, url, '--region', 'us-west-2', '--only-show-errors'])
      rmSync(file)
    }
  } finally {
    await client.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
