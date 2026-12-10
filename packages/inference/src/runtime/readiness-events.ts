// Kept free of imports so the model registry and the lifecycle modules can
// report changes without importing the readiness snapshot, which imports them.

type ReadinessListener = () => void

const listeners = new Set<ReadinessListener>()
const closeListeners = new Set<() => void>()
let pending = false

/**
 * Calls `listener` once after each batch of readiness changes made in the same
 * tick. Returns a function that removes the listener.
 */
export function onReadinessChange(listener: ReadinessListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Calls `listener` when the runtime closes, which ends every readiness watch. */
export function onReadinessClose(listener: () => void): () => void {
  closeListeners.add(listener)
  return () => closeListeners.delete(listener)
}

export function notifyReadinessChanged(): void {
  if (pending) return
  pending = true
  void Promise.resolve().then(() => {
    pending = false
    for (const listener of Array.from(listeners)) listener()
  })
}

export function notifyReadinessClosed(): void {
  for (const listener of Array.from(closeListeners)) listener()
}
