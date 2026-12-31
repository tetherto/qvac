/**
 * Whether opening `filePath` on Windows contacts another host: a UNC path such
 * as `\\host\share\file`, in any spelling Windows accepts. On other systems a
 * path never names a host, so the answer is always false.
 *
 * Only the text of the path is read. Touching the file system to find out would
 * already contact the host. A mapped drive or a link to a share therefore looks
 * local.
 */
export function isNetworkPath(filePath: string, platform: string): boolean {
  if (platform !== 'win32') return false
  const normalized = filePath.replace(/\//g, '\\')
  if (!normalized.startsWith('\\\\') && !normalized.startsWith('\\??\\')) return false
  // A device path (`\\?\`, `\\.\`, `\??\`) reaches shares under several names,
  // so only a drive letter is local. `..` can climb from the drive to a share.
  const isDrive = /^\\[\\?][?.]\\[A-Za-z]:(\\|$)/.test(normalized)
  return !isDrive || normalized.split('\\').includes('..')
}
