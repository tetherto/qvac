import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../../workflows/publish-swift.yml', import.meta.url), 'utf8')
function job(name) {
  const match = new RegExp(
    `^  ${name}:\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:|$(?![\\s\\S]))`,
    'm'
  ).exec(source)
  assert.ok(match, `missing Swift ${name} job`)
  return match[1]
}

function requireOrder(section, ...patterns) {
  let previous = -1
  for (const pattern of patterns) {
    const position = section.search(pattern)
    assert.notEqual(position, -1, `missing Swift release step: ${pattern}`)
    assert.ok(position > previous, `out of order Swift release step: ${pattern}`)
    previous = position
  }
}

test('Swift build and tests cannot publish or request OIDC; only tested artifacts reach the protected publisher', () => {
  const build = job('build')
  const publish = job('publish')
  assert.match(build, /permissions:\n      contents: read/)
  assert.doesNotMatch(
    build,
    /contents: write|id-token:|attestations:|environment:|gh release upload|install-missing-prebuilds/
  )
  assert.match(build, /release-dependencies\.mjs install/)
  assert.match(build, /assemble-release\.mjs[^\n]*--local-artifacts/)
  requireOrder(
    build,
    /^ +node scripts\/check-release-consumer\.mjs .* --local$/m,
    /^ +node ci\/release-artifacts\.mjs manifest build\/release$/m,
    /^ +- uses: tetherto\/qvac-actions\/upload-artifact@/m
  )
  assert.match(publish, /needs: build/)
  assert.match(publish, /needs\.build\.result == 'success'/)
  assert.match(publish, /environment: swift/)
  assert.match(publish, /contents: write/)
  assert.match(publish, /id-token: write/)
  assert.match(publish, /artifact-ids: \$\{\{ needs\.build\.outputs\.artifact-id \}\}/)
  requireOrder(
    publish,
    /^ +run: node packages\/sdk-swift\/ci\/release-artifacts\.mjs verify /m,
    /^ +- uses: actions\/attest@/m,
    /^ +run: node packages\/sdk-swift\/ci\/release-artifacts\.mjs publish /m
  )
  assert.match(publish, /subject-path: \|\n +[^\n]+\.zip\n +[^\n]+-SHA256SUMS\n/)
  assert.doesNotMatch(publish, /npm (install|ci|run)|swift build|xcodebuild|unzip|ditto|--clobber/)
})
