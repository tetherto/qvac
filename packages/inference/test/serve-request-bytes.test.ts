import test from 'brittle'
import { handleRequest } from '@/endpoint/serve-request'

// A browser worker receives each request as a plain Uint8Array, whose
// toString() lists its numbers instead of decoding UTF-8.
test('handleRequest decodes a request sent as a plain Uint8Array', async (t) => {
  const json = JSON.stringify({ type: 'heartbeat' })
  const data = new Uint8Array(json.length)
  for (let i = 0; i < json.length; i++) data[i] = json.charCodeAt(i)
  t.not(data.toString(), json, 'the bytes do not decode themselves')

  let replied: string | undefined
  const req = {
    data,
    reply(payload: string | Uint8Array) {
      replied = typeof payload === 'string' ? payload : String(payload)
    }
  }
  await handleRequest(req as never)
  t.ok(replied, 'the handler replied')
  // With no plugins registered the request fails in dispatch, which it only
  // reaches once its JSON was decoded and parsed.
  t.is(JSON.parse(replied!).name, 'PLUGINS_NOT_REGISTERED', 'the request was parsed and dispatched')
})
