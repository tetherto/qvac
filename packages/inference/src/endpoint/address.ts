import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import Buffer from 'bare-buffer'
import { SessionEndpointUnavailableError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { getQvacPath } from '@/utils/qvac-paths'

const logger = getEngineLogger()

const ENDPOINT_DIR = 'ep'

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

  const dir = getQvacPath(ENDPOINT_DIR)
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.chmodSync(dir, 0o700)
  } catch (cause) {
    throw new SessionEndpointUnavailableError(`cannot prepare the directory ${dir}`, cause)
  }
  removeSocketsOfDeadProcesses(dir)

  const address = path.join(dir, `${os.pid()}.${runtimeId.slice(0, 6)}`)
  const limit = socketPathLimit()
  const length = Buffer.byteLength(address)
  if (length > limit) {
    throw new SessionEndpointUnavailableError(
      `the socket path ${address} is ${length} bytes long and this platform accepts ${limit}`
    )
  }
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
