import test from 'brittle'

// Real worker with the default plugin set. The app owns the worker and mints a
// token; a caller connects to the worker's socket with that token, over the
// Node socket and HMAC of this host. The caller here is the same Node process,
// which reaches the worker only through the socket, as another process would.

test('a caller connects with a minted token and runs as the session it opens', async function (t) {
  t.timeout(60_000)

  delete process.env['QVAC_WORKER_PATH']

  const { mintSessionToken } = await import('@/client/api')
  const { connectSession } = await import('@/client/connect-session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  const { CapabilityNotGrantedError, OwnerOnlyError, SessionTokenRejectedError } =
    await import('@/utils/errors-server')
  const { SessionInvalidatedError } = await import('@/utils/errors-client')

  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  const access = await mintSessionToken({ name: 'caller', grant: ['runtime/loggingStream'] })
  t.ok(access.descriptor.startsWith('qvac-session-1:'), 'the descriptor is the text form')

  const session = await connectSession(access.descriptor, { client: 'sdk-test' })
  t.is(session.sessionId, access.sessionId, 'the caller runs as the session of the token')
  t.alike(session.grant, ['runtime/loggingStream'], 'the handle reports the grant of the token')

  t.ok(await session.heartbeat(), 'a call that needs no permission runs')

  const refused = await session
    .embed({ modelId: 'never-loaded', text: 'hello' })
    .catch((error: unknown) => error)
  t.ok(refused instanceof CapabilityNotGrantedError, 'a call outside the grant is refused')
  t.is((refused as InstanceType<typeof CapabilityNotGrantedError>).sessionId, access.sessionId)

  const ownerOnly = await mintSessionToken({ grant: [] }, { sessionId: session.sessionId })
    .then(() => undefined)
    .catch((error: unknown) => error)
  t.ok(ownerOnly instanceof OwnerOnlyError, 'a session id on a mint is refused')

  await session.close()
  const afterClose = await session.heartbeat().catch((error: unknown) => error)
  t.ok(afterClose instanceof SessionInvalidatedError, 'the handle ends with close()')
  t.is((afterClose as InstanceType<typeof SessionInvalidatedError>).reason, 'closed')

  const reused = await connectSession(access.descriptor).catch((error: unknown) => error)
  t.ok(reused instanceof SessionTokenRejectedError, 'a token opens one session, once')

  t.ok(await (await import('@/client/api')).heartbeat(), 'the owner keeps its runtime')
})

test('a connect that times out before its socket opens leaves the token unused', async function (t) {
  t.timeout(60_000)

  delete process.env['QVAC_WORKER_PATH']

  const { mintSessionToken } = await import('@/client/api')
  const { connectSession } = await import('@/client/connect-session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  const { EndpointConnectFailedError } = await import('@/utils/errors-server')

  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  const access = await mintSessionToken({ grant: [] })
  const connecting = connectSession(access.descriptor, { timeoutMs: 0 })
  // Holding the thread past the time limit makes the timer run before the
  // event loop reports the open socket: the event loop runs due timers first.
  const until = Date.now() + 50
  while (Date.now() < until) {
    // Busy wait: no callback may run until the time limit has passed.
  }
  const timedOut = await connecting.catch((error: unknown) => error)
  t.ok(timedOut instanceof EndpointConnectFailedError, 'the connect fails')
  t.is((timedOut as InstanceType<typeof EndpointConnectFailedError>).reason, 'timeout')

  await new Promise<void>((resolve) => setTimeout(resolve, 300))
  const session = await connectSession(access.descriptor)
  t.is(session.sessionId, access.sessionId, 'the same descriptor still opens its session')
  await session.close()
})

test('a runtime at its connection limit refuses a caller with reason capacity', async function (t) {
  t.timeout(60_000)

  delete process.env['QVAC_WORKER_PATH']

  const net = await import('node:net')
  const { MAX_ENDPOINT_CONNECTIONS, parseSessionDescriptor } =
    await import('@qvac/inference/surface')
  const { mintSessionToken } = await import('@/client/api')
  const { connectSession } = await import('@/client/connect-session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  const { EndpointConnectFailedError } = await import('@/utils/errors-server')

  const held: import('node:net').Socket[] = []
  t.teardown(async () => {
    for (const socket of held) socket.destroy()
    resetSessionRegistry()
    await close()
  })

  const access = await mintSessionToken({ grant: [] })
  const { address } = parseSessionDescriptor(access.descriptor)
  // Connections that never send `hello` still hold a slot until the handshake time limit.
  for (let i = 0; i < MAX_ENDPOINT_CONNECTIONS; i++) {
    const socket = net.createConnection(address)
    socket.on('error', () => {})
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
    held.push(socket)
  }

  const refused = await connectSession(access.descriptor).catch((error: unknown) => error)
  t.ok(refused instanceof EndpointConnectFailedError, 'the connect fails')
  const failure = refused as InstanceType<typeof EndpointConnectFailedError>
  t.is(failure.reason, 'capacity')
  t.is(failure.recoverable, true)

  held.pop()!.destroy()
  let session = await connectSession(access.descriptor).catch((error: unknown) => error)
  for (let i = 0; i < 40 && session instanceof EndpointConnectFailedError; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    session = await connectSession(access.descriptor).catch((error: unknown) => error)
  }
  t.is(
    (session as { sessionId?: string }).sessionId,
    access.sessionId,
    'the same descriptor opens its session once a connection has ended'
  )
  await (session as { close(): Promise<void> }).close()
})

test('a caller that closes its session at the connection limit can connect again at once', async function (t) {
  t.timeout(60_000)

  delete process.env['QVAC_WORKER_PATH']

  const net = await import('node:net')
  const { MAX_ENDPOINT_CONNECTIONS, parseSessionDescriptor } =
    await import('@qvac/inference/surface')
  const { mintSessionToken } = await import('@/client/api')
  const { connectSession } = await import('@/client/connect-session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')

  const held: import('node:net').Socket[] = []
  t.teardown(async () => {
    for (const socket of held) socket.destroy()
    resetSessionRegistry()
    await close()
  })

  const first = await mintSessionToken({ grant: [] })
  const second = await mintSessionToken({ grant: [] })
  const { address } = parseSessionDescriptor(first.descriptor)
  for (let i = 0; i < MAX_ENDPOINT_CONNECTIONS - 1; i++) {
    const socket = net.createConnection(address)
    socket.on('error', () => {})
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
    held.push(socket)
  }
  const session = await connectSession(first.descriptor)
  await session.close()

  const next = await connectSession(second.descriptor).catch((error: unknown) => error)
  t.is(
    (next as { sessionId?: string }).sessionId,
    second.sessionId,
    'the slot of the closed session is free when close() resolves'
  )
  await (next as { close(): Promise<void> }).close()
})

test('the owner closing a minted session ends the caller handle as disconnected', async function (t) {
  t.timeout(60_000)

  delete process.env['QVAC_WORKER_PATH']

  const { mintSessionToken } = await import('@/client/api')
  const { connectSession } = await import('@/client/connect-session')
  const { close, send } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  const { SessionInvalidatedError } = await import('@/utils/errors-client')

  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  const access = await mintSessionToken({ grant: [] })
  const session = await connectSession(access.descriptor)
  await session.heartbeat()

  await send({ type: 'closeSession', sessionId: access.sessionId })

  let later: unknown
  for (let i = 0; i < 40; i++) {
    later = await session.heartbeat().catch((error: unknown) => error)
    if (later instanceof SessionInvalidatedError) break
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
  }
  t.ok(later instanceof SessionInvalidatedError, 'a later call fails locally')
  t.is((later as InstanceType<typeof SessionInvalidatedError>).reason, 'disconnected')
  t.ok(await (await import('@/client/api')).heartbeat(), 'the owner keeps its runtime')
})

test('a caller loses its session when the owner closes the worker', async function (t) {
  t.timeout(60_000)

  delete process.env['QVAC_WORKER_PATH']

  const { mintSessionToken } = await import('@/client/api')
  const { connectSession } = await import('@/client/connect-session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  const { EndpointConnectionLostError } = await import('@/utils/errors-server')
  const { SessionInvalidatedError } = await import('@/utils/errors-client')

  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  const sessions = [
    await connectSession((await mintSessionToken({ grant: [] })).descriptor),
    await connectSession((await mintSessionToken({ grant: [] })).descriptor)
  ]
  for (const session of sessions) await session.heartbeat()

  await close()

  for (const session of sessions) {
    // Whether the socket has reported its end yet decides which of the two it is.
    const lost = await session.heartbeat().catch((error: unknown) => error)
    t.ok(
      lost instanceof EndpointConnectionLostError || lost instanceof SessionInvalidatedError,
      'a call after the worker stopped fails with the end of the connection'
    )
    const later = await session.heartbeat().catch((error: unknown) => error)
    t.ok(later instanceof SessionInvalidatedError, 'and the handle has ended')
    t.is((later as InstanceType<typeof SessionInvalidatedError>).reason, 'disconnected')
  }
})
