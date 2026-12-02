// Bare worklet started by the mobile body of the shared-runtime e2e tests. It
// runs in a second worklet of the app, connects to the runtime the app's first
// worklet owns, and owns no runtime itself.
//
// Bare.argv, last entry: the model id.
// Bare.IPC in, first line: the session descriptor.
// Bare.IPC in, later line: a JSON object { "prompt": string } to run a completion with, or "CLOSE".
// Bare.IPC out: one JSON object per line: { event: 'connected' | 'completion' | 'closed' | 'failed' }.

const ipc = Bare.IPC
const modelId = Bare.argv[Bare.argv.length - 1]

// Both sides write ASCII only, one byte per character, so neither needs a text
// codec: React Native has no Buffer, and this file imports no module that
// could fail to load before the handlers below exist.
function toAsciiJson(value) {
  return JSON.stringify(value).replace(
    /[\u0080-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

function asciiBytes(text) {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

function asciiText(bytes) {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return text
}

function emit(event, written) {
  ipc.write(asciiBytes(`${toAsciiJson(event)}\n`), written)
}

function describeError(error) {
  if (!(error instanceof Error)) return { message: String(error) }
  return {
    className: error.constructor.name,
    message: error.message,
    ...(typeof error.required === 'string' && { required: error.required })
  }
}

function finish(event, code) {
  emit(event, () => Bare.exit(code))
}

// An exception nobody handles ends the whole app process, not only this worklet.
Bare.on('uncaughtException', (error) => finish({ event: 'failed', error: describeError(error) }, 2))
Bare.on('unhandledRejection', (error) =>
  finish({ event: 'failed', error: describeError(error) }, 2)
)

const pendingLines = []
const lineWaiters = []
let partialLine = ''

ipc.on('data', (chunk) => {
  partialLine += asciiText(chunk)
  let newline = partialLine.indexOf('\n')
  while (newline !== -1) {
    const line = partialLine.slice(0, newline)
    partialLine = partialLine.slice(newline + 1)
    const waiter = lineWaiters.shift()
    if (waiter) waiter(line)
    else pendingLines.push(line)
    newline = partialLine.indexOf('\n')
  }
})

function nextLine() {
  if (pendingLines.length > 0) return Promise.resolve(pendingLines.shift())
  return new Promise((resolve) => lineWaiters.push(resolve))
}

async function complete(session, prompt) {
  try {
    const run = session.completion({
      modelId,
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

async function main() {
  const descriptor = await nextLine()
  // Imported here so that a module of the SDK that fails to load is reported as
  // an event. A static import would fail before the handlers above exist.
  const { connectSession } = await import('@qvac/sdk')
  const session = await connectSession(descriptor, { client: 'e2e-caller-worklet' })
  emit({ event: 'connected', sessionId: session.sessionId, grant: session.grant })

  for (;;) {
    const line = await nextLine()
    if (line === 'CLOSE') {
      await session.close()
      return finish({ event: 'closed' }, 0)
    }
    await complete(session, JSON.parse(line).prompt)
  }
}

main().catch((error) => finish({ event: 'failed', error: describeError(error) }, 2))
