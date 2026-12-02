/**
 * One runtime shared by two other processes.
 *
 * The owner process starts the runtime and mints one session token per caller,
 * each with its own grant. It starts two caller processes and hands each its
 * descriptor on stdin. Each caller connects with `connectSession()` and gets a
 * session limited to the grant the owner chose:
 *
 *  - "watcher" may read the runtime's log stream;
 *  - "caller" has an empty grant, so it may call only operations that need no
 *    permission, and its log stream is refused.
 *
 * The owner then kills "caller". The runtime closes that session, and
 * "watcher" reads the log line that says so on its own, still open, stream.
 * When the owner closes the runtime, "watcher" loses its connection with
 * `EndpointConnectionLostError` and starts no runtime of its own.
 *
 * No model is loaded, so this runs without a download.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  CapabilityNotGrantedError,
  EndpointConnectionLostError,
  SDK_LOG_ID,
  close,
  connectSession,
  heartbeat,
  mintSessionToken
} from '@qvac/sdk'

const role = process.argv[2] ?? 'owner'

function say(text: string) {
  console.log(`▸ ${role.padEnd(8)} ${text}`)
}

async function readStdin(): Promise<string> {
  let text = ''
  for await (const chunk of process.stdin) text += String(chunk)
  return text
}

async function watcher() {
  const session = await connectSession(await readStdin(), { client: role })
  say(`connected, session ${session.sessionId}, grant: ${session.grant?.join(', ')}`)
  const logs = session.loggingStream({ id: SDK_LOG_ID })
  // The stream request is sent when the first entry is asked for.
  let pending = logs.next()
  await session.heartbeat()
  say('log stream open')
  try {
    for (let next = await pending; !next.done; next = await pending) {
      if (next.value.message.startsWith('Session')) say(`log: ${next.value.message}`)
      pending = logs.next()
    }
  } catch (error) {
    if (!(error instanceof EndpointConnectionLostError)) throw error
    say(`EndpointConnectionLostError reason=${error.reason} terminal=${error.terminal}`)
  }
}

async function caller() {
  const session = await connectSession(await readStdin(), { client: role })
  say(`connected, session ${session.sessionId}, grant: (none)`)
  await session.heartbeat()
  say('heartbeat ok')
  try {
    for await (const entry of session.loggingStream({ id: SDK_LOG_ID })) void entry
  } catch (error) {
    if (!(error instanceof CapabilityNotGrantedError)) throw error
    say(`loggingStream refused: CapabilityNotGrantedError (${error.required})`)
  }
  // Stay connected until the owner kills this process.
  setInterval(() => {}, 1000)
}

/** Starts this file again in `childRole`, with the descriptor on its stdin. */
function startCaller(childRole: string, descriptor: string) {
  const child = spawn(
    process.execPath,
    [...process.execArgv, fileURLToPath(import.meta.url), childRole],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  )
  child.stdin.end(descriptor)
  let output = ''
  const waiting = new Set<{ text: string; resolve: () => void }>()
  child.stdout.on('data', (chunk: Buffer) => {
    process.stdout.write(chunk)
    output += chunk.toString()
    for (const waiter of waiting) {
      if (!output.includes(waiter.text)) continue
      waiting.delete(waiter)
      waiter.resolve()
    }
  })
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  /** Resolves once the child has printed `text`. */
  const printed = (text: string) =>
    new Promise<void>((resolve, reject) => {
      if (output.includes(text)) return resolve()
      waiting.add({ text, resolve })
      void exited.then(() => reject(new Error(`${childRole} exited before printing "${text}"`)))
    })
  return { child, exited, printed }
}

async function owner() {
  const children: ChildProcess[] = []
  try {
    await heartbeat()
    const watcherAccess = await mintSessionToken({
      name: 'watcher',
      grant: ['runtime/loggingStream']
    })
    say(`runtime ${watcherAccess.runtimeId} started`)
    say(`minted ${watcherAccess.tokenId} for "watcher"   grant: runtime/loggingStream`)
    const callerAccess = await mintSessionToken({ name: 'caller', grant: [] })
    say(`minted ${callerAccess.tokenId} for "caller"    grant: (none)`)

    const watching = startCaller('watcher', watcherAccess.descriptor)
    children.push(watching.child)
    await watching.printed('log stream open')

    const calling = startCaller('caller', callerAccess.descriptor)
    children.push(calling.child)
    await calling.printed('loggingStream refused')

    say('killing caller')
    calling.child.kill('SIGKILL')
    await watching.printed(`Session closed: ${callerAccess.sessionId}`)

    say('closing runtime')
    await close()
    await watching.exited
  } finally {
    for (const child of children) child.kill('SIGKILL')
    await close()
  }
}

try {
  if (role === 'watcher') await watcher()
  else if (role === 'caller') await caller()
  else await owner()
  if (role !== 'caller') process.exit(0)
} catch (error) {
  console.error('✖', error)
  process.exit(1)
}
