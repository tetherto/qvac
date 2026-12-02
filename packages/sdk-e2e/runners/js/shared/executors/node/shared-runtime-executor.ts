import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import readline from 'node:readline'
import {
  CallerEvents,
  SharedRuntimeExecutor,
  type Caller,
  type CallerEvent
} from '../shared-runtime-executor.js'
import { findBareChildren } from '../../../utils/bare-worker.js'

const callerScriptPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'utils',
  'shared-runtime-caller.js'
)

/** A caller process and the events it has printed. */
class ProcessCaller implements Caller {
  private readonly child: ChildProcess
  private readonly stderr: string[] = []
  private readonly events = new CallerEvents(
    () => `caller process ${this.child.pid} (stderr: ${this.stderr.join('')})`
  )

  constructor(modelId: string, descriptor: string) {
    this.child = spawn(process.execPath, [callerScriptPath, modelId], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_ENV: process.env['NODE_ENV'] ?? 'test',
        // In the Electron app the executable is Electron itself. Without this it
        // would start the app, and with it a second test consumer, not the script.
        ...(process.versions['electron'] && { ELECTRON_RUN_AS_NODE: '1' })
      }
    })
    this.child.stderr!.on('data', (chunk: Buffer) => this.stderr.push(chunk.toString()))
    readline.createInterface({ input: this.child.stdout! }).on('line', (line) => {
      try {
        this.events.push(JSON.parse(line) as CallerEvent)
      } catch {
        // Not one of the caller's own lines.
      }
    })
    this.child.once('exit', () => this.events.end())
    // The descriptor travels on stdin, where no other process can read it.
    this.send(descriptor)
  }

  send(line: string): void {
    this.child.stdin!.write(`${line}\n`)
  }

  next(expected: string): Promise<CallerEvent> {
    return this.events.next(expected)
  }

  stop(): void {
    if (!this.events.hasEnded) this.child.kill('SIGKILL')
  }
}

/** The callers are processes started with the executable that runs this consumer. */
export class NodeSharedRuntimeExecutor extends SharedRuntimeExecutor {
  protected readonly callersAreProcesses = true

  protected startCaller(modelId: string, descriptor: string): Caller {
    return new ProcessCaller(modelId, descriptor)
  }

  protected override countOwnWorkers(): number {
    return findBareChildren(process.pid).length
  }
}
