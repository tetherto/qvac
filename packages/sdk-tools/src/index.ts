#!/usr/bin/env node

import { createRequire } from 'node:module'
import { Command } from 'commander'
import { registerBundleCommand } from '@/bundle-sdk/command'
import { registerConfigureCommand } from '@/configure/command'
import { registerDoctorCommand } from '@/doctor/command'
import { registerFitCommand } from '@/fit/command'
import { registerOpenAiCommand } from '@/openai/command'
import { registerServeCommand } from '@/serve/command'
import { registerStorageCommand } from '@/storage/command'
import { SDK_TOOLS_APP_NAME } from '@/app-name'
import { registerVerifyCommand } from '@/verify/command'

const require = createRequire(import.meta.url)
const pkg = require('../package.json') as { version: string }

function setupCli(): void {
  // sdk-tools keeps its own model links and stores, whatever project it runs in.
  // A blank value counts as unset, as the SDK and the KV cache sweeper read it.
  if (!process.env['QVAC_APP_NAME']?.trim()) process.env['QVAC_APP_NAME'] = SDK_TOOLS_APP_NAME

  const program = new Command()

  program
    .name('qvac-sdk')
    .description(
      'QVAC SDK command-line tools: OpenAI-compatible HTTP server, worker bundler, model fit, storage cleanup, doctor, configure and verify'
    )
    .version(pkg.version)

  registerBundleCommand(program)
  registerDoctorCommand(program)
  registerFitCommand(program)
  registerConfigureCommand(program)
  registerVerifyCommand(program)
  registerOpenAiCommand(program)
  registerServeCommand(program)
  registerStorageCommand(program)

  program.parse()
}

setupCli()
