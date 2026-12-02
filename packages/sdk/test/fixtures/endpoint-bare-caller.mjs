// A caller process on Bare for the session endpoint test. It loads the built
// SDK, reads a descriptor from stdin, connects with `connectSession`, makes the
// calls below, writes their outcomes to <resultFile> and closes its session.
//
// argv: <resultFile>
import fs from 'bare-fs'
import Pipe from 'bare-pipe'
import { connectSession } from '../../dist/src/index.js'

const resultFile = Bare.argv[2]

function describeError(error) {
  return {
    className: error?.constructor?.name,
    message: error?.message,
    required: error?.required,
    sessionId: error?.sessionId
  }
}

async function outcome(work) {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const stdin = new Pipe(0)
    let text = ''
    stdin.on('data', (chunk) => (text += chunk.toString()))
    stdin.on('end', () => resolve(text))
    stdin.on('error', reject)
  })
}

async function run() {
  const session = await connectSession(await readStdin(), { client: 'bare-caller' })
  const heartbeat = await outcome(() => session.heartbeat())
  const capabilities = await outcome(async () => (await session.getRuntimeCapabilities()).length)
  const loadModel = await outcome(() =>
    session.loadModel({ modelSrc: '/no/such/model.bin', modelType: 'endpoint-test' })
  )
  await session.close()
  const afterClose = await outcome(() => session.heartbeat())
  fs.writeFileSync(
    resultFile,
    JSON.stringify({
      connected: true,
      onBare: typeof Bare !== 'undefined',
      sessionId: session.sessionId,
      grant: session.grant,
      heartbeat,
      capabilities,
      loadModel,
      afterClose
    })
  )
}

run().then(
  () => Bare.exit(0),
  (error) => {
    fs.writeFileSync(resultFile, JSON.stringify({ connected: false, error: describeError(error) }))
    Bare.exit(1)
  }
)
