// The command that runs the SDK tools from @qvac/cli.
export const SDK_COMMAND = 'sdk'

// qvac has always run the tools as this app, so a user's model links and KV caches stay in use.
export const CLI_APP_NAME = '@qvac/cli'

export interface SdkToolsEntry {
  runSdkTools(options: { name: string; args: readonly string[] }): void
}

function loadSdkTools(): Promise<SdkToolsEntry> {
  // Not a literal, so typecheck does not need @qvac/sdk-tools built.
  const entry: string = '@qvac/sdk-tools/cli'
  return import(entry) as Promise<SdkToolsEntry>
}

export async function runSdkTools(
  args: readonly string[],
  load: () => Promise<SdkToolsEntry> = loadSdkTools
): Promise<void> {
  if (!process.env['QVAC_APP_NAME']?.trim()) process.env['QVAC_APP_NAME'] = CLI_APP_NAME
  const tools = await load()
  tools.runSdkTools({ name: `qvac ${SDK_COMMAND}`, args })
}
