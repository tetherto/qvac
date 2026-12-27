import os from 'bare-os'

/**
 * Returns a check of whether the process that wrote a fit marker is alive. A
 * marker with this process's pid is from an earlier process that had the same
 * pid, since this one holds no fit of the request. `EPERM` means the process
 * exists under another user.
 */
export async function processLiveness(_stateDir: string): Promise<(pid: number) => boolean> {
  return isAlive
}

function isAlive(pid: number): boolean {
  if (pid === os.pid()) return false
  try {
    os.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: unknown }).code === 'EPERM'
  }
}
