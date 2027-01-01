// Workers and versioned Bare addons (e.g. bare-tcp.2.6.1) share one flat
// namespace in the package, checksum list and GitHub release.
export function isNativeArchive(file) {
  return (
    typeof file === 'string' &&
    /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.xcframework\.zip$/.test(file)
  )
}
