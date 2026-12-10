const COMMANDS = new Set([
  'bundle',
  'configure',
  'doctor',
  'fit',
  'help',
  'openai',
  'serve',
  'storage',
  'verify'
])

// Names only a known subcommand, so a mistyped key or other argument never reaches the terminal.
export function deprecationNotice(args: readonly string[]): string {
  const first = args[0]
  const command = first !== undefined && COMMANDS.has(first) ? ` ${first}` : ''
  return (
    `warning: \`qvac${command}\` is deprecated and will be removed from @qvac/cli. ` +
    `Install @qvac/sdk-tools and run \`qvac-sdk${command}\` instead.\n`
  )
}

// The commands ran as the app @qvac/cli, so its model links and KV caches stay in use.
export const LEGACY_APP_NAME = '@qvac/cli'
