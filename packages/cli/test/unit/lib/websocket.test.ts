import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { RequestRejectedByPolicyError, SDK_SERVER_ERROR_CODES } from '@qvac/sdk'
import { createLogger } from '@/logger'
import { HttpError } from '@/serve/lib/http-error'
import {
  WS_CLOSE,
  closeWithError,
  parseControlFrame,
  sendBinary,
  wsErrorFor,
  type WsSocket
} from '@/serve/lib/websocket'

const logger = createLogger('silent')

function fakeSocket(): WsSocket & {
  readyState: number
  bufferedAmount: number
  sent: unknown[]
  closed?: [number, string] | undefined
} {
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    sent: [] as unknown[],
    closed: undefined as [number, string] | undefined,
    send(data: string | Buffer) {
      socket.sent.push(typeof data === 'string' ? JSON.parse(data) : data)
    },
    close(code: number, reason: string) {
      socket.closed = [code, reason]
      socket.readyState = 3
    },
    on() {
      return socket
    }
  }
  return socket
}

describe('wsErrorFor', () => {
  it('keeps an HttpError code and closes 1008 for a client error', () => {
    const { event, closeCode } = wsErrorFor(
      new HttpError(400, 'invalid_event', 'bad frame'),
      logger,
      'test'
    )
    assert.deepEqual(event, {
      type: 'error',
      error: { message: 'bad frame', type: 'invalid_request_error', code: 'invalid_event' }
    })
    assert.equal(closeCode, WS_CLOSE.policyViolation)
  })

  it('closes 1013 for a busy or suspended runtime', () => {
    const blocked = Object.assign(new Error('blocked'), {
      code: SDK_SERVER_ERROR_CODES.LIFECYCLE_OPERATION_BLOCKED
    })
    const suspended = wsErrorFor(blocked, logger, 'test')
    assert.equal(suspended.event.error.code, 'runtime_suspended')
    assert.equal(suspended.closeCode, WS_CLOSE.tryAgainLater)

    const rejected = wsErrorFor(
      new RequestRejectedByPolicyError('req-1', 'queue', 'm1', 'queue full'),
      logger,
      'test'
    )
    assert.equal(rejected.event.error.code, 'request_rejected_by_policy')
    assert.equal(rejected.closeCode, WS_CLOSE.tryAgainLater)
  })

  it('hides an unknown failure behind internal_error', () => {
    const { event, closeCode } = wsErrorFor(new Error('worker stack trace'), logger, 'test')
    assert.deepEqual(event.error, {
      message: 'An internal error occurred.',
      type: 'server_error',
      code: 'internal_error'
    })
    assert.equal(closeCode, WS_CLOSE.internalError)
  })
})

describe('closeWithError', () => {
  it('sends the error event before closing, and nothing once closed', () => {
    const socket = fakeSocket()
    closeWithError(socket, new HttpError(404, 'model_not_found', 'nope'), logger, 'test')
    assert.equal(socket.sent.length, 1)
    assert.deepEqual(socket.closed, [WS_CLOSE.policyViolation, 'model_not_found'])

    closeWithError(socket, new Error('late'), logger, 'test')
    assert.equal(socket.sent.length, 1)
  })
})

describe('sendBinary', () => {
  const limits = { highWaterBytes: 4, stallTimeoutMs: 1000, pollMs: 5 }

  it('returns at once while the backlog is under the mark', async () => {
    const socket = fakeSocket()
    socket.bufferedAmount = 4
    await sendBinary(socket, Buffer.from([1]), limits)
    assert.equal(socket.sent.length, 1)
  })

  it('waits for the client to drain the backlog', async () => {
    const socket = fakeSocket()
    socket.bufferedAmount = 10
    let settled = false
    const sent = sendBinary(socket, Buffer.from([1]), limits).then(() => (settled = true))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(settled, false)
    socket.bufferedAmount = 3
    await sent
    assert.equal(settled, true)
  })

  it('rejects with output_timeout when the backlog stays above the mark', async () => {
    const socket = fakeSocket()
    socket.bufferedAmount = 10
    await assert.rejects(
      sendBinary(socket, Buffer.from([1]), { ...limits, stallTimeoutMs: 20 }),
      (err) => err instanceof HttpError && err.status === 408 && err.code === 'output_timeout'
    )
    assert.equal(wsErrorFor(new HttpError(408, 'output_timeout', 'x'), logger, 't').closeCode, 1008)
  })

  it('stops waiting, and sends nothing, once the socket closes', async () => {
    const socket = fakeSocket()
    socket.bufferedAmount = 10
    const sent = sendBinary(socket, Buffer.from([1]), limits)
    socket.readyState = 3
    await sent
    await sendBinary(socket, Buffer.from([2]), limits)
    assert.equal(socket.sent.length, 1)
  })
})

describe('parseControlFrame', () => {
  const schema = z.object({ type: z.literal('ping') }).strict()

  it('parses a matching frame from any ws payload shape', () => {
    const json = Buffer.from('{"type":"ping"}')
    assert.deepEqual(parseControlFrame(schema, json), { type: 'ping' })
    assert.deepEqual(parseControlFrame(schema, [json.subarray(0, 4), json.subarray(4)]), {
      type: 'ping'
    })
  })

  it('returns null for invalid JSON or a frame outside the schema', () => {
    assert.equal(parseControlFrame(schema, Buffer.from('{nope')), null)
    assert.equal(parseControlFrame(schema, Buffer.from('{"type":"pong"}')), null)
  })
})
