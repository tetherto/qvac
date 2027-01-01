import { SDK_COMMAND } from '@/sdk'
import { HELP_ARGS, usageError } from '@/usage'

export type Route =
  | { kind: 'sdk'; args: readonly string[] }
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'error'; message: string }

export function route(args: readonly string[]): Route {
  const [first, second] = args
  if (first === SDK_COMMAND) return { kind: 'sdk', args: args.slice(1) }
  if (first === undefined || (args.length === 1 && HELP_ARGS.has(first))) return { kind: 'help' }
  if (args.length === 1 && (first === '--version' || first === '-V')) return { kind: 'version' }
  if (HELP_ARGS.has(first) && second === SDK_COMMAND) {
    return { kind: 'sdk', args: [...args.slice(2), '--help'] }
  }
  return { kind: 'error', message: usageError(args) }
}
