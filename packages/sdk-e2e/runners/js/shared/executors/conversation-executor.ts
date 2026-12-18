import {
  ConversationFailedError,
  listConversationDevices,
  loadModel,
  startConversation,
  unloadModel,
  type Conversation,
  type ConversationEvent
} from '@qvac/sdk'
import { type Expectation, type TestResult } from '@qvac/test-suite'
import { AbstractModelExecutor } from './abstract-model-executor.js'
import {
  conversationDevices,
  conversationEngineStart,
  conversationInvalidSetting,
  conversationStop,
  conversationStopBeforeOpen,
  conversationTests
} from '../../../../catalog/conversation-tests.js'

const DEPENDENCY = 'conversation'
// Loading and warming three models on the runner's GPU, then failing on the microphone.
const ENGINE_START_TIMEOUT_MS = 180_000
// A session stopped while it loads its first model.
const STOPPED_SESSION_TIMEOUT_MS = 60_000
// How long a conversation that overran its timeout gets to end after the stop.
const STOP_GRACE_MS = 15_000

interface EngineStartParams {
  expectedFailure: string
}

interface InvalidSettingParams {
  setting: string
  llmMaxTokens: number
  llmContextTokens: number
}

type StateEvent = Extract<ConversationEvent, { type: 'state' }>

interface Outcome {
  events: ConversationEvent[]
  /** False when the conversation outlived its timeout. */
  ended: boolean
  /** What the iterator and `done` rejected with. */
  error?: unknown
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.constructor.name}: ${error.message}`
  return String(error)
}

function states(events: ConversationEvent[]): StateEvent[] {
  return events.filter((event): event is StateEvent => event.type === 'state')
}

function stateTrail(events: ConversationEvent[]): string {
  return (
    states(events)
      .map((event) => event.state)
      .join(' → ') || 'no state events'
  )
}

/**
 * Reads a conversation until it ends, handing each event to `onEvent` as it arrives. A
 * conversation still running at `timeoutMs` is stopped, so no session outlives the test.
 */
async function readConversation(
  conversation: Conversation,
  timeoutMs: number,
  onEvent?: (event: ConversationEvent, index: number) => void
): Promise<Outcome> {
  const events: ConversationEvent[] = []
  const read = (async (): Promise<Outcome> => {
    try {
      for await (const event of conversation) {
        events.push(event)
        onEvent?.(event, events.length - 1)
      }
      await conversation.done
      return { events, ended: true }
    } catch (error) {
      return { events, ended: true, error }
    }
  })()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve({ events, ended: false }), timeoutMs)
  })
  const outcome = await Promise.race([read, timedOut])
  clearTimeout(timer)
  if (!outcome.ended) {
    await conversation.stop().catch(() => {})
    await Promise.race([read, sleep(STOP_GRACE_MS)])
  }
  return outcome
}

/**
 * The checks every stopped conversation meets: it ended without an error, its last event is
 * `state: stopped`, and it never opened the microphone. Null when they all hold.
 */
function stoppedCleanly(label: string, outcome: Outcome): string | null {
  const trail = stateTrail(outcome.events)
  if (!outcome.ended) return `${label} did not end after its stop (${trail})`
  if (outcome.error !== undefined) {
    return `${label} ended with ${describeError(outcome.error)} (${trail})`
  }
  const failed = states(outcome.events).find((event) => event.state === 'error')
  if (failed) return `${label} reported state error: ${failed.message ?? ''} (${trail})`
  const last = outcome.events[outcome.events.length - 1]
  if (last?.type !== 'state' || last.state !== 'stopped') {
    return `${label} ended on ${JSON.stringify(last)}, not state stopped (${trail})`
  }
  if (states(outcome.events).some((event) => event.microphoneActive === true)) {
    return `${label} opened the microphone (${trail})`
  }
  return null
}

/**
 * Conversation mode through the SDK: `listConversationDevices`, `startConversation` and its
 * `stop()`, and `loadModel` with `modelType: 'ggml-conversation'`. No test opens an audio device:
 * each passes a microphone index past the listed devices, so the engine fails where it would open
 * the microphone instead of opening one.
 */
export class ConversationExecutor extends AbstractModelExecutor<typeof conversationTests> {
  pattern = /^conversation-/

  protected handlers = {
    [conversationDevices.testId]: this.devices.bind(this),
    [conversationEngineStart.testId]: this.engineStart.bind(this),
    [conversationStop.testId]: this.stopAfterOpen.bind(this),
    [conversationStopBeforeOpen.testId]: this.stopBeforeOpen.bind(this),
    [conversationInvalidSetting.testId]: this.invalidSetting.bind(this)
  }

  /** The loaded conversation model and the first microphone index no device has. */
  private async model(): Promise<{ modelId: string; missingMicrophone: number }> {
    const modelId = await this.resources.ensureLoaded(DEPENDENCY)
    const { capture } = await listConversationDevices({ modelId })
    return { modelId, missingMicrophone: capture.length }
  }

  /** Starts a conversation and stops it on its first event, once the session has opened. */
  private async stopOnFirstEvent(modelId: string, captureDevice: number): Promise<Outcome> {
    const conversation = startConversation({ modelId, captureDevice })
    let stopping: Promise<void> | undefined
    const outcome = await readConversation(conversation, STOPPED_SESSION_TIMEOUT_MS, () => {
      stopping ??= conversation.stop()
    })
    await stopping?.catch(() => {})
    return outcome
  }

  async devices(_params: Record<string, never>, _expectation: Expectation): Promise<TestResult> {
    try {
      const modelId = await this.resources.ensureLoaded(DEPENDENCY)
      const devices = await listConversationDevices({ modelId })
      for (const [kind, list] of [
        ['capture', devices.capture],
        ['playback', devices.playback]
      ] as const) {
        if (!Array.isArray(list)) {
          return { passed: false, output: `${kind} is not a list: ${JSON.stringify(devices)}` }
        }
        // The index is what `captureDevice` and `playbackDevice` take: the device's position.
        const wrong = list.find(
          (device, position) =>
            device.index !== position ||
            typeof device.name !== 'string' ||
            typeof device.isDefault !== 'boolean'
        )
        if (wrong) {
          return { passed: false, output: `Unexpected ${kind} device ${JSON.stringify(wrong)}` }
        }
      }
      return {
        passed: true,
        output: `${devices.capture.length} microphone(s), ${devices.playback.length} speaker(s)`
      }
    } catch (error) {
      return { passed: false, output: `listConversationDevices failed: ${describeError(error)}` }
    }
  }

  async engineStart(params: EngineStartParams, _expectation: Expectation): Promise<TestResult> {
    try {
      const { modelId, missingMicrophone } = await this.model()
      const conversation = startConversation({ modelId, captureDevice: missingMicrophone })
      const outcome = await readConversation(conversation, ENGINE_START_TIMEOUT_MS)
      const trail = stateTrail(outcome.events)
      if (!outcome.ended) {
        return { passed: false, output: `The session did not end within its timeout (${trail})` }
      }
      const { error } = outcome
      if (!(error instanceof ConversationFailedError)) {
        return {
          passed: false,
          output: `Expected ConversationFailedError, got ${outcome.error === undefined ? 'a clean end' : describeError(error)} (${trail})`
        }
      }
      if (!error.details?.includes(params.expectedFailure)) {
        return {
          passed: false,
          output: `ConversationFailedError details ${JSON.stringify(error.details)} do not name "${params.expectedFailure}" (${trail})`
        }
      }
      const seen = states(outcome.events)
      const warming = seen.findIndex((event) => event.state === 'warming')
      const failed = seen.findIndex((event) => event.state === 'error')
      if (seen[0]?.state !== 'loading' || warming < 0 || failed < warming) {
        return {
          passed: false,
          output: `Expected loading, then warming, then error, got ${trail}`
        }
      }
      if (seen[failed]?.message !== error.details) {
        return {
          passed: false,
          output: `The error event says ${JSON.stringify(seen[failed]?.message)}, the error ${JSON.stringify(error.details)}`
        }
      }
      const last = outcome.events[outcome.events.length - 1]
      if (last?.type !== 'state' || last.state !== 'stopped') {
        return { passed: false, output: `The last event is ${JSON.stringify(last)} (${trail})` }
      }
      if (seen.some((event) => event.microphoneActive === true)) {
        return { passed: false, output: `The session opened a microphone (${trail})` }
      }
      return { passed: true, output: `${trail}: ${error.details}` }
    } catch (error) {
      return { passed: false, output: `Conversation start failed: ${describeError(error)}` }
    }
  }

  async stopAfterOpen(
    _params: Record<string, never>,
    _expectation: Expectation
  ): Promise<TestResult> {
    try {
      const { modelId, missingMicrophone } = await this.model()
      const first = await this.stopOnFirstEvent(modelId, missingMicrophone)
      const firstFailure = stoppedCleanly('The first conversation', first)
      if (firstFailure) return { passed: false, output: firstFailure }

      const second = await this.stopOnFirstEvent(modelId, missingMicrophone)
      const secondFailure = stoppedCleanly('The conversation after it', second)
      if (secondFailure) return { passed: false, output: secondFailure }

      await unloadModel({ modelId, autoClose: false })
      this.resources.unregister(modelId)
      return {
        passed: true,
        output: `Stopped twice (${stateTrail(first.events)}; ${stateTrail(second.events)}), then unloaded`
      }
    } catch (error) {
      return { passed: false, output: `Conversation stop failed: ${describeError(error)}` }
    }
  }

  async stopBeforeOpen(
    _params: Record<string, never>,
    _expectation: Expectation
  ): Promise<TestResult> {
    try {
      const { modelId, missingMicrophone } = await this.model()
      const conversation = startConversation({ modelId, captureDevice: missingMicrophone })
      // No event can have arrived yet, so this cancels the conversation's request.
      const stopping = conversation.stop()
      const cancelled = await readConversation(conversation, STOPPED_SESSION_TIMEOUT_MS)
      await stopping.catch(() => {})
      if (!cancelled.ended) {
        return {
          passed: false,
          output: `The cancelled conversation did not end (${stateTrail(cancelled.events)})`
        }
      }
      if (cancelled.error !== undefined) {
        return {
          passed: false,
          output: `The cancelled conversation ended with ${describeError(cancelled.error)}`
        }
      }
      if (states(cancelled.events).some((event) => event.state === 'error')) {
        return {
          passed: false,
          output: `The cancelled conversation reported an error (${stateTrail(cancelled.events)})`
        }
      }

      const next = await this.stopOnFirstEvent(modelId, missingMicrophone)
      const nextFailure = stoppedCleanly('The conversation after the cancelled one', next)
      if (nextFailure) return { passed: false, output: nextFailure }
      return {
        passed: true,
        output: `Cancelled (${cancelled.events.length} event(s)), then ${stateTrail(next.events)}`
      }
    } catch (error) {
      return { passed: false, output: `Conversation cancel failed: ${describeError(error)}` }
    }
  }

  async invalidSetting(
    params: InvalidSettingParams,
    _expectation: Expectation
  ): Promise<TestResult> {
    const load = await this.resources.loadParams(DEPENDENCY)
    const modelConfig = {
      ...load.modelConfig,
      llmMaxTokens: params.llmMaxTokens,
      llmContextTokens: params.llmContextTokens
    }
    let modelId: string
    try {
      modelId = await loadModel({ ...load, modelConfig } as never)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!message.includes(params.setting)) {
        return {
          passed: false,
          output: `The refusal does not name ${params.setting}: ${describeError(error)}`
        }
      }
      return { passed: true, output: `Refused: ${message}` }
    }
    // An accepted load is a failure, and must not stay loaded for the next test.
    await unloadModel({ modelId, autoClose: false }).catch(() => {})
    return {
      passed: false,
      output: `loadModel accepted llmMaxTokens ${params.llmMaxTokens} with llmContextTokens ${params.llmContextTokens}`
    }
  }
}
