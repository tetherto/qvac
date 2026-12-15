import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import type { EndpointCrypto } from '@/endpoint/protocol'

/** The HMAC-SHA256 and random bytes of the runtime endpoint, on Bare. */
export const bareEndpointCrypto: EndpointCrypto = {
  hmac: (key, data) =>
    crypto.createHmac('sha-256', Buffer.from(key)).update(Buffer.from(data)).digest(),
  randomBytes: (size) => crypto.randomBytes(size)
}
