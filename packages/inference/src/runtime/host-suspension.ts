import { getEngineLogger } from '@/logging/index'
import { getLifecycleState, resumeRuntime, suspendRuntime } from '@/runtime/runtime-lifecycle'

const logger = getEngineLogger()

/**
 * The events a host emits before it suspends the thread the runtime runs on
 * and after it resumes it. `Bare` emits them in a worklet on iOS and Android.
 */
export interface HostSuspensionEvents {
  on(event: 'suspend' | 'resume', listener: () => void): unknown
  off(event: 'suspend' | 'resume', listener: () => void): unknown
}

/**
 * Suspends the runtime when the host suspends its thread and resumes it when
 * the host resumes the thread, so the lifecycle state and readiness report a
 * suspension the operating system imposed. A runtime its owner suspended
 * stays suspended until the owner resumes it.
 *
 * @returns Stops following the host. Its promise settles once a transition
 * the host started has finished, so a shutdown that follows does not run
 * beside it.
 */
export function followHostSuspension(host: HostSuspensionEvents): () => Promise<void> {
  let suspendedByHost = false
  // Host events run one after another, so a suspend that arrives while an
  // earlier transition is still running is applied after it, not dropped.
  let pending: Promise<void> = Promise.resolve()
  let stopped = false

  const onSuspend = () => {
    pending = pending.then(async () => {
      if (stopped) return
      const state = getLifecycleState()
      if (!suspendedByHost && (state === 'suspended' || state === 'suspending')) return
      suspendedByHost = true
      await suspendRuntime().catch((error: unknown) => {
        logger.error('Suspending the runtime with its host failed', { error })
      })
    })
  }

  const onResume = () => {
    pending = pending.then(async () => {
      if (stopped || !suspendedByHost) return
      // The host keeps ownership of a suspension until a resume succeeds, so
      // the next host resume tries again.
      try {
        await resumeRuntime()
        suspendedByHost = false
      } catch (error) {
        logger.error('Resuming the runtime with its host failed', { error })
      }
    })
  }

  host.on('suspend', onSuspend)
  host.on('resume', onResume)
  return () => {
    stopped = true
    host.off('suspend', onSuspend)
    host.off('resume', onResume)
    return pending
  }
}
