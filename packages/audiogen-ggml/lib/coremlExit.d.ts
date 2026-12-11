/**
 * Stops new Core ML work in this addon for the rest of the process, then waits
 * up to `timeoutMs` for a Core ML compile or load that is still running.
 * Resolves to `true` when none is running and `false` on timeout.
 *
 * Creating an instance arms a guard on the JS thread that makes exit wait for
 * that job, so a desktop Bare or Node process needs nothing more. A host whose
 * JS thread is not the process's main thread (a BareKit worklet) awaits this
 * right before it exits. It is terminal: later Core ML loads in this process
 * do not start, even after the addon is reloaded. `timeoutMs` is a number of
 * milliseconds, 0 or more: 0 only stops new work.
 */
export function coremlShutdownForExit(timeoutMs: number): Promise<boolean>
