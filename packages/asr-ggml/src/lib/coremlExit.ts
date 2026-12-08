interface CoremlExitBinding {
  coremlShutdownForExit(timeoutMs: number): Promise<boolean>
}

/**
 * Stops new Core ML work in this addon for the rest of the process, then waits
 * up to `timeoutMs` for a Core ML compile or load that is still running.
 * Resolves to `true` when none is running and `false` on timeout.
 *
 * A Core ML compile or load cannot be cancelled, and a process that exits
 * while one runs can crash inside Apple's frameworks. Creating an instance
 * arms a guard on the JS thread that makes exit wait for that job, so a
 * desktop Bare or Node process needs nothing more. A host whose JS thread is
 * not the process's main thread (a BareKit worklet) awaits this right before
 * it exits.
 *
 * It is terminal: later Core ML loads in this process do not start, even after
 * the addon is reloaded. Never call it before an unload in a process that
 * goes on. `timeoutMs` is a number of milliseconds, 0 or more: 0 only stops
 * new work, and waits over an hour count as an hour. Elsewhere than on Apple
 * platforms it resolves to `true` at once.
 */
export async function coremlShutdownForExit(timeoutMs: number): Promise<boolean> {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new TypeError('coremlShutdownForExit: timeoutMs must be a finite number, 0 or more')
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the native binding loads on first use.
  const binding = require('../binding.js') as CoremlExitBinding

  return await binding.coremlShutdownForExit(timeoutMs)
}
