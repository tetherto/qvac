import { Worklet } from 'react-native-bare-kit'
import callerBundle from 'shared-runtime-caller-worklet/caller.bundle.mjs'
import {
  CallerEvents,
  SharedRuntimeExecutor,
  type Caller,
  type CallerEvent
} from '../../shared/executors/shared-runtime-executor.js'

const EXIT_GRACE_MS = 5_000

// The worklet and this file exchange ASCII lines, one byte per character, so
// neither side needs a text codec. See plugins/shared-runtime-caller/caller.mjs.
// A character outside ASCII occurs only inside a JSON string, where the escape is valid.
function asciiLine(line: string): Uint8Array {
  const ascii = line.replace(
    /[\u0080-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
  const bytes = new Uint8Array(ascii.length + 1)
  for (let i = 0; i < ascii.length; i++) bytes[i] = ascii.charCodeAt(i)
  bytes[ascii.length] = 10
  return bytes
}

/**
 * A caller in a second worklet of the app. React Native JavaScript cannot open
 * a socket, so the code that connects runs on Bare, as a caller written for
 * Bare would. The worklet shares the app's process with the runtime's worklet.
 */
class WorkletCaller implements Caller {
  private readonly worklet = new Worklet()
  private readonly events = new CallerEvents(() => 'caller worklet')
  private partialLine = ''

  constructor(bundle: string, modelId: string, descriptor: string) {
    this.worklet.on('exit', () => this.events.end())
    this.worklet.IPC.on('data', (chunk: unknown) => this.read(chunk as Uint8Array))
    this.worklet.start('/shared-runtime-caller.bundle', bundle, [modelId])
    this.send(descriptor)
  }

  private read(chunk: Uint8Array): void {
    for (const byte of chunk) this.partialLine += String.fromCharCode(byte)
    let newline = this.partialLine.indexOf('\n')
    while (newline !== -1) {
      const line = this.partialLine.slice(0, newline)
      this.partialLine = this.partialLine.slice(newline + 1)
      try {
        this.events.push(JSON.parse(line) as CallerEvent)
      } catch {
        // Not one of the caller's own lines.
      }
      newline = this.partialLine.indexOf('\n')
    }
  }

  send(line: string): void {
    this.worklet.IPC.write(asciiLine(line))
  }

  next(expected: string): Promise<CallerEvent> {
    return this.events.next(expected)
  }

  // The worklet exits by itself after `closed` or `failed`. Native addons of a
  // worklet that is terminated keep handles into it, which can crash a worklet
  // started later, so termination is only for a worklet that hangs.
  async stop(): Promise<void> {
    if (this.events.hasEnded) return
    const exited = this.worklet.wait()
    const timedOut = new Promise<'timeout'>((resolve) =>
      setTimeout(() => resolve('timeout'), EXIT_GRACE_MS)
    )
    if ((await Promise.race([exited, timedOut])) === 'timeout') this.worklet.terminate()
  }
}

/** The callers are worklets inside the app, which has one process. */
export class MobileSharedRuntimeExecutor extends SharedRuntimeExecutor {
  protected readonly callersAreProcesses = false

  protected startCaller(modelId: string, descriptor: string): Caller {
    if (callerBundle === null) {
      throw new Error(
        'the caller worklet was not packed: the shared-runtime-caller-worklet Expo plugin did not run'
      )
    }
    return new WorkletCaller(callerBundle, modelId, descriptor)
  }
}
