// The measuring code's identity: the app's files, its build config, the packages pinned in the release build and
// the test-suite source that builds it. A stored release measurement is reused only while it is unchanged.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// The engine and the two addons the rounds run, pinned in the release build to their versions on its publish date.
// Pinning the whole @qvac tree breaks peer ranges (translation-nmtcpp wants another bare-fetch).
export const PINNED = [
  '@qvac/inference',
  '@qvac/infer-base',
  '@qvac/fabric',
  '@qvac/llm-llamacpp',
  '@qvac/embed-llamacpp'
]
// The ones the rounds cannot run without: a release whose tree lacks one cannot be built as it shipped.
export const REQUIRED = ['@qvac/inference', '@qvac/llm-llamacpp', '@qvac/embed-llamacpp']

export function probeHash() {
  const hash = createHash('sha256')
  for (const file of [
    'app/consumer.js',
    'app/test-definitions.js',
    'qvac.config.perf.json',
    'qvac-test.config.js',
    '../../metro.config.js'
  ])
    hash.update(readFileSync(new URL(file, import.meta.url)))
  hash.update(JSON.stringify({ PINNED, REQUIRED }))
  // The tree's id, which a sparse checkout of packages/sdk-e2e still has.
  hash.update(execFileSync('git', ['rev-parse', 'HEAD:packages/test-suite']).toString().trim())
  return hash.digest('hex').slice(0, 12)
}
