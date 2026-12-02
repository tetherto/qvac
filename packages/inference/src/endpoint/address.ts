import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import Buffer from 'bare-buffer'
import { SessionEndpointUnavailableError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { getQvacPath } from '@/utils/qvac-paths'

const logger = getEngineLogger()

const ENDPOINT_DIR = 'ep'
// Two bytes, because this name is used only where the path is close to the limit.
const TEMP_ENDPOINT_DIR = 'qe'

// The longest socket path the kernel accepts, in bytes without the terminator.
const DARWIN_SOCKET_PATH_LIMIT = 103
const DEFAULT_SOCKET_PATH_LIMIT = 107

function socketPathLimit(): number {
  const platform = os.platform()
  return platform === 'darwin' || platform === 'ios'
    ? DARWIN_SOCKET_PATH_LIMIT
    : DEFAULT_SOCKET_PATH_LIMIT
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
// starts with the pid of the process that made it.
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
    try {
      fs.unlinkSync(path.join(dir, name))
    } catch (error) {
      logger.debug(`Could not remove the socket file ${name} of a process that exited:`, error)
    }
  }
}

export interface SocketPlace {
  /** Directory of the socket file, private to the current user. */
  dir: string
  /** Path of the socket file. */
  address: string
}

export interface SocketPlaceOptions {
  /** The `ep` directory under the runtime's `.qvac` directory. */
  homeEndpointDir: string
  tempDir: string
  pid: number
  runtimeId: string
  /** The longest socket path the platform accepts, in bytes. */
  limit: number
}

/**
 * Where the socket file goes: under the runtime's home directory when that
 * path fits the platform's limit, otherwise under the temporary directory. An
 * iOS app's Documents directory is 86 bytes long, which leaves too little of
 * the 103 bytes for `.qvac/ep/<pid>.<id>`; the app's temporary directory with
 * the shorter names below fits.
 *
 * @throws {SessionEndpointUnavailableError} When neither path fits.
 */
export function chooseSocketPlace(options: SocketPlaceOptions): SocketPlace {
  const { homeEndpointDir, tempDir, pid, runtimeId, limit } = options
  const tempEndpointDir = path.join(tempDir, TEMP_ENDPOINT_DIR)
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
 * only place the endpoint differs by platform: Windows has named pipes, which
 * have no file, and every other platform has a socket file.
 *
 * The socket file lives in a directory only the current user can write to, so
 * no other user can replace the path. `ownerOnly` on the listener restricts who
 * may connect.
 *
 * @throws {SessionEndpointUnavailableError} When the directory cannot be
 *   prepared or the socket path is longer than the platform accepts.
 */
export function prepareEndpointAddress(runtimeId: string): string {
  if (os.platform() === 'win32') return `\\\\.\\pipe\\qvac-${runtimeId}`

  const { dir, address } = chooseSocketPlace({
    homeEndpointDir: getQvacPath(ENDPOINT_DIR),
    tempDir: os.tmpdir(),
    pid: os.pid(),
    runtimeId,
    limit: socketPathLimit()
  })
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Fails for a directory another user made, which this runtime must not use.
    fs.chmodSync(dir, 0o700)
  } catch (cause) {
    throw new SessionEndpointUnavailableError(`cannot prepare the directory ${dir}`, cause)
  }
  removeSocketsOfDeadProcesses(dir)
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
