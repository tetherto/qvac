#!/usr/bin/env node
import { createRequire } from 'node:module'
import { deprecationNotice, LEGACY_APP_NAME } from '@/deprecation'

const args = process.argv.slice(2)
process.stderr.write(deprecationNotice(args))

// sdk-tools would print its own version, so the installed @qvac/cli answers itself.
if (args.length === 1 && (args[0] === '--version' || args[0] === '-V')) {
  const pkg = createRequire(import.meta.url)('../package.json') as { version: string }
  process.stdout.write(`${pkg.version}\n`)
  process.exit(0)
}

if (!process.env['QVAC_APP_NAME']?.trim()) process.env['QVAC_APP_NAME'] = LEGACY_APP_NAME

// Not a literal, so typecheck does not need @qvac/sdk-tools built.
const tools: string = '@qvac/sdk-tools'
await import(tools)
