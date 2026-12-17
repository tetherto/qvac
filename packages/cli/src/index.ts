#!/usr/bin/env node
import { createRequire } from 'node:module'
import { route } from '@/route'
import { runSdkTools } from '@/sdk'
import { HELP } from '@/usage'

const next = route(process.argv.slice(2))

if (next.kind === 'sdk') {
  await runSdkTools(next.args)
} else if (next.kind === 'help') {
  process.stdout.write(HELP)
} else if (next.kind === 'version') {
  const pkg = createRequire(import.meta.url)('../package.json') as { version: string }
  process.stdout.write(`${pkg.version}\n`)
} else {
  process.stderr.write(next.message)
  process.exitCode = 1
}
