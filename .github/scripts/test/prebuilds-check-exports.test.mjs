import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { providerDirs } from '../../actions/prebuilds-check-exports/prebuilds-check-exports.mjs'

test('prebuild symbol checks include the linked workspace provider build', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'provider-exports-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const workdir = join(root, 'consumer')
  const consumerScope = join(workdir, 'node_modules', '@qvac')
  const provider = join(root, 'fabric')
  const artifact = join(provider, 'prebuilds', 'linux-arm64')
  const workspacePrebuilds = join(provider, 'node_modules', '@qvac', 'fabric-linux-arm64', 'prebuilds')
  const publishedPrebuilds = join(consumerScope, 'fabric-linux-arm64', 'prebuilds')
  for (const dir of [artifact, workspacePrebuilds, publishedPrebuilds]) {
    mkdirSync(dir, { recursive: true })
  }
  symlinkSync(provider, join(consumerScope, 'fabric'), 'junction')
  symlinkSync(artifact, join(workspacePrebuilds, 'linux-arm64'), 'junction')

  assert.deepEqual(providerDirs(workdir, '@qvac/fabric'), [
    realpathSync(workspacePrebuilds),
    realpathSync(artifact),
    realpathSync(publishedPrebuilds)
  ])
})
