import { promises as fsp } from 'node:fs'
import path from 'node:path'
import {
  declaredBackendFiles,
  planBackendSelection,
  type BackendSelection
} from '@/commands/native/backends'
import {
  collectLinkedPackages,
  findNativeConflicts,
  isAddonLibrary,
  isLinkedFile,
  listCompanionLibraries,
  type WorkerBundle
} from '@/commands/native/packages'
import { formatAddonId } from '@/commands/verify/addon-source'

export interface ArtifactFile {
  /** The file's `/`-separated path inside the artifact. */
  path: string
  /** The file's size once unpacked. */
  bytes: number
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50
const END_RECORD_BYTES = 22
const ENTRY_HEADER_BYTES = 46
const MAX_COMMENT_BYTES = 0xffff
const ZIP64_MARKER = 0xffffffff

/** The files of a zip archive, such as an APK, AAB or IPA, read from its central directory. */
async function listArchiveFiles(archivePath: string): Promise<ArtifactFile[]> {
  const handle = await fsp.open(archivePath, 'r')
  try {
    const { size } = await handle.stat()
    const tailBytes = Math.min(size, END_RECORD_BYTES + MAX_COMMENT_BYTES)
    const tail = Buffer.alloc(tailBytes)
    await handle.read(tail, 0, tailBytes, size - tailBytes)
    let end = -1
    for (let offset = tailBytes - END_RECORD_BYTES; offset >= 0; offset--) {
      if (tail.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) {
        end = offset
        break
      }
    }
    if (end === -1) throw new Error(`${archivePath} is not a zip archive`)

    const directoryBytes = tail.readUInt32LE(end + 12)
    const directoryOffset = tail.readUInt32LE(end + 16)
    if (directoryBytes === ZIP64_MARKER || directoryOffset === ZIP64_MARKER) {
      throw new Error(`${archivePath} is a zip64 archive, which is not read; unpack it first`)
    }
    const directory = Buffer.alloc(directoryBytes)
    await handle.read(directory, 0, directoryBytes, directoryOffset)

    const files: ArtifactFile[] = []
    let offset = 0
    while (offset + ENTRY_HEADER_BYTES <= directoryBytes) {
      if (directory.readUInt32LE(offset) !== CENTRAL_DIRECTORY_ENTRY) break
      const bytes = directory.readUInt32LE(offset + 24)
      const nameBytes = directory.readUInt16LE(offset + 28)
      const extraBytes = directory.readUInt16LE(offset + 30)
      const commentBytes = directory.readUInt16LE(offset + 32)
      const name = directory.toString(
        'utf8',
        offset + ENTRY_HEADER_BYTES,
        offset + ENTRY_HEADER_BYTES + nameBytes
      )
      if (!name.endsWith('/')) files.push({ path: name, bytes })
      offset += ENTRY_HEADER_BYTES + nameBytes + extraBytes + commentBytes
    }
    return files
  } finally {
    await handle.close()
  }
}

async function listFolderFiles(root: string, dir = root): Promise<ArtifactFile[]> {
  const files: ArtifactFile[] = []
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await listFolderFiles(root, entryPath)))
    } else if (entry.isFile()) {
      files.push({
        path: path.relative(root, entryPath).split(path.sep).join('/'),
        bytes: (await fsp.stat(entryPath)).size
      })
    }
  }
  return files
}

/** A shared library or Bare addon, or the binary of an Apple framework. */
const NATIVE_FILE = /\.(?:so|dll|dylib|bare)(?:\.\d+)*$|(?:^|\/)([^/]+)\.framework\/\1$/

export type NativeArtifactIssueCode =
  | 'missing-native-library'
  | 'missing-backend'
  | 'unexpected-backend'
  | 'native-conflict'
  | 'artifact-too-large'

export interface NativeArtifactIssue {
  code: NativeArtifactIssueCode
  host?: string
  message: string
}

export interface CheckNativeArtifactOptions {
  /** An `.apk`, `.aab`, `.ipa` or other zip archive, or a folder such as an `.app` or an unpacked build. */
  artifactPath: string
  projectRoot?: string | undefined
  /** The bundle of every worker the app starts. */
  bundles: WorkerBundle[]
  /** The hosts the artifact runs on. */
  hosts: string[]
  /** The backends the app keeps. A host it leaves out must hold every backend its packages declare. */
  backends?: BackendSelection | undefined
  /** The largest size the artifact may have: the archive's size, or the folder's total. */
  maxBytes?: number | undefined
}

export interface CheckNativeArtifactResult {
  /** The archive's size, or the total of the folder's files. */
  artifactBytes: number
  /** The unpacked size of the native libraries in the artifact. */
  nativeBytes: number
  /** The native libraries in the artifact, largest first. */
  nativeFiles: ArtifactFile[]
  /** Per host, the declared backends whose files are all in the artifact, and those with a file missing. */
  backends: Record<string, { present: string[]; missing: string[] }>
  issues: NativeArtifactIssue[]
}

/**
 * Checks a built application for the native libraries its workers link, the
 * backends it is meant to hold and its size. Throws
 * `BackendSelectionRejectedError` when `backends` cannot be applied to the
 * packages the workers link.
 */
export async function checkNativeArtifact(
  options: CheckNativeArtifactOptions
): Promise<CheckNativeArtifactResult> {
  const { artifactPath, hosts } = options
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd())
  const stat = await fsp.stat(artifactPath)
  const files = stat.isDirectory()
    ? await listFolderFiles(artifactPath)
    : await listArchiveFiles(artifactPath)
  const artifactBytes = stat.isDirectory()
    ? files.reduce((total, file) => total + file.bytes, 0)
    : stat.size

  const packages = await collectLinkedPackages(projectRoot, options.bundles, hosts)
  const selection = options.backends ?? {}
  const plan = await planBackendSelection(packages, selection)
  const issues: NativeArtifactIssue[] = []

  for (const conflict of await findNativeConflicts(packages, hosts)) {
    issues.push({ code: 'native-conflict', host: conflict.host, message: conflict.message })
  }

  const backends: CheckNativeArtifactResult['backends'] = {}
  for (const host of hosts) {
    for (const pkg of packages) {
      if (!pkg.hosts.includes(host)) continue
      if (files.some((file) => isAddonLibrary(file.path, pkg, host))) continue
      issues.push({
        code: 'missing-native-library',
        host,
        message: `${formatAddonId(pkg)} is linked by ${pkg.workers.join(', ')} for ${host}, and the artifact holds no library for it.`
      })
    }

    // The addon cannot load without the companion libraries it links against.
    // On iOS a linker turns each into a framework under another name, so they
    // are matched only where they keep their file name.
    // Backend files are checked against the selection below.
    if (!host.startsWith('ios-')) {
      const backendFiles = declaredBackendFiles(packages, host)
      for (const pkg of packages) {
        if (!pkg.hosts.includes(host)) continue
        for (const companion of await listCompanionLibraries(pkg, host)) {
          const isBackend = backendFiles.some(
            (entry) => entry.pkg === pkg && entry.file === companion
          )
          if (isBackend) continue
          if (files.some((file) => isLinkedFile(file.path, pkg, companion, host))) continue
          issues.push({
            code: 'missing-native-library',
            host,
            message: `${path.posix.basename(companion)}, which ${formatAddonId(pkg)} ships beside its addon for ${host}, is not in the artifact.`
          })
        }
      }
    }

    const present = new Set<string>()
    const missing = new Set<string>()
    for (const entry of declaredBackendFiles(packages, host)) {
      const found = files.some((file) => isLinkedFile(file.path, entry.pkg, entry.file, host))
      const leftOut = plan.remove.some(
        (removed) => removed.pkg === entry.pkg && removed.file === entry.file
      )
      if (found && leftOut) {
        issues.push({
          code: 'unexpected-backend',
          host,
          message: `${path.posix.basename(entry.file)} of backend ${entry.backend} is in the artifact, and the selection for ${host} leaves ${entry.backend} out.`
        })
      }
      if (!found && !leftOut) {
        issues.push({
          code: 'missing-backend',
          host,
          message: `${path.posix.basename(entry.file)} of backend ${entry.backend}, which ${formatAddonId(entry.pkg)} declares for ${host}, is not in the artifact.`
        })
      }
      if (found) present.add(entry.backend)
      else missing.add(entry.backend)
    }
    backends[host] = {
      present: [...present].filter((backend) => !missing.has(backend)).sort(),
      missing: [...missing].sort()
    }
  }

  if (options.maxBytes !== undefined && artifactBytes > options.maxBytes) {
    issues.push({
      code: 'artifact-too-large',
      message: `The artifact is ${artifactBytes} bytes, over the limit of ${options.maxBytes}.`
    })
  }

  const nativeFiles = files
    .filter((file) => NATIVE_FILE.test(file.path))
    .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
  return {
    artifactBytes,
    nativeBytes: nativeFiles.reduce((total, file) => total + file.bytes, 0),
    nativeFiles,
    backends,
    issues
  }
}
