import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/

export function installArgs({ NPM, WORKSPACE_INSTALL = '[]', RELEASED }) {
  const args = ['install', '--frozen-lockfile', '--ignore-scripts', '--filter', '.']
  if (RELEASED === 'true') return args

  const extra = JSON.parse(WORKSPACE_INSTALL)
  if (!Array.isArray(extra)) throw new Error('Workspace install inputs must be a JSON array')
  const packages = [NPM, ...extra]
  if (packages.some((name) => typeof name !== 'string' || !PACKAGE_NAME.test(name))) {
    throw new Error('Workspace install inputs must be package names')
  }
  return args.concat([...new Set(packages)].flatMap((name) => ['--filter', `${name}...`]))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = spawnSync('pnpm', installArgs(process.env), {
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}
