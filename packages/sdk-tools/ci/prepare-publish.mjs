#!/usr/bin/env node
// sdk-tools' publish target: on GitHub Packages the tools run as @tetherto/sdk-tools-mono against @tetherto/sdk-mono, with the
// tetherto bin and program name, rewritten here before publishing.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.env.PUBLISH_REGISTRY !== 'gpr') process.exit(0)
const cli = fileURLToPath(new URL('..', import.meta.url))
// The committed manifest: sdk-source:workspace, which built this dist, pointed @qvac/sdk at the checkout.
execFileSync('git', ['checkout', 'HEAD', '--', 'package.json'], { cwd: cli, stdio: 'inherit' })
const SDK = '@tetherto/sdk-mono'
const TOOLS = '@tetherto/sdk-tools-mono'
const rewrites = {
  'src/bundle-sdk/constants.js': [['@qvac/sdk', SDK]],
  'src/bundle-sdk/index.js': [
    ["'@qvac'", "'@tetherto'"],
    ["'sdk'", "'sdk-mono'"],
    ['@qvac/sdk', SDK]
  ],
  'package.json': [['"qvac-sdk": "./src/index.js"', '"tetherto-sdk": "./src/index.js"']],
  'src/index.js': [[".name('qvac-sdk')", ".name('tetherto-sdk')"]],
  'src/errors.js': [['@qvac/sdk-tools', TOOLS]],
  'src/bundle-sdk/entry-gen.js': [['npx qvac-sdk', 'npx tetherto-sdk']]
}
for (const [file, pairs] of Object.entries(rewrites)) {
  const path = join(cli, file)
  if (!existsSync(path)) continue
  let text = readFileSync(path, 'utf8')
  for (const [from, to] of pairs) text = text.replaceAll(from, to)
  writeFileSync(path, text)
  console.log(`Updated ${file}`)
}
