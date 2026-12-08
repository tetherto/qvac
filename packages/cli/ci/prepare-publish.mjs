#!/usr/bin/env node
// cli's publish target. The checks' install rewrites package.json (sdk-source:workspace saves @qvac/sdk-tools as
// file:../sdk-tools), so the committed manifest is restored first. On GitHub Packages, when @qvac/sdk-tools publishes
// in the same run, @qvac/sdk-tools becomes an npm alias of that run's @tetherto/sdk-tools-mono, so the -mono forwarder
// runs the tools it was built beside.

import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { distTag, publishVersion } from '../../../.github/actions/gpr-publish/gpr-publish.mjs'

const cli = fileURLToPath(new URL('..', import.meta.url))
const env = process.env
execFileSync('git', ['checkout', 'HEAD', '--', 'package.json'], { cwd: cli, stdio: 'inherit' })
if (env.PUBLISH_REGISTRY !== 'gpr') process.exit(0)

const projects = JSON.parse(env.PUBLISH_PROJECTS || '[]')
if (!projects.includes('@qvac/sdk-tools')) {
  const range = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')).dependencies[
    '@qvac/sdk-tools'
  ]
  let published = ''
  try {
    published = execFileSync('npm', ['view', `@qvac/sdk-tools@${range}`, 'version'], {
      encoding: 'utf8'
    }).trim()
  } catch {}
  if (!published) {
    throw new Error(`no @qvac/sdk-tools@${range} on npm; publish @qvac/sdk-tools in the same run`)
  }
  console.log('@qvac/sdk-tools does not publish in this run; the committed range stays')
  process.exit(0)
}
const tools = JSON.parse(readFileSync(join(cli, '..', 'sdk-tools', 'package.json'), 'utf8'))
const tag = distTag({
  tag: env.PUBLISH_TAG,
  event: env.GITHUB_EVENT_NAME,
  refName: env.GITHUB_REF_NAME
})
const version = publishVersion({ version: tools.version, tag, runId: env.GITHUB_RUN_ID })
// The tools' row publishes beside this one, so the pin waits for that version; a failed tools publish fails this one
// instead of shipping a pin to nothing.
const [owner] = (env.GITHUB_REPOSITORY || '').split('/')
const versions = `https://api.github.com/orgs/${owner}/packages/npm/sdk-tools-mono/versions?per_page=100`
for (let i = 0; ; i++) {
  const res = await fetch(versions, { headers: { authorization: `Bearer ${env.GH_TOKEN}` } })
  if (res.ok && (await res.json()).some((v) => v.name === version)) break
  if (i === 40) throw new Error(`@tetherto/sdk-tools-mono@${version} did not reach GitHub Packages`)
  console.log(`Waiting for @tetherto/sdk-tools-mono@${version} (${res.status})`)
  await new Promise((resolve) => setTimeout(resolve, 15000))
}
const manifestPath = join(cli, 'package.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
manifest.dependencies['@qvac/sdk-tools'] = `npm:@tetherto/sdk-tools-mono@${version}`
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Pinned @qvac/sdk-tools -> ${manifest.dependencies['@qvac/sdk-tools']}`)
