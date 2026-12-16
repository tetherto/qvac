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
  const [first, second] = args
  // `qvac help` alone is not deprecated, so name the command `help` was asked about.
  const known = [first, first === 'help' ? second : undefined].filter(
    (arg): arg is string => arg !== undefined && COMMANDS.has(arg)
  )
  const command = known.length > 0 ? ` ${known.join(' ')}` : ''
  return (
    (command
      ? `warning: \`qvac${command}\` is deprecated and will be removed from @qvac/cli. `
      : 'warning: running the SDK tools as `qvac` is deprecated and will be removed from @qvac/cli. ') +
    `Run \`qvac sdk${command}\` instead.\n`
  )
}
