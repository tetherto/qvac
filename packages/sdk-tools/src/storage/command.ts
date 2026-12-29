import type { Command } from 'commander'
import { handleError } from '@/errors'
import type { RunStorageOptions } from '@/storage/index'
import { sdkCommand } from '@/cli/command-name'

export function registerStorageCommand(program: Command): void {
  const storage = program
    .command('storage')
    .description(
      'List the apps that keep QVAC storage on this machine, and remove what is no longer used'
    )
    .option('--json', 'Output the result as JSON')
    .addHelpText(
      'after',
      `
Model files are shared by every app. Each app links the models it uses, and a
model leaves the disk only once no app links it.

Examples:
  ${sdkCommand('storage')}
  ${sdkCommand('storage remove-app my-old-app')}
  ${sdkCommand('storage remove-model 5b8aae816570a09d_Qwen3-0.6B-Q4_0.gguf')}
  ${sdkCommand('storage remove-partials')}`
    )
    .action(async (options: { json?: boolean }) => {
      await run({ params: { action: 'list' }, json: options.json })
    })

  storage
    .command('remove-app')
    .description("Remove an app's model links, KV caches and registry stores")
    .argument('<appName>', 'The app, as the listing names it')
    .option('--force', 'Also act while the app is running; loaded models stay')
    .option('--json', 'Output the result as JSON')
    .action(async (appName: string, options: { force?: boolean; json?: boolean }) => {
      await run({
        params: { action: 'removeApp', appName, force: options.force === true },
        json: options.json
      })
    })

  storage
    .command('remove-model')
    .description('Remove a model for every app')
    .argument('<model>', 'The model, as the listing names it')
    .option('--models-dir <dir>', "The model's models folder, as the listing gives it")
    .option('--force', 'Also drop the links of running apps; loaded models stay')
    .option('--json', 'Output the result as JSON')
    .action(
      async (model: string, options: { modelsDir?: string; force?: boolean; json?: boolean }) => {
        await run({
          params: {
            action: 'removeModel',
            model,
            ...(options.modelsDir !== undefined && { modelsDir: options.modelsDir }),
            force: options.force === true
          },
          json: options.json
        })
      }
    )

  storage
    .command('remove-partials')
    .description('Remove partial downloads that nobody is writing')
    .option('--json', 'Output the result as JSON')
    .action(async (options: { json?: boolean }) => {
      await run({ params: { action: 'removePartials' }, json: options.json })
    })
}

async function run(options: RunStorageOptions): Promise<void> {
  try {
    const { runStorage } = await import('@/storage/index')
    await runStorage(options)
  } catch (error: unknown) {
    handleError(error)
    process.exit(1)
  }
}
