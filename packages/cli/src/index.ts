#!/usr/bin/env node
import { deprecationNotice, LEGACY_APP_NAME } from '@/deprecation'

process.stderr.write(deprecationNotice(process.argv.slice(2)))
if (!process.env['QVAC_APP_NAME']?.trim()) process.env['QVAC_APP_NAME'] = LEGACY_APP_NAME

// Not a literal, so typecheck does not need @qvac/sdk-tools built.
const tools: string = '@qvac/sdk-tools'
await import(tools)
