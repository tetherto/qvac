// How the user ran the tools: `qvac-sdk` directly, or `qvac sdk` from @qvac/cli.
let commandName = 'qvac-sdk'

export function setCommandName(name: string): void {
  commandName = name
}

// The command the user ran, followed by `args`, for help text, hints and errors.
export function sdkCommand(args = ''): string {
  return args ? `${commandName} ${args}` : commandName
}
