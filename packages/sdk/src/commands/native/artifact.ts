import { promises as fsp } from 'node:fs'
import path from 'node:path'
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

export type NativeArtifactIssueCode = 'missing-native-library' | 'native-conflict'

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
}

export interface CheckNativeArtifactResult {
  issues: NativeArtifactIssue[]
}

/**
 * Checks a built application for the native libraries its workers link and
 * for libraries that differ between its workers.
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

  const packages = await collectLinkedPackages(projectRoot, options.bundles, hosts)
  const issues: NativeArtifactIssue[] = []

  for (const conflict of await findNativeConflicts(packages, hosts)) {
    issues.push({ code: 'native-conflict', host: conflict.host, message: conflict.message })
  }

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
    if (!host.startsWith('ios-')) {
      for (const pkg of packages) {
        if (!pkg.hosts.includes(host)) continue
        for (const companion of await listCompanionLibraries(pkg, host)) {
          if (files.some((file) => isLinkedFile(file.path, pkg, companion, host))) continue
          issues.push({
            code: 'missing-native-library',
            host,
            message: `${path.posix.basename(companion)}, which ${formatAddonId(pkg)} ships beside its addon for ${host}, is not in the artifact.`
          })
        }
      }
    }
  }

  return { issues }
}
