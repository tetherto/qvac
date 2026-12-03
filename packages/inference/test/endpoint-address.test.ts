import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import Pipe from 'bare-pipe'
import { chooseSocketPlace, prepareSocketDirectory, tempEndpointDirName } from '@/endpoint/address'
import { SessionEndpointUnavailableError as EndpointUnavailable } from '@/errors'

const SessionEndpointUnavailableError = EndpointUnavailable as unknown as new () => Error

const RUNTIME_ID = '0123456789abcdef'

test('the socket file goes under the home directory when that path fits', function (t) {
  const place = chooseSocketPlace({
    homeEndpointDir: '/home/user/.qvac/runtimes',
    tempDir: '/tmp',
    tempDirName: tempEndpointDirName('linux', 1000),
    pid: 4321,
    runtimeId: RUNTIME_ID,
    limit: 107
  })
  t.is(place.dir, '/home/user/.qvac/runtimes')
  t.is(place.address, '/home/user/.qvac/runtimes/4321.012345')
})

test('an iOS app container gets a socket path within 103 bytes', function (t) {
  // The paths of an app on a device, with the longest process id iOS gives.
  const container =
    '/private/var/mobile/Containers/Data/Application/0A1B2C3D-0A1B-0A1B-0A1B-0A1B2C3D4E5F'
  const place = chooseSocketPlace({
    homeEndpointDir: `${container}/Documents/.qvac/runtimes`,
    tempDir: `${container}/tmp/`,
    // 501 is the user every iOS app runs as.
    tempDirName: tempEndpointDirName('ios', 501),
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

test('users who share the temporary directory get a socket directory each', function (t) {
  const longHome = `/home/${'u'.repeat(90)}/.qvac/runtimes`
  const placeOf = (uid: number) =>
    chooseSocketPlace({
      homeEndpointDir: longHome,
      tempDir: '/tmp',
      tempDirName: tempEndpointDirName('linux', uid),
      pid: 4321,
      runtimeId: RUNTIME_ID,
      limit: 107
    })
  t.is(placeOf(1000).dir, '/tmp/qvac-runtimes-1000')
  t.is(placeOf(1001).dir, '/tmp/qvac-runtimes-1001')
})

test('no socket path is chosen when neither directory fits', function (t) {
  const long = `/${'d'.repeat(120)}`
  t.exception(
    () =>
      chooseSocketPlace({
        homeEndpointDir: `${long}/.qvac/runtimes`,
        tempDir: long,
        tempDirName: tempEndpointDirName('linux', 1000),
        pid: 4321,
        runtimeId: RUNTIME_ID,
        limit: 107
      }),
    SessionEndpointUnavailableError
  )
})

// Larger than any pid a system gives, so no process has it.
const DEAD_PID = 2_000_000_000

function workDir(t: { teardown(fn: () => void): void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-dir-'))
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('a link at the socket directory path is refused and its target is left alone', function (t) {
  if (os.platform() === 'win32') return t.pass('Windows uses named pipes')
  const work = workDir(t)
  const target = path.join(work, 'target')
  fs.mkdirSync(target, { mode: 0o755 })
  const otherFile = path.join(target, `${DEAD_PID}.records`)
  fs.writeFileSync(otherFile, 'data')
  const link = path.join(work, 'qe')
  fs.symlinkSync(target, link)

  t.exception(() => prepareSocketDirectory(link), SessionEndpointUnavailableError)
  t.is(fs.statSync(target).mode & 0o777, 0o755, 'the permissions of the target are unchanged')
  t.ok(fs.existsSync(otherFile), 'no file in the target is deleted')
})

test('only socket files of exited processes are removed from the socket directory', async function (t) {
  if (os.platform() === 'win32') return t.pass('Windows uses named pipes')
  const dir = path.join(workDir(t), 'ep')
  fs.mkdirSync(dir, { mode: 0o755 })
  const otherFile = path.join(dir, `${DEAD_PID}.records`)
  fs.writeFileSync(otherFile, 'data')
  const leftSocket = path.join(dir, `${DEAD_PID}.abcd`)
  const server = Pipe.createServer(() => {})
  await new Promise<void>((resolve) => server.listen(leftSocket, () => resolve()))
  t.teardown(() => new Promise<void>((resolve) => server.close(() => resolve())))

  prepareSocketDirectory(dir)
  t.is(fs.statSync(dir).mode & 0o777, 0o700, 'only the user can use the directory')
  t.absent(fs.existsSync(leftSocket), 'the socket file named for an exited process is removed')
  t.ok(fs.existsSync(otherFile), 'a regular file with such a name stays')
})
