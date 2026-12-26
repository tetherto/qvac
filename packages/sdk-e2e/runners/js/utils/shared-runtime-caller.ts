/**
 * Child process started by SharedRuntimeExecutor. It connects to the runtime of the process that
 * started it and owns no runtime itself.
 *
 * argv: <modelId>
 * stdin, first line: the session descriptor.
 * stdin, later line: "CLOSE", or a JSON object:
 *   { "prompt": string }    runs a completion
 *   { "watch": true }       opens a readiness watch on the session
 *   { "heartbeat": true }   makes one call on the session
 *   { "connect": string }   connects again with that descriptor; later lines use the new session
 * stdout: one JSON object per line: { event: 'connected' | 'completion' | 'watching' | 'stopped' |
 *   'heartbeat' | 'connectFailed' | 'closed' | 'failed' }.
 */

import readline from 'node:readline'
import {
  CapabilityNotGrantedError,
  connectSession,
  SessionInvalidatedError,
  type QvacSession
} from '@qvac/sdk'
import { findBareChildren } from './bare-worker.js'

interface Command {
  prompt?: string
  watch?: true
  heartbeat?: true
  connect?: string
}

const modelId = process.argv[2]

function emit(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) }
  return {
    className: error.constructor.name,
    message: error.message,
    ...(error instanceof CapabilityNotGrantedError && { required: error.required }),
    ...(error instanceof SessionInvalidatedError && { reason: error.reason })
  }
}

async function complete(session: QvacSession, prompt: string): Promise<void> {
  try {
    const run = session.completion({
      modelId: modelId!,
      history: [
        { role: 'system', content: 'You are a helpful assistant. Answer briefly.' },
        { role: 'user', content: prompt }
      ],
      stream: true,
      generationParams: { predict: 24 }
    })
    emit({ event: 'completion', text: await run.text })
  } catch (error) {
    emit({ event: 'completion', error: describeError(error) })
  }
}

// Reports the first state, then the one the watch ends with.
async function watch(session: QvacSession): Promise<void> {
  let watching = false
  try {
    for await (const { runtime } of session.watchReadiness()) {
      if (!watching) {
        watching = true
        emit({ event: 'watching', runtimeId: runtime.runtimeId })
      } else if (runtime.state === 'stopped') {
        emit({
          event: 'stopped',
          runtimeId: runtime.runtimeId,
          reason: runtime.reason,
          recoverable: runtime.recoverable
        })
      }
    }
  } catch (error) {
    emit({ event: 'stopped', error: describeError(error) })
  }
}

async function heartbeat(session: QvacSession): Promise<void> {
  try {
    await session.heartbeat()
    emit({ event: 'heartbeat' })
  } catch (error) {
    emit({ event: 'heartbeat', error: describeError(error) })
  }
}

async function connect(descriptor: string): Promise<QvacSession> {
  const session = await connectSession(descriptor, { client: `e2e-caller-${process.pid}` })
  emit({
    event: 'connected',
    sessionId: session.sessionId,
    grant: session.grant,
    runtimeId: session.runtimeId
  })
  return session
}

async function main(): Promise<void> {
  const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  let session = await connect((await lines.next()).value as string)

  for (let line = await lines.next(); !line.done; line = await lines.next()) {
    if (line.value === 'CLOSE') {
      await session.close()
      emit({
        event: 'closed',
        // A caller that connects must not start a runtime of its own.
        workers: findBareChildren(process.pid).length
      })
      process.exit(0)
    }
    const command = JSON.parse(line.value) as Command
    if (command.connect !== undefined) {
      try {
        session = await connect(command.connect)
      } catch (error) {
        emit({ event: 'connectFailed', error: describeError(error) })
      }
    } else if (command.watch) {
      void watch(session)
    } else if (command.heartbeat) {
      await heartbeat(session)
    } else {
      await complete(session, command.prompt!)
    }
  }
}

main().catch((error: unknown) => {
  emit({ event: 'failed', error: describeError(error) })
  process.exit(2)
})
