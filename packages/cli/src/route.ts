import { SDK_COMMAND } from '@/sdk'

export type Route =
  | { kind: 'sdk'; args: readonly string[] }
  | { kind: 'version' }
  | { kind: 'deprecated'; args: readonly string[] }

export function route(args: readonly string[]): Route {
  if (args[0] === SDK_COMMAND) return { kind: 'sdk', args: args.slice(1) }
  // `qvac`, `qvac help` and `qvac --help` are not deprecated: they show the help of `qvac sdk`.
  const help = args.length === 1 && (args[0] === '--help' || args[0] === '-h' || args[0] === 'help')
  if (args.length === 0 || help) return { kind: 'sdk', args }
  // sdk-tools would print its own version, so the installed @qvac/cli answers itself.
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-V')) return { kind: 'version' }
  return { kind: 'deprecated', args }
}
