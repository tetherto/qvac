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
    (command
      ? `warning: \`qvac${command}\` is deprecated and will be removed from @qvac/cli. `
      : 'warning: running the SDK tools as `qvac` is deprecated and will be removed from @qvac/cli. ') +
    `Run \`qvac sdk${command}\` instead.\n`
  )
}
