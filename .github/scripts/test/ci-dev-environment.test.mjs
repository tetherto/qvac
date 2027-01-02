// PR and branch code runs as the ci-dev environment, whose AWS role reads the release caches and writes only its own
// bucket; release builds and the cache warmer run as release. IAM tells the two roles apart only by the environment
// in the OIDC subject, so a job that runs PR code in release could assume the release role and poison what a
// release restores (QVAC-29950).
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { cacheBuckets } from '../../actions/setup-vulkan/setup-vulkan.mjs'
import { s3Sources } from '../../actions/vcpkg-cache-setup/vcpkg-cache-setup.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (file) => readFileSync(join(root, '.github/workflows', file), 'utf8')

// Jobs in a workflow file as name -> text, split on two-space job keys under `jobs:`.
function jobs(file) {
  const text = read(file)
  const parts = text.slice(text.indexOf('\njobs:\n')).split(/^ {2}([A-Za-z0-9_-]+):\n/m).slice(1)
  const out = {}
  for (let i = 0; i < parts.length; i += 2) out[parts[i]] = parts[i + 1]
  return out
}

// Guards every trusted rule needs, as the cache policy in ci-trust-policy.test.mjs requires of env.TRUSTED.
const GUARDS = [
  'inputs.trusted',
  "inputs.ref == ''",
  "inputs.repository == ''",
  "github.event_name != 'workflow_run'",
  "github.event_name != 'pull_request_target'",
  "github.event_name != 'pull_request'",
  "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
]

test('s3Sources: a trusted run writes the release cache', () => {
  assert.equal(
    s3Sources({ bucket: 'rel', platform: 'linux', arch: 'x64', trusted: true, devBucket: 'dev' }),
    'clear;x-aws,s3://rel/vcpkg-cache/linux-x64/,readwrite'
  )
})

test('s3Sources: an untrusted run reads the release cache and writes only the dev bucket', () => {
  assert.equal(
    s3Sources({ bucket: 'rel', platform: 'linux', arch: 'x64', devBucket: 'dev' }),
    'clear;x-aws,s3://rel/vcpkg-cache/linux-x64/,read;x-aws,s3://dev/vcpkg-cache/linux-x64/,readwrite'
  )
})

test('s3Sources: an untrusted run never falls back to writing the release cache', () => {
  assert.throws(() => s3Sources({ bucket: 'rel', platform: 'linux', arch: 'x64' }), /needs dev-bucket/)
  assert.throws(() => s3Sources({ bucket: 'rel', platform: 'linux', arch: 'x64', devBucket: 'rel' }), /must not be/)
  assert.throws(() => s3Sources({ bucket: 'rel', platform: 'linux;x', arch: 'x64', devBucket: 'dev' }), /invalid/)
})

test('cacheBuckets tries the release cache first, then the fallback, each once', () => {
  assert.deepEqual(cacheBuckets({ CACHE_BUCKET: 'rel', FALLBACK_BUCKET: 'dev' }), ['rel', 'dev'])
  assert.deepEqual(cacheBuckets({ CACHE_BUCKET: 'rel', FALLBACK_BUCKET: '' }), ['rel'])
  assert.deepEqual(cacheBuckets({ CACHE_BUCKET: 'rel', FALLBACK_BUCKET: 'rel' }), ['rel'])
  assert.deepEqual(cacheBuckets({}), [])
})

// The environment and env.TRUSTED of one job must be the same rule, so the role and the cache writes agree.
function trustRule(file, job) {
  const text = jobs(file)[job]
  const env = /\n {4}environment: \$\{\{ \((.+)\) && 'release' \|\| 'ci-dev' \}\}\n/.exec(text)?.[1]
  const trusted = /\n {6}TRUSTED: \$\{\{ (.+) \}\}\n/.exec(text)?.[1]
  assert.ok(env, `${file} ${job}: environment is not chosen by a trust rule`)
  assert.equal(env, trusted, `${file} ${job}: environment and env.TRUSTED differ`)
  for (const guard of GUARDS) assert.ok(env.includes(guard), `${file} ${job}: trust rule lacks ${guard}`)
  return env
}

test('_build.yml and _cpp-tests.yml use release only on a trusted run', () => {
  assert.match(trustRule('_build.yml', 'build'), /startsWith\(github\.ref, 'refs\/heads\/release-'\)/)
  trustRule('_cpp-tests.yml', 'tests')
})

test('only the release and cache-warm callers pass trusted to _build.yml', () => {
  const callers = readdirSync(join(root, '.github/workflows'))
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) => Object.entries(jobs(f)).map(([name, job]) => ({ f, name, job })))
    .filter(({ job }) => /uses: \.\/\.github\/workflows\/_build\.yml/.test(job))
  const trusted = [...new Set(callers.filter(({ job }) => /\n {6}trusted: true\n/.test(job)).map(({ f }) => f))]
  assert.deepEqual(trusted.sort(), ['cache-warm.yml', 'publish-gpr.yml', 'publish-npm.yml'])
  assert.ok(callers.length > trusted.length, 'no untrusted caller found')
})

test('jobs that run PR or branch code with AWS use ci-dev', () => {
  for (const file of ['_cpp-lint.yml', '_desktop.yml', '_mobile.yml', 'sdk-e2e.yml']) {
    const aws = Object.entries(jobs(file)).filter(([, job]) => /role-to-assume:/.test(job))
    assert.ok(aws.length >= 1, `${file}: no job assumes an AWS role; this list is stale`)
    for (const [name, job] of aws) assert.match(job, /\n {4}environment: ci-dev\n/, `${file} ${name}`)
  }
})

test('every s3 vcpkg cache writes the dev bucket unless the run is trusted', () => {
  for (const file of ['_build.yml', '_cpp-lint.yml']) {
    const steps = read(file)
      .split(/\n {6}- /)
      .filter((s) => /uses: \.\/\.github\/actions\/vcpkg-cache-setup/.test(s) && /mode: s3/.test(s))
    assert.ok(steps.length >= 1, `${file}: no s3 vcpkg cache step`)
    for (const step of steps) {
      assert.match(step, /dev-bucket: \$\{\{ secrets\.CI_CACHE_S3_BUCKET \}\}/, file)
      const trusted = /trusted: (.+)/.exec(step)?.[1]
      assert.ok(!trusted || trusted === '${{ env.TRUSTED }}', `${file}: s3 cache trusted comes from ${trusted}`)
    }
  }
})

test('the Vulkan archive reaches the release bucket only from a trusted run', () => {
  const build = jobs('_build.yml').build
  assert.match(
    build,
    /BUCKET: \$\{\{ env\.TRUSTED == 'true' && secrets\.MODEL_S3_BUCKET \|\| secrets\.CI_CACHE_S3_BUCKET \}\}/
  )
  assert.match(build, /fallback-bucket: \$\{\{ env\.TRUSTED != 'true' && secrets\.CI_CACHE_S3_BUCKET \|\| '' \}\}/)
})
