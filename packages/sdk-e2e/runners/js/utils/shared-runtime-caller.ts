/**
 * Child process started by SharedRuntimeExecutor. It connects to the runtime of the process that
 * started it and owns no runtime itself.
 *
 * argv: <modelId>
 * stdin, first line: the session descriptor.
 * stdin, later line: a JSON object { "prompt": string } to run a completion with, or "CLOSE".
 * stdout: one JSON object per line: { event: 'connected' | 'completion' | 'closed' | 'failed' }.
 */

import readline from 'node:readline'
import { CapabilityNotGrantedError, connectSession, type QvacSession } from '@qvac/sdk'
import { findBareChildren } from './bare-worker.js'

const modelId = process.argv[2]

function emit(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) }
  return {
    className: error.constructor.name,
    message: error.message,
    ...(error instanceof CapabilityNotGrantedError && { required: error.required })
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

async function main(): Promise<void> {
  const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const descriptor = (await lines.next()).value as string
  const session = await connectSession(descriptor, { client: `e2e-caller-${process.pid}` })
  emit({ event: 'connected', sessionId: session.sessionId, grant: session.grant })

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
    await complete(session, (JSON.parse(line.value) as { prompt: string }).prompt)
  }
}

main().catch((error: unknown) => {
  emit({ event: 'failed', error: describeError(error) })
  process.exit(2)
})
