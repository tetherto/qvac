#!/usr/bin/env node

import { createRequire } from 'node:module'
import { Command } from 'commander'
import { registerAppCommand, runAppCli } from '@/app/command'
import { registerBundleCommand } from '@/bundle-sdk/command'
import { registerConfigureCommand } from '@/configure/command'
import { registerDoctorCommand } from '@/doctor/command'
import { registerFitCommand } from '@/fit/command'
import { registerOpenAiCommand } from '@/openai/command'
import { registerServeCommand } from '@/serve/command'
import { registerStorageCommand } from '@/storage/command'
import { CLI_APP_NAME } from '@/app-name'
import { registerVerifyCommand } from '@/verify/command'

const require = createRequire(import.meta.url)
const pkg = require('../package.json') as { version: string }

function setupCli(): void {
  // The CLI keeps its own model links and stores, whatever project it runs in.
  // A blank value counts as unset, as the SDK and the KV cache sweeper read it.
  if (!process.env['QVAC_APP_NAME']?.trim()) process.env['QVAC_APP_NAME'] = CLI_APP_NAME

  const program = new Command()

  program
    .name('qvac')
    .description('Command-line interface for the QVAC ecosystem')
    .version(pkg.version)

  registerBundleCommand(program)
  registerDoctorCommand(program)
  registerFitCommand(program)
  registerConfigureCommand(program)
  registerVerifyCommand(program)
  registerOpenAiCommand(program)
  registerServeCommand(program)
  registerStorageCommand(program)
  registerAppCommand(program)

  program.parse()
}

const [command, ...args] = process.argv.slice(2)
if (command === 'app') void runAppCli(args)
else setupCli()
