import os from 'bare-os'

/** How long the worker gets once the app is gone, the same as the client allows on `close()`. */
const STOP_GRACE_MS = 10_000

/**
 * For a worker in a process of its own: when the app goes away, runs `stop`,
 * lets work such as a cache write finish, and ends the process. bare-sidecar
 * exits as soon as its IPC closes, which cuts `stop` off, and that exit never
 * finishes while a model is loaded.
 */
export function stopBeforeExit(stop?: () => Promise<void>): () => Promise<void> {
  const ipc = Bare.IPC!
  let stopping: Promise<void> | undefined
  let appIsGone = false

  const stopOnce = () => (stopping ??= stopThenDrain())
  const stopThenDrain = async () => {
    try {
      await stop?.()
    } finally {
      // bare-stow-runtime exits once this settles. Left pending, the process
      // ends by itself when no work is left.
      if (appIsGone) await new Promise(() => {})
    }
  }

  const onAppGone = () => {
    if (appIsGone) return
    appIsGone = true
    const kill = () => os.kill(os.pid(), 'SIGKILL')
    Bare.on('exit', kill)
    const timer = setTimeout(kill, STOP_GRACE_MS)
    ;(timer as { unref?: () => void }).unref?.()
    void stopOnce()
  }

  // Removes bare-sidecar's exit. bare-stow's own listeners only react to the lost
  // app too, which can close the IPC without ending it.
  ipc.removeAllListeners('close')
  ipc.once('end', onAppGone)
  ipc.once('close', onAppGone)
  return stopOnce
}
