import { mock, test } from 'node:test'
import assert from 'node:assert/strict'

// The host modules of React Native and Bare cannot open the runtime's socket.
// This runs connectSession over the Bare one.

const bareHost = await import('@/client/rpc/bare-client')
mock.module('#rpc', { namedExports: { ...bareHost } })

const { connectSession } = await import('@/client/connect-session')
const { SessionConnectUnavailableError } = await import('@/utils/errors-client')

// A well-formed descriptor; nothing listens at its address.
const DESCRIPTOR =
  'qvac-session-1:7b2261646472657373223a222f746d702f71652f343332312ec3a9616263222c22746f6b656e223a2230303031303230333034303530363037303830393061306230633064306530663130313131323133313431353136313731383139316131623163316431653166222c2272756e74696d654964223a2230313233343536373839616263646566227d'

test('connectSession fails with SessionConnectUnavailableError on a host without a socket', async () => {
  await assert.rejects(
    connectSession(DESCRIPTOR),
    (error) => error instanceof SessionConnectUnavailableError
  )
})
