import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import Buffer from 'bare-buffer'
import { SessionEndpointUnavailableError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { getQvacPath } from '@/utils/qvac-paths'

const logger = getEngineLogger()

// One socket file per running runtime, so the directory lists the running runtimes.
const ENDPOINT_DIR = 'runtimes'

// The longest socket path the kernel accepts, in bytes without the terminator.
const DARWIN_SOCKET_PATH_LIMIT = 103
const DEFAULT_SOCKET_PATH_LIMIT = 107

function socketPathLimit(): number {
  return os.platform() === 'darwin' ? DARWIN_SOCKET_PATH_LIMIT : DEFAULT_SOCKET_PATH_LIMIT
}

/**
 * Refuses the endpoint on iOS and Android. There the socket is reachable only
 * from the app that owns the runtime, and that app already reaches the runtime
 * as its owner. A worklet is a thread of the app's process, so a second worklet
 * as a caller is not isolated from the owner either. Code of the app that needs
 * a limited handle uses `openSession()`.
 *
 * @throws {SessionEndpointUnavailableError} On iOS and Android.
 */
export function assertSessionEndpointPlatform(platform: string): void {
  if (platform === 'ios' || platform === 'android') {
    throw new SessionEndpointUnavailableError(
      `a runtime on ${platform} accepts no session connections, since only the app that owns it can reach it; use openSession() for a limited handle`
    )
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    os.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// A runtime that was killed leaves its socket file behind. Each file name
// starts with the pid of the process that made it. Only socket files are
// removed, so a file of another program with such a name stays.
function removeSocketsOfDeadProcesses(dir: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(dir) as unknown as string[]
  } catch {
    return
  }
  for (const name of names) {
    const pid = Number(name.split('.')[0])
    if (!Number.isInteger(pid) || pid === os.pid() || isProcessAlive(pid)) continue
    const file = path.join(dir, name)
    try {
      if (fs.lstatSync(file).isSocket()) fs.unlinkSync(file)
    } catch (error) {
      logger.debug(`Could not remove the socket file ${name} of a process that exited:`, error)
    }
  }
}

/**
 * Creates the directory of the socket file, or takes the one already there,
 * restricts it to the current user and removes the socket files that runtimes
 * which exited left in it.
 *
 * The temporary directory is shared with other users, who can create this
 * path first: as a link to a directory of the current user, or as a
 * directory of their own. The runtime writes and deletes files in the
 * directory, so it uses only a directory, not a link, that the current user
 * owns. Once the current user owns it, no other user can replace it.
 *
 * @throws {SessionEndpointUnavailableError} When the directory cannot be
 *   created or is not a directory of the current user.
 */
export function prepareSocketDirectory(dir: string): void {
  let owned: boolean
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(dir)
    owned = stat.isDirectory() && stat.uid === os.userInfo().uid
  } catch (cause) {
    throw new SessionEndpointUnavailableError(`cannot prepare the directory ${dir}`, cause)
  }
  if (!owned) {
    throw new SessionEndpointUnavailableError(
      `${dir} is a link or a directory of another user, which this runtime does not use`
    )
  }
  try {
    fs.chmodSync(dir, 0o700)
  } catch (cause) {
    throw new SessionEndpointUnavailableError(`cannot prepare the directory ${dir}`, cause)
  }
  removeSocketsOfDeadProcesses(dir)
}

/**
 * Name of the socket directory under the temporary directory. Other users can
 * share that directory (`/tmp`), and a directory one user made private cannot
 * serve another, so the name carries the user id.
 */
export function tempEndpointDirName(uid: number): string {
  return `qvac-runtimes-${uid}`
}

export interface SocketPlace {
  /** Directory of the socket file, private to the current user. */
  dir: string
  /** Path of the socket file. */
  address: string
}

export interface SocketPlaceOptions {
  /** The `runtimes` directory under the runtime's `.qvac` directory. */
  homeEndpointDir: string
  tempDir: string
  /** Name of the directory under `tempDir`; see `tempEndpointDirName`. */
  tempDirName: string
  pid: number
  runtimeId: string
  /** The longest socket path the platform accepts, in bytes. */
  limit: number
}

/**
 * Where the socket file goes: under the runtime's home directory when that
 * path fits the platform's limit, otherwise under the temporary directory,
 * with the shorter file name below.
 *
 * @throws {SessionEndpointUnavailableError} When neither path fits.
 */
export function chooseSocketPlace(options: SocketPlaceOptions): SocketPlace {
  const { homeEndpointDir, tempDir, tempDirName, pid, runtimeId, limit } = options
  const tempEndpointDir = path.join(tempDir, tempDirName)
  const places: SocketPlace[] = [
    {
      dir: homeEndpointDir,
      address: path.join(homeEndpointDir, `${pid}.${runtimeId.slice(0, 6)}`)
    },
    {
      dir: tempEndpointDir,
      address: path.join(tempEndpointDir, `${pid}.${runtimeId.slice(0, 4)}`)
    }
  ]
  const fitting = places.find((place) => Buffer.byteLength(place.address) <= limit)
  if (fitting) return fitting
  const lengths = places
    .map((place) => `${place.address} (${Buffer.byteLength(place.address)} bytes)`)
    .join(' and ')
  throw new SessionEndpointUnavailableError(
    `the socket paths ${lengths} are longer than the ${limit} bytes this platform accepts`
  )
}

/**
 * The address this runtime listens on for session connections. This is the
 * only place the endpoint differs by platform: iOS and Android have none,
 * Windows has named pipes, which have no file, and Linux and macOS have a
 * socket file.
 *
 * The socket file lives in a directory only the current user can write to, so
 * no other user can replace the path. `ownerOnly` on the listener restricts who
 * may connect.
 *
 * @throws {SessionEndpointUnavailableError} On iOS and Android, or when the
 *   directory cannot be prepared or the socket path is longer than the
 *   platform accepts.
 */
export function prepareEndpointAddress(runtimeId: string): string {
  assertSessionEndpointPlatform(os.platform())
  if (os.platform() === 'win32') return `\\\\.\\pipe\\qvac-${runtimeId}`

  const { dir, address } = chooseSocketPlace({
    homeEndpointDir: getQvacPath(ENDPOINT_DIR),
    tempDir: os.tmpdir(),
    tempDirName: tempEndpointDirName(os.userInfo().uid),
    pid: os.pid(),
    runtimeId,
    limit: socketPathLimit()
  })
  prepareSocketDirectory(dir)
  return address
}

/** Removes the socket file of a listener that closed. A named pipe has none. */
export function releaseEndpointAddress(address: string): void {
  if (os.platform() === 'win32') return
  try {
    fs.unlinkSync(address)
  } catch {
    // Already removed when the listener closed.
  }
}
