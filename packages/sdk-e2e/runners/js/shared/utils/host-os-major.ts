/**
 * The macOS major version for a Darwin kernel release, such as `24.1.0` on
 * macOS 15. Darwin 20 to 24 are macOS 11 to 15, and Darwin 25 is macOS 26.
 * `undefined` when the release does not parse.
 */
export function macosMajorFromDarwinRelease(release: string): number | undefined {
  const match = /^(\d+)\./.exec(release)
  if (!match) return undefined
  const darwin = Number(match[1])
  return darwin >= 25 ? darwin + 1 : darwin - 9
}

/** The major of an OS version string such as `18.2`; `undefined` when it does not parse. */
export function osMajorFromVersion(version: string | number): number | undefined {
  const major = Number.parseInt(String(version), 10)
  return Number.isNaN(major) ? undefined : major
}
