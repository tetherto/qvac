import test from 'brittle'
import { chooseSocketPlace } from '@/endpoint/address'
import { SessionEndpointUnavailableError as EndpointUnavailable } from '@/errors'

const SessionEndpointUnavailableError = EndpointUnavailable as unknown as new () => Error

const RUNTIME_ID = '0123456789abcdef'

test('the socket file goes under the home directory when that path fits', function (t) {
  const place = chooseSocketPlace({
    homeEndpointDir: '/home/user/.qvac/ep',
    tempDir: '/tmp',
    pid: 4321,
    runtimeId: RUNTIME_ID,
    limit: 107
  })
  t.is(place.dir, '/home/user/.qvac/ep')
  t.is(place.address, '/home/user/.qvac/ep/4321.012345')
})

test('an iOS app container gets a socket path within 103 bytes', function (t) {
  // The paths of an app on a device, with the longest process id iOS gives.
  const container =
    '/private/var/mobile/Containers/Data/Application/0A1B2C3D-0A1B-0A1B-0A1B-0A1B2C3D4E5F'
  const place = chooseSocketPlace({
    homeEndpointDir: `${container}/Documents/.qvac/ep`,
    tempDir: `${container}/tmp/`,
    pid: 99998,
    runtimeId: RUNTIME_ID,
    limit: 103
  })
  t.is(
    place.dir,
    `${container}/tmp/qe`,
    'the home path is too long, so the temporary directory is used'
  )
  t.is(place.address, `${container}/tmp/qe/99998.0123`)
  t.ok(place.address.length <= 103)
})

test('no socket path is chosen when neither directory fits', function (t) {
  const long = `/${'d'.repeat(120)}`
  t.exception(
    () =>
      chooseSocketPlace({
        homeEndpointDir: `${long}/.qvac/ep`,
        tempDir: long,
        pid: 4321,
        runtimeId: RUNTIME_ID,
        limit: 107
      }),
    SessionEndpointUnavailableError
  )
})
