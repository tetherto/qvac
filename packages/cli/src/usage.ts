// The SDK tools @qvac/cli 0.23 and earlier also ran at the top level.
const SDK_COMMANDS = new Set([
  'bundle',
  'configure',
  'doctor',
  'fit',
  'openai',
  'serve',
  'storage',
  'verify'
])

export const HELP_ARGS = new Set(['help', '--help', '-h'])

export const HELP = `Usage: qvac [options] [command]

QVAC command-line tool

Options:
  -V, --version   output the version number
  -h, --help      display help for command

Commands:
  sdk <command>   run the SDK tools: serve, bundle, fit, doctor and more (see \`qvac sdk --help\`)
`

// Names only a known SDK command, so a mistyped key or other argument never reaches the terminal.
export function usageError(args: readonly string[]): string {
  const [first, second] = args
  const help = first !== undefined && HELP_ARGS.has(first)
  const command = help ? second : first
  if (command !== undefined && SDK_COMMANDS.has(command)) {
    // `qvac sdk --help <command>` shows the top-level help, so point at the command's own.
    if (help) return `error: \`qvac ${first} ${command}\` is now \`qvac sdk ${command} --help\`.\n`
    const rest = args.length > 1 ? ', with the same arguments' : ''
    return `error: \`qvac ${command}\` is now \`qvac sdk ${command}\`${rest}.\n`
  }
  return 'error: unknown command. Run `qvac --help` to see the commands.\n'
}
