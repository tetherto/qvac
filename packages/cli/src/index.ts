#!/usr/bin/env node
import { createRequire } from 'node:module'
import { deprecationNotice } from '@/deprecation'
import { route } from '@/route'
import { runSdkTools } from '@/sdk'

const next = route(process.argv.slice(2))

if (next.kind === 'version') {
  const pkg = createRequire(import.meta.url)('../package.json') as { version: string }
  process.stdout.write(`${pkg.version}\n`)
} else {
  if (next.kind === 'deprecated') process.stderr.write(deprecationNotice(next.args))
  await runSdkTools(next.args)
}
