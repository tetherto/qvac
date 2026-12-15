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
  assert.ok(
    build.indexOf('check-release-consumer.mjs') <
      build.indexOf('uses: tetherto/qvac-actions/upload-artifact@')
  )
  assert.match(publish, /needs: build/)
  assert.match(publish, /needs\.build\.result == 'success'/)
  assert.match(publish, /environment: swift/)
  assert.match(publish, /contents: write/)
  assert.match(publish, /id-token: write/)
  assert.match(publish, /artifact-ids: \$\{\{ needs\.build\.outputs\.artifact-id \}\}/)
  assert.ok(
    publish.indexOf('release-artifacts.mjs verify') < publish.indexOf('uses: actions/attest@')
  )
  assert.ok(
    publish.indexOf('uses: actions/attest@') < publish.indexOf('release-artifacts.mjs publish')
  )
  assert.doesNotMatch(publish, /npm (install|ci|run)|swift build|xcodebuild|unzip|ditto|--clobber/)
})
